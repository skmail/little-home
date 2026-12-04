import './style.css';
import { loadLog } from './loadLog';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { buildSceneAsync } from './scene/buildScene';
import { createSpatialAudio, type SpatialAudioSystem } from './scene/audio';
import { createCozyMusic, type CozyMusicSystem } from './scene/music';
import { prewarmAudioBuffersAsync } from './scene/audioPrebake';
import { LENS_COC_GLSL, LENS_VERT, LensBlurPass } from './lens';
import { UnrealDepthLightingPass } from './unrealDepthLight';
import { VolumetricAndLocalExposurePass } from './volumetricPass';
import { WaterBackdropRenderPass } from './waterPass';
import { bakeFlowObstacleTextureAsync } from './waterSimPass';
import { createSliceYield, nextPaintFrame } from './frameYield';
import { passWarmJobs, sceneWarmJobs, warmProgramsAsync } from './shaderWarmup';
import { HybridShadowSystem, installHybridPCSSShadowChunk } from './scene/hybridShadows';
import { installLightRangeSkip } from './scene/lightLoop';
import { getControlMode, getSceneVariant, SCENE_PARAMS, type SceneVariant } from './scene/params';
import { createFirstPersonController, type FirstPersonHandle } from './firstPerson';
import { installDebugCopy } from './debugInfo';
import { updateProceduralFavicon } from './favicon';

// Install our custom 1-tap early-out Contact-Hardening PCSS shadow shader chunk BEFORE materials compile!
installHybridPCSSShadowChunk();
installLightRangeSkip();
updateProceduralFavicon(false);

declare global {
  interface Window {
    __SCENE_READY__?: boolean;
    __SCENE__?: THREE.Scene;
    __CAMERA__?: THREE.Camera;
    __RENDERER__?: THREE.WebGLRenderer;
    __LENS__?: Record<string, { value: unknown }>;
    __LENS_BAND__?: () => [number, number];
    __RENDER_FRAME__?: () => void;
    __STEP_FRAME__?: (now: number) => void;
    __COMPOSER__?: EffectComposer;
    __THREE__?: typeof THREE;
    __HYBRID_SHADOWS__?: { update: (r: THREE.WebGLRenderer, rebuild?: boolean) => void };
    __SET_CAMERA__?: (px: number, py: number, pz: number, tx: number, ty: number, tz: number, fov?: number) => void;
    __SET_NIGHT__?: (e: number) => void;
    __FP__?: FirstPersonHandle;
    __GEN_TIME_MS__?: number;
    __CPU_FRAME_MS__?: number[];
    __RENDERER_INFO__?: {
      calls: number;
      triangles: number;
      geometries: number;
      textures: number;
      programs: number;
    };
  }
}

const isCapture = new URLSearchParams(window.location.search).has('capture');
// ?probe keeps the live controls and lens, and gives a harness the same hooks as capture mode.
const isProbe = new URLSearchParams(window.location.search).has('probe');
const sceneVariant = getSceneVariant();
const controlMode = getControlMode();
const isFirstPerson = controlMode === 'first';
const isTouchDevice =
  (typeof navigator !== 'undefined' &&
    navigator.maxTouchPoints > 1 &&
    /Mac|iPad|iPhone|iPod|Android/i.test(navigator.userAgent)) ||
  (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true);

// Start-resolution calibration on phones: frames skipped (texture uploads), frames measured, the
// median above which a frame missed 60 Hz, and the frame time the resolution is scaled toward.
const CALIB_SKIP = 3;
const CALIB_FRAMES = 10;
const CALIB_SLOW_MS = 20;
const CALIB_TARGET_MS = 16.7;
// The lower resolution must cut the median frame below this share of the first one to count as fill-bound.
const CALIB_FILL_GAIN = 0.85;

const container = document.getElementById('app')!;
const loaderEl = document.getElementById('loader');
const loaderBarEl = document.getElementById('loader-bar');
const loaderStatusEl = document.getElementById('loader-status');

const setLoaderProgress = (pct: number, label: string) => {
  if (loaderBarEl) loaderBarEl.style.width = `${Math.max(4, Math.min(100, Math.round(pct)))}%`;
  if (loaderStatusEl) loaderStatusEl.textContent = label;
  loadLog?.phase(label);
};

const dismissLoader = (immediate = false) => {
  if (!loaderEl) return;
  if (immediate) {
    loaderEl.remove();
    return;
  }
  loaderEl.classList.add('is-hidden');
  window.setTimeout(() => loaderEl.remove(), 620);
};

if (isCapture && loaderEl) {
  loaderEl.style.display = 'none';
}

const getViewportSize = () => ({
  w: Math.max(1, Math.round(window.visualViewport?.width ?? window.innerWidth)),
  h: Math.max(1, Math.round(window.visualViewport?.height ?? window.innerHeight)),
});

const renderer = new THREE.WebGLRenderer({
  // All 3D rendering goes into msaaTarget; disabling default-canvas MSAA avoids a wasted full-res resolve on gradePass!
  antialias: false,
  powerPreference: 'high-performance',
  preserveDrawingBuffer: isCapture,
});
// Cap live Retina DPR (1.25 on iPad/touch for sustained 60 FPS & low VRAM; 1.35 on desktop Retina)
const dprCap = isTouchDevice ? 1.25 : 1.35;
const dpr = isCapture ? 1 : Math.min(window.devicePixelRatio || 1, dprCap);
const initSize = getViewportSize();
renderer.setPixelRatio(dpr);
renderer.setSize(initSize.w, initSize.h);
renderer.outputColorSpace = THREE.SRGBColorSpace;
// Custom fused AgX-Punchy cinema tonemapper + sRGB OETF + anti-banding dither runs inside CinematicGradeShader
// (eliminates Three.js's separate full-res OutputPass draw call & texture copy every frame!)
renderer.toneMapping = THREE.NoToneMapping;
renderer.shadowMap.enabled = true;
// Custom Hybrid Static+Dynamic Hardware-Bilinear Tent PCF Shadow Engine uses PCFShadowMap's
// hardware sampler2DShadow slot with our patched ShaderChunk.shadowmap_pars_fragment (autoUpdate stays false).
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.needsUpdate = false;
// Count draw calls over the whole composer chain, not only its last full-screen pass.
renderer.info.autoReset = false;
container.appendChild(renderer.domElement);

async function boot(): Promise<void> {
  const t0 = performance.now();
  // Kick off off-screen audio DSP synthesis in parallel with procedural texture worker!
  if (!isCapture) {
    void prewarmAudioBuffersAsync().then(() => loadLog?.mark('audio bake done'));
  }
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const built = await buildSceneAsync(initSize.w / initSize.h, renderer, {
    onProgress: (pct, label) => setLoaderProgress(pct * 0.94, label),
    yieldFrames: !isCapture,
    maxAnisotropy: maxAniso,
    variant: sceneVariant,
  });

  // Every remaining load step yields to the loader whenever 12 ms of work has run, so a phone
  // repaints the bar instead of freezing on one label.
  const sliceYield = createSliceYield(12, !isCapture);
  setLoaderProgress(95, 'Charting river currents…');
  if (!isCapture) await nextPaintFrame();
  const flowObsTex = await bakeFlowObstacleTextureAsync(sliceYield);
  setLoaderProgress(96, 'Warming optics & shadows…');

  // =========================================================================
  // AAA SINGLE-MERGED POST-PROCESSING PIPELINE (HalfFloat + Filmic Grading!)
  // =========================================================================
  const curSize = getViewportSize();
  const rtW = Math.floor(curSize.w * dpr);
  const rtH = Math.floor(curSize.h * dpr);
  const msaaTarget = new THREE.WebGLRenderTarget(rtW, rtH, {
    type: THREE.HalfFloatType,
    // On iPad/touch & Retina (>1.2x DPR), skip MSAA resolve (FXAA + CAS keeps silhouettes crisp & avoids iOS MSAA depth quirks!)
    // On standard 1x desktop displays, 2x MSAA + FXAA keeps silhouettes crisp at half the 4x resolve cost.
    samples: isCapture ? 4 : (isTouchDevice || dpr > 1.2 ? 0 : 2),
    // The lens blur reads scene depth. The composer clones this target, so each buffer gets its own.
    depthTexture: new THREE.DepthTexture(rtW, rtH),
  });
  const composer = new EffectComposer(renderer, msaaTarget);
  composer.setPixelRatio(dpr);
  composer.setSize(curSize.w, curSize.h);

// Zero-extra-draw-call Opaque Backdrop Pass -> enables real-time liquid refraction & Screen-Space Reflections in water.ts!
const renderPass = new WaterBackdropRenderPass(built.scene, built.camera, flowObsTex);
composer.addPass(renderPass);

// Unreal Engine–style half/quarter-res depth lighting pass (dual-radius GTAO + bilateral denoise + 1-bounce SSGI)
const initSunPos: [number, number, number] = [
  built.keyLight.position.x,
  built.keyLight.position.y,
  built.keyLight.position.z,
];
const unrealDepthPass = new UnrealDepthLightingPass(built.camera, initSunPos);
composer.addPass(unrealDepthPass);

// Custom 3D Shadow-Map Volumetric God Rays + UE5 Multi-Scale Local Exposure Pass (quarter-res ~0.30 ms)
const volumetricPass = new VolumetricAndLocalExposurePass(built.camera, built.keyLight);
composer.addPass(volumetricPass);

// Depth-of-field lens (see lens.ts): three half-res passes make the bokeh blur; the grade pass
// below composites it over the sharp image and adds the vignette.
const HERO_FOCUS_DIST = new THREE.Vector3(...SCENE_PARAMS.camera.position).distanceTo(
  new THREE.Vector3(...SCENE_PARAMS.camera.target)
);
const sharedNightUniform = { value: 0.0 };
const sharedModernLookUniform = { value: sceneVariant === 'modern' || sceneVariant === 'train' ? 1.0 : 0.0 };

const lensPass = new LensBlurPass(
  built.camera,
  HERO_FOCUS_DIST,
  isFirstPerson ? 0.0 : isCapture ? 0.45 : 1.0,
  isCapture,
  unrealDepthPass.uniforms.tUnrealAO.value,
  {
    uCamRight: unrealDepthPass.uniforms.uCamRight,
    uCamUp: unrealDepthPass.uniforms.uCamUp,
    uTanHalfFov: unrealDepthPass.uniforms.uTanHalfFov,
    uAspect: unrealDepthPass.uniforms.uAspect,
    uSunDir: unrealDepthPass.uniforms.uSunDir,
    uNight: sharedNightUniform,
    uModernLook: sharedModernLookUniform,
    tVolumetric: volumetricPass.uniforms.tVolumetric,
    uVolTexel: volumetricPass.uniforms.uVolTexel,
  }
);
composer.addPass(lensPass);

const HERO_FOCUS_POOL =
  sceneVariant === 'train'
    ? new THREE.Vector4(0.35, 0.20, 5.1, 1.0)     // high central viaduct, steam locomotive, coaches & waterfall
    : sceneVariant === 'modern'
      ? new THREE.Vector4(-0.95, 0.65, 5.5, 1.0)  // cantilevered glass/timber villa, arched bridge & turquoise bend
      : new THREE.Vector4(-1.35, 0.95, 5.3, 1.0); // cozy village cottages, grandfather, mill wheel & stone bridge

const CinematicGradeShader = new THREE.ShaderMaterial({
  uniforms: {
    ...lensPass.uniforms,
    ...unrealDepthPass.uniforms,
    ...volumetricPass.uniforms,
    tDiffuse: { value: null },
    tDof: { value: lensPass.texture },
    uExposure: { value: SCENE_PARAMS.tone.exposure },
    uVignette: { value: isCapture ? 0.09 : isFirstPerson ? 0.11 : 0.17 },
    uLiveOptics: { value: isCapture ? 0.0 : 1.0 },
    uModernLook: sharedModernLookUniform,
    uHeroFocus: { value: HERO_FOCUS_POOL },
    uDofScale: { value: isFirstPerson ? 0.0 : 1.0 },
    uTime: { value: 0.0 },
    uNight: sharedNightUniform,
    // First-person water optics: x = waterY, y = eyeSubmerge (>0 underwater), z = wetLens (0..1), w = inWater (0/1)
    uWaterOptics: { value: new THREE.Vector4(-10, -10, 0, 0) },
    // Size of one render-target pixel in uv.
    uTexelSize: { value: new THREE.Vector2(1 / rtW, 1 / rtH) },
  },
  vertexShader: LENS_VERT,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform sampler2D tDof;
    uniform sampler2D tUnrealAO;
    uniform sampler2D tUnrealGI;
    uniform sampler2D tVolumetric;
    uniform vec2 uVolTexel;
    uniform vec3 uCamPos;
    uniform vec3 uCamFwd;
    uniform vec3 uCamRight;
    uniform vec3 uCamUp;
    uniform float uTanHalfFov;
    uniform float uAspect;
    uniform vec3 uSunDir;
    uniform float uExposure;
    uniform float uVignette;
    uniform float uLiveOptics;
    uniform float uModernLook;
    uniform vec4 uHeroFocus;
    uniform float uDofScale;
    uniform float uTime;
    uniform float uNight;
    uniform vec4 uWaterOptics;
    uniform vec2 uTexelSize;
    varying vec2 vUv;
    ${LENS_COC_GLSL}

    // Unreal Engine Jimenez/Lumen colored multi-bounce AO (keeps deep shadows rich & saturated, never muddy grey!)
    vec3 unrealMultiBounceAO(float ao, vec3 albedo) {
      vec3 a =  2.0404 * albedo - 0.3324;
      vec3 b = -4.7951 * albedo + 0.6417;
      vec3 c =  2.7552 * albedo + 0.6903;
      return max(vec3(ao), ((ao * a + b) * ao + c) * ao);
    }

    float filmGrainHash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    // Depth-aware 4-tap bilateral upsample of quarter-res volumetric pass -> razor-clean foreground silhouettes!
    vec4 sampleVolBilateral(vec2 uv, float normZ) {
      vec2 h = uVolTexel * 0.5;
      vec4 s0 = texture2D(tVolumetric, clamp(uv + vec2(-h.x, -h.y), vec2(0.001), vec2(0.999)));
      vec4 s1 = texture2D(tVolumetric, clamp(uv + vec2( h.x, -h.y), vec2(0.001), vec2(0.999)));
      vec4 s2 = texture2D(tVolumetric, clamp(uv + vec2(-h.x,  h.y), vec2(0.001), vec2(0.999)));
      vec4 s3 = texture2D(tVolumetric, clamp(uv + vec2( h.x,  h.y), vec2(0.001), vec2(0.999)));
      float w0 = exp(-abs(s0.g - normZ) * 320.0) + 1e-4;
      float w1 = exp(-abs(s1.g - normZ) * 320.0) + 1e-4;
      float w2 = exp(-abs(s2.g - normZ) * 320.0) + 1e-4;
      float w3 = exp(-abs(s3.g - normZ) * 320.0) + 1e-4;
      return (s0 * w0 + s1 * w1 + s2 * w2 + s3 * w3) / (w0 + w1 + w2 + w3);
    }

    // Procedural sliding clear water droplet beads on the camera lens (sparse, edge-biased, never clutters center!)
    vec3 wetLensDroplets(vec2 uv, float aspect, float t, float wetAmt) {
      vec2 accOff = vec2(0.0);
      float accSpec = 0.0;
      float edgeBias = smoothstep(0.12, 0.56, length(uv - 0.5)) * 0.78 + 0.22;
      for (int layer = 0; layer < 2; layer++) {
        float fl = float(layer);
        vec2 scale = (layer == 0) ? vec2(5.4 * aspect, 3.2) : vec2(9.2 * aspect, 5.4);
        vec2 gv = uv * scale;
        float colId = floor(gv.x);
        float hCol = filmGrainHash(vec2(colId + fl * 37.1, 13.7 + fl * 19.3));
        // Slow organic gravity slide down the lens glass
        float slide = t * (0.09 + 0.12 * hCol) + hCol * 17.0;
        gv.y += slide;
        vec2 cellId = floor(gv);
        vec2 cellUv = fract(gv) - 0.5;
        float h = filmGrainHash(cellId + vec2(fl * 71.3, 19.1));
        float h2 = filmGrainHash(cellId * 1.37 + vec2(5.9, fl * 41.7));
        // Sparse organic beads (~24% occupancy, denser toward lens edges)
        float present = smoothstep(0.72 - wetAmt * 0.16 * edgeBias, 0.88, h);
        if (present > 0.01) {
          vec2 center = vec2((h2 - 0.5) * 0.46, (fract(h * 11.3) - 0.5) * 0.40);
          vec2 delta = (cellUv - center) * vec2(1.0, 1.32); // gentle teardrop stretch
          float r = length(delta);
          float rad = (0.09 + 0.11 * fract(h2 * 7.3)) * (0.65 + 0.35 * wetAmt);
          float bead = smoothstep(rad, rad * 0.28, r) * present * edgeBias;
          if (bead > 0.005) {
            // Spherical lens refraction toward droplet center + subtle glossy catchlight
            accOff -= delta * bead * (layer == 0 ? 0.026 : 0.015);
            float rim = smoothstep(rad * 0.96, rad * 0.58, r) * smoothstep(rad * 0.22, rad * 0.68, r);
            float glint = exp(-dot(delta - vec2(-rad * 0.26, rad * 0.28), delta - vec2(-rad * 0.26, rad * 0.28)) / max(rad * rad * 0.16, 1e-4));
            accSpec = max(accSpec, (rim * 0.22 + glint * 0.62) * bead);
          }
        }
      }
      return vec3(accOff * wetAmt, accSpec * wetAmt);
    }

    // =========================================================================
    // CUSTOM AGX-SPECTRAL + KODAK 2383 DUAL-STOCK CINEMA TONEMAPPER (Zero OutputPass -> Locked 60 FPS!)
    //   - AgX Spectral Inset/Outset: rotates bright primaries along real photochemical film dye paths
    //     (warm lanterns/brass -> creamy apricot-ivory instead of neon yellow; foliage -> lush sunlit olive-gold!)
    //   - Human Rod-Vision Purkinje Shift at Night: dim moonlit shadows drift naturally toward cool silver-blue
    //     while warm tungsten cab windows & signal lanterns pop with intimate contrast!
    // =========================================================================
    const mat3 AGX_INSET = mat3(
      vec3(0.842479, 0.078434, 0.079224),
      vec3(0.042328, 0.878469, 0.079166),
      vec3(0.042376, 0.078434, 0.879143)
    );
    const mat3 AGX_OUTSET = mat3(
      vec3( 1.196879, -0.098021, -0.099029),
      vec3(-0.052897,  1.151903, -0.098961),
      vec3(-0.052972, -0.098043,  1.151074)
    );
    const mat3 CINEMA_IN = mat3(
      vec3(0.59719, 0.07600, 0.02840),
      vec3(0.35458, 0.90834, 0.13383),
      vec3(0.04823, 0.01566, 0.83777)
    );
    const mat3 CINEMA_OUT = mat3(
      vec3( 1.60475, -0.10208, -0.00327),
      vec3(-0.53108,  1.10813, -0.07276),
      vec3(-0.07367, -0.00605,  1.07602)
    );

    vec3 customFilmicCinemaToSRGB(vec3 linearCol, float nightAmt, float dioramaMask) {
      float expScale = mix(1.0, 1.08, nightAmt);
      vec3 c = max(linearCol, vec3(0.0)) * (uExposure * expScale / 0.6);

      // Mesopic Purkinje Rod-Vision Shift (strictly in dim night shadows -> luminous silver-blue moonlight vs warm tungsten!)
      if (nightAmt > 0.02 && dioramaMask > 0.01) {
        float nLum = dot(c, vec3(0.2126, 0.7152, 0.0722));
        // Protect warm glowing lanterns/cab windows (high R/B ratio & brighter luminance) from Purkinje cooling
        float warmEmit = smoothstep(0.18, 0.55, c.r - c.b * 0.85) * smoothstep(0.12, 0.45, nLum);
        float rodMask = (1.0 - smoothstep(0.03, 0.36, nLum)) * (1.0 - warmEmit) * nightAmt * dioramaMask;
        float rodLum = dot(c, vec3(0.08, 0.54, 0.38)); // human scotopic rod sensitivity peaks in blue-green!
        vec3 purkinjeCol = mix(c, vec3(rodLum) * vec3(0.76, 0.92, 1.22), 0.44);
        c = mix(c, purkinjeCol, rodMask);
      }

      // True photochemical AgX Spectral Inset/Outset (realistic film dye rolloff, ZERO cartoon neon!)
      float peak = max(c.r, max(c.g, c.b));
      float insetMix = mix(0.24, 0.66, smoothstep(0.50, 2.2, peak)) * dioramaMask;
      vec3 cInset = AGX_INSET * c;
      c = mix(c, cInset, insetMix);

      // Deep-toe cinema RRT+ODT S-curve (photographic shadow anchor in Day, luminous midnight latitude at Night!)
      c = CINEMA_IN * c;
      vec3 a = c * (c + 0.0245786) - 0.000090537;
      vec3 b = c * (0.983729 * c + 0.4329510) + 0.238081;
      vec3 lin = clamp(CINEMA_OUT * (a / b), 0.0, 1.0);

      // Clean AgX Outset restores authentic film print chroma in midtones while keeping highlights silky & natural
      float outsetMix = insetMix * (1.0 - smoothstep(0.60, 0.98, max(lin.r, max(lin.g, lin.b))) * 0.58);
      lin = clamp(mix(lin, AGX_OUTSET * lin, outsetMix * 0.90), 0.0, 1.0);

      // Subtle Kodak Portra photographic chroma & clean shadow contrast (strictly realistic, zero artificial tint!)
      if (dioramaMask > 0.005) {
        float linLum = dot(lin, vec3(0.2126, 0.7152, 0.0722));
        float satGain = mix(1.06, 1.08, nightAmt);
        vec3 satLin = max(mix(vec3(linLum), lin, satGain), vec3(0.0));
        vec3 punchLin = mix(satLin, satLin * satLin * (3.0 - 2.0 * satLin), mix(0.06, 0.04, nightAmt));
        lin = clamp(mix(lin, punchLin, dioramaMask), 0.0, 1.0);
      }

      // Subtle Vision3 500T shadow/midtone latitude lift ONLY at Night (keeps Day 100% rich deep-toe!)
      if (nightAmt > 0.01) {
        vec3 nightLin = pow(max(lin, vec3(1e-5)), mix(vec3(0.95), vec3(0.94, 0.93, 0.89), dioramaMask));
        lin = mix(lin, nightLin, nightAmt);
      }

      // Exact IEC 61966-2-1 Linear-to-sRGB OETF
      vec3 lo = lin * 12.92;
      vec3 hi = 1.055 * pow(lin, vec3(1.0 / 2.4)) - 0.055;
      return mix(lo, hi, step(vec3(0.0031308), lin));
    }

    void main() {
      const vec3 lumaW = vec3(0.299, 0.587, 0.114);
      vec3 rgbM = texture2D(tDiffuse, vUv).rgb;
      vec3 col = rgbM;

      // Reconstruct viewZ & plate mask FIRST so ~35-40% empty flat studio backdrop pixels skip
      // ALL 4 diagonal FXAA/CAS texture reads + GTAO + SSGI + atmospheric fog cleanly!
      float viewZ = lensViewZ(vUv);
      float pixelCoc = lensCocZ(viewZ);
      vec2 ndc = vUv * 2.0 - 1.0;
      vec3 viewRay = normalize(uCamFwd + uCamRight * (ndc.x * uTanHalfFov * uAspect) + uCamUp * (ndc.y * uTanHalfFov));
      vec3 worldPos = uCamPos + viewRay * (viewZ / max(dot(viewRay, uCamFwd), 1e-4));
      float rXZ = length(worldPos.xz);
      float dioramaMask = (1.0 - smoothstep(8.55, 9.25, rXZ)) * (1.0 - smoothstep(uCamFar * 0.85, uCamFar * 0.95, viewZ));
      float contactMask = (1.0 - smoothstep(8.75, 9.85, rXZ)) * (1.0 - smoothstep(uCamFar * 0.85, uCamFar * 0.95, viewZ));

      // Lightweight directional + sub-pixel FXAA + zero-fetch FidelityFX CAS (covers entire island + porcelain plate rim; skips empty studio backdrop!)
      if (rXZ < 12.2 && viewZ < uCamFar * 0.95) {
        vec3 rgbNW = texture2D(tDiffuse, vUv + vec2(-uTexelSize.x, -uTexelSize.y)).rgb;
        vec3 rgbNE = texture2D(tDiffuse, vUv + vec2( uTexelSize.x, -uTexelSize.y)).rgb;
        vec3 rgbSW = texture2D(tDiffuse, vUv + vec2(-uTexelSize.x,  uTexelSize.y)).rgb;
        vec3 rgbSE = texture2D(tDiffuse, vUv + vec2( uTexelSize.x,  uTexelSize.y)).rgb;
        float lumaM  = dot(rgbM,  lumaW);
        float lumaNW = dot(rgbNW, lumaW);
        float lumaNE = dot(rgbNE, lumaW);
        float lumaSW = dot(rgbSW, lumaW);
        float lumaSE = dot(rgbSE, lumaW);
        float lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
        float lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
        float lumaRange = lumaMax - lumaMin;

        if (lumaRange > max(0.06, lumaMax * 0.125)) {
          vec2 dir;
          dir.x = -((lumaNW + lumaNE) - (lumaSW + lumaSE));
          dir.y =  ((lumaNW + lumaSW) - (lumaNE + lumaSE));
          float dirReduce = max((lumaNW + lumaNE + lumaSW + lumaSE) * 0.03125, 0.0078125);
          float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
          dir = clamp(dir * rcpDirMin, vec2(-4.0), vec2(4.0)) * uTexelSize;

          vec3 rgbA = 0.5 * (
            texture2D(tDiffuse, vUv + dir * (1.0 / 3.0 - 0.5)).rgb +
            texture2D(tDiffuse, vUv + dir * (2.0 / 3.0 - 0.5)).rgb
          );
          vec3 rgbB = rgbA * 0.5 + 0.25 * (
            texture2D(tDiffuse, vUv + dir * -0.5).rgb +
            texture2D(tDiffuse, vUv + dir *  0.5).rgb
          );
          float lumaB = dot(rgbB, lumaW);
          vec3 fxaaCol = (lumaB < lumaMin || lumaB > lumaMax) ? rgbA : rgbB;

          vec3 rgbAvg = 0.25 * (rgbNW + rgbNE + rgbSW + rgbSE);
          float lumaAvg = 0.25 * (lumaNW + lumaNE + lumaSW + lumaSE);
          float subpix = clamp(abs(lumaM - lumaAvg) / max(lumaRange, 1e-4), 0.0, 1.0);
          subpix = smoothstep(0.35, 1.0, subpix);
          col = mix(fxaaCol, mix(fxaaCol, rgbAvg, 0.42), subpix * 0.65);
        }

        // 0. Zero-Fetch Focus-Gated FidelityFX CAS Micro-Sharpening (reuses FXAA's 4 pre-fetched neighbors -> 0 extra taps!)
        float focusSharpMask = (1.0 - smoothstep(uTexelSize.y * 0.35, uTexelSize.y * 2.0, abs(pixelCoc))) * dioramaMask * max(uLiveOptics, uModernLook * 0.85);
        if (focusSharpMask > 0.02) {
          vec3 mn = min(col, min(min(rgbNW, rgbNE), min(rgbSW, rgbSE)));
          vec3 mx = max(col, max(max(rgbNW, rgbNE), max(rgbSW, rgbSE)));
          vec3 amp = sqrt(clamp(min(mn, max(vec3(0.0), 2.0 - mx)) / max(mx, vec3(1e-4)), 0.0, 1.0));
          vec3 wCas = amp * mix(-0.135, -0.175, uModernLook);
          vec3 casCol = clamp((col + (rgbNW + rgbNE + rgbSW + rgbSE) * wCas) / max(vec3(1.0) + 4.0 * wCas, vec3(0.25)), mn * 0.84, mx * 1.16);
          col = mix(col, casCol, focusSharpMask * mix(0.62, 0.70, uModernLook));
        }
      }

      // 1. Colored Multi-Bounce GTAO + Contact Shadows + 1-Bounce SSGI (strictly gated to diorama/plate pixels -> skips ~35% studio backdrop!)
      vec3 gi = vec3(0.0);
      if (contactMask > 0.001) {
        vec3 aoSample = texture2D(tUnrealAO, vUv).rgb;
        float rawAO = aoSample.r;
        float rawCS = aoSample.b;
        // Modern ultra-real mode deepens structural overhangs, cantilevers, foliage cavities & footing contacts!
        float aoBase = mix(rawAO, pow(clamp(rawAO, 0.0, 1.0), 1.18), uModernLook);
        float aoStrength = mix(0.50, mix(0.92, 0.98, uModernLook), dioramaMask) * contactMask;
        float ao = mix(1.0, aoBase, aoStrength);
        vec3 albedoProxy = clamp(col / (col + 0.48), 0.04, 0.92);
        vec3 mbAO = unrealMultiBounceAO(ao, albedoProxy);
        vec3 cavityTint = mix(mix(vec3(0.84, 0.91, 1.08), vec3(0.76, 0.86, 1.10), uModernLook), vec3(1.0), smoothstep(0.26, 0.92, ao));

        // Strong crisp micro-shadows deepen grass tufts, ferns, stones, architectural reveals & overhangs!
        float twilightFade = smoothstep(0.03, 0.16, abs(uNight - 0.5));
        float csStrength = mix(0.62, 0.74, uModernLook) * contactMask * (1.0 - uNight * 0.25) * twilightFade;
        float contactShad = mix(1.0, rawCS, csStrength);
        vec3 contactTint = mix(mix(vec3(0.84, 0.91, 1.07), vec3(0.78, 0.88, 1.09), uModernLook), vec3(1.0), contactShad);

        // Jimenez Cavity Specular Occlusion + Chromatic Crevice Richness (kills CG ambient plastic sheen in tight crevices!)
        float cavityDepth = clamp((1.0 - ao) * 0.75 + (1.0 - contactShad) * 0.45, 0.0, 1.0) * dioramaMask;
        float specOcc = clamp(pow(0.55 + ao * 0.55, 1.8) - 0.08 + ao * 0.15, 0.42, 1.0);
        col *= mbAO * cavityTint * contactShad * contactTint * mix(1.0, specOcc, cavityDepth * 0.52);
        // Multi-bounce porous material chroma enrichment inside deep crevices (velvet moss, cedar timber, weathered stone)
        float cavLum = dot(col, lumaW);
        col = mix(vec3(cavLum), col, 1.0 + cavityDepth * 0.16 * (1.0 - uNight * 0.65));

        // 2. Shadow-Safe 1-Bounce SSGI Color Bleed
        if (dioramaMask > 0.001 || uNight > 0.01) {
          gi = texture2D(tUnrealGI, vUv).rgb;
          float shadowGuard = smoothstep(0.45, 0.92, ao) * smoothstep(0.55, 0.95, contactShad);
          float giGain = mix(mix(0.055, 0.085, uModernLook) * shadowGuard, 0.36, uNight);
          col += gi * albedoProxy * (giGain * dioramaMask + 0.04 * uNight * (contactMask - dioramaMask));
        }
      }

      // 3. Lightweight Atmospheric Depth Cue (matches LensBlurPass.prefilter identically — zero flat white washout!)
      if (dioramaMask > 0.001) {
        float depthNear = max(vFocusBand.z - 6.8, 1.0);
        float depthSpan = smoothstep(depthNear, depthNear + 18.5, viewZ);
        float heightFog = exp(-max(worldPos.y - 0.35, 0.0) * 0.65);
        float sunSide = smoothstep(-5.5, 6.5, worldPos.x * 0.55 - worldPos.z * 0.85);
        float sunAlign = pow(max(dot(viewRay, uSunDir), 0.0), 3.2);
        vec3 shadowMistCol = mix(vec3(0.14, 0.21, 0.30), vec3(0.04, 0.08, 0.17), uNight);
        vec3 sunlitMistCol = mix(vec3(0.50, 0.41, 0.30), vec3(0.10, 0.18, 0.34), uNight);
        vec3 fogCol = mix(shadowMistCol, sunlitMistCol, clamp(sunSide * 0.60 + sunAlign * 0.50, 0.0, 1.0));
        float fogAmt = depthSpan * (0.014 + 0.024 * heightFog) * dioramaMask;

        col = mix(col, fogCol, fogAmt);
        col += vec3(0.68, 0.46, 0.22) * sunAlign * depthSpan * heightFog * 0.022 * (1.0 - uNight * 0.85) * dioramaMask;

        if (uModernLook > 0.5) {
          float farDepth = smoothstep(vFocusBand.z + 2.5, vFocusBand.z + 18.0, viewZ);
          float aerialAmt = clamp(farDepth * 0.024, 0.0, 0.028) * dioramaMask;
          vec3 aerialCol = mix(
            mix(vec3(0.18, 0.28, 0.40), vec3(0.42, 0.36, 0.28), clamp(sunSide * 0.50 + sunAlign * 0.45, 0.0, 1.0)),
            vec3(0.04, 0.08, 0.18),
            uNight
          );
          col = mix(col, aerialCol, aerialAmt * mix(1.0, 0.65, uNight));
        }
      }

      // 3b. Crisp 3D Heterogeneous Atmospheric Mist (trimmed in Daylight so colors NEVER look faded or dusty!)
      vec4 volSample = (dioramaMask > 0.001)
        ? sampleVolBilateral(vUv, viewZ / uCamFar)
        : texture2D(tVolumetric, vUv);
      if (dioramaMask > 0.001 && volSample.a > 0.002) {
        float sunF = pow(max(dot(viewRay, uSunDir), 0.0), 2.8);
        float litRatio = clamp(volSample.r / max(volSample.a * 1.15 + 0.08, 0.08), 0.0, 1.0);
        vec3 coolFog = mix(vec3(0.12, 0.22, 0.36), vec3(0.032, 0.068, 0.165), uNight);
        vec3 warmFog = mix(vec3(0.54, 0.42, 0.26), vec3(0.105, 0.195, 0.385), uNight);
        vec3 hFogCol = mix(coolFog, warmFog, clamp(litRatio * 0.68 + sunF * 0.42, 0.0, 1.0));
        float fogDofGuard = 1.0 - smoothstep(0.005, 0.026, max(0.0, pixelCoc)) * 0.65 * uDofScale;
        float fpFogBoost = mix(1.05, 1.0, uDofScale);
        // Keep delicate depth separation in valley hollows WITHOUT throwing a grey veil over the hero!
        float fogAlpha = clamp(volSample.a * mix(0.32, 0.54, uNight) * fogDofGuard * fpFogBoost * dioramaMask, 0.0, mix(0.18, 0.32, uNight));
        col = mix(col, hFogCol, fogAlpha);
      }

      // 4. Silky Cinema Hexagonal DoF Composite + CoC-Coupled Radial Lateral Chromatic Aberration (outer bokeh only!)
      vec2 d = vUv - 0.5;
      float radDist = length(d);
      float caShift = smoothstep(0.18, 0.72, radDist) * smoothstep(0.0, 0.018, abs(pixelCoc)) * 0.0042 * max(uLiveOptics, uModernLook * 0.65);
      vec2 caOff = d * caShift;
      vec4 dofC = texture2D(tDof, vUv);
      vec3 dofRgb = dofC.rgb;
      if (caShift > 1e-5) {
        dofRgb.r = texture2D(tDof, clamp(vUv + caOff, vec2(0.001), vec2(0.999))).r;
        dofRgb.b = texture2D(tDof, clamp(vUv - caOff, vec2(0.001), vec2(0.999))).b;
      }
      float farRamp = smoothstep(uTexelSize.y * 0.40, uTexelSize.y * 5.80, max(0.0, pixelCoc));
      float farMix = farRamp * farRamp * (3.0 - 2.0 * farRamp);
      // dofC.a = how much the blurred foreground covers this pixel
      float dofMix = clamp(farMix + dofC.a - farMix * dofC.a, 0.0, 1.0) * uDofScale;
      col = mix(col, dofRgb, dofMix);
      // Soften post-DoF grade weight gently on heavily far-blurred silhouettes so zero tonal step appears against sky!
      float gradeMask = dioramaMask * (1.0 - farMix * 0.48 * uDofScale);

      // 4b & 5. Golden Hero Spotlight Pool, Physical Bloom/Halation & Vivid Print Color Grade (ALL 3 SCENES!)
      if (dioramaMask > 0.001) {
        // A) Cloud-Break Golden Hero Sunlight Pool (creates an instant cinematic Point of Attention!)
        //    Warm sunlit brilliance on the hero centerpiece; richer cool-emerald cloud shade framing the outer edges.
        //    In First-Person mode (uDofScale < 0.5), shifts smoothly to a subtle center-weighted optical focus pool!
        float heroDist = length((worldPos.xz - uHeroFocus.xy) / max(uHeroFocus.z, 1.0));
        float worldPool = 1.0 - smoothstep(0.58, 1.48, heroDist);
        float fpCenterPool = 1.0 - smoothstep(0.22, 0.88, radDist);
        float poolWeight = mix(0.28, 1.0, uDofScale) * uHeroFocus.w * (1.0 - uNight * 0.65);
        float poolFactor = mix(fpCenterPool, worldPool, uDofScale);
        // Subtle physically believable studio/cloud-break light falloff (natural focal hierarchy, zero fake spotlight!)
        vec3 poolGain = mix(vec3(0.83, 0.85, 0.90), vec3(1.09, 1.07, 1.04), poolFactor);
        col *= mix(vec3(1.0), poolGain, poolWeight * gradeMask);

        // B) Subtle Physical Optical Bloom & Film Halation (strictly on true HDR speculars & glowing windows!)
        vec3 dofWide = 0.5 * (
          texture2D(tDof, clamp(vUv + vec2(uTexelSize.x * 5.5, uTexelSize.y * 3.5), vec2(0.001), vec2(0.999))).rgb +
          texture2D(tDof, clamp(vUv - vec2(uTexelSize.x * 5.5, uTexelSize.y * 3.5), vec2(0.001), vec2(0.999))).rgb
        );
        vec3 tightHi = max(dofC.rgb - vec3(mix(0.92, 0.50, uNight)), vec3(0.0));
        vec3 wideHi  = max(dofWide  - vec3(mix(0.88, 0.46, uNight)), vec3(0.0));
        vec3 giHi    = max(gi       - vec3(mix(0.82, 0.38, uNight)), vec3(0.0));
        vec3 veil = (tightHi * 0.056 + wideHi * 0.046 + giHi * 0.036) * mix(0.75, 1.45, uNight);
        float hiPeak = max(wideHi.r, max(wideHi.g, wideHi.b));
        vec3 halation = vec3(1.0, 0.52, 0.24) * (hiPeak * 0.044) * mix(0.65, 1.35, uNight);
        col += (veil + halation) * dioramaMask;

        // C) Natural Photographic Film Split-Tone + Clean Shadow Anchor (Kodak 2383 / Portra realism!)
        float lum = dot(col, lumaW);
        float shadowW = 1.0 - smoothstep(0.02, 0.24, lum);
        float highW = smoothstep(0.30, 1.12, lum);
        vec3 splitTone = mix(vec3(1.0), vec3(0.89, 0.94, 1.07), shadowW * 0.62);
        splitTone *= mix(vec3(1.0), vec3(1.03, 1.01, 0.97), highW * 0.45);
        vec3 graded = col * splitTone;
        float toe = mix(0.84, 1.07, smoothstep(0.025, 0.44, lum));
        graded *= toe;

        // D) Crisp Natural Micro-Contrast Clarity (tactile stonework, foliage & miniature depth)
        float localAvgLum = max(dot(gi, lumaW), 0.02);
        float microRel = clamp((lum - localAvgLum) / (localAvgLum + 0.16), -0.32, 0.32);
        graded *= 1.0 + microRel * 0.11 * (1.0 - dofMix * 0.75);

        // E) Restrained Photographic Print Color Separation (true-to-life natural hues, ZERO cartoon neon!)
        float greenDom = clamp((graded.g - max(graded.r * 0.94, graded.b)) * 2.2, 0.0, 1.0);
        float leafSun = smoothstep(0.08, 0.44, lum);
        vec3 folGrade = mix(vec3(0.92, 1.01, 1.03), vec3(0.98, 1.01, 0.95), leafSun);
        graded *= mix(vec3(1.0), folGrade, greenDom * 0.26);

        float warmDom = clamp((graded.r - graded.b) * 1.8, 0.0, 1.0) * (1.0 - greenDom * 0.75);
        graded *= mix(vec3(1.0), vec3(1.035, 0.995, 0.96), warmDom * 0.26);

        float cyanDom = clamp((min(graded.g, graded.b) - graded.r) * 2.0, 0.0, 1.0);
        graded *= mix(vec3(1.0), vec3(0.94, 1.02, 1.05), cyanDom * 0.24);

        // Single restrained photographic film vibrance (lifts muted midtones naturally while protecting realistic hues)
        float gLum = dot(graded, lumaW);
        float cMax = max(graded.r, max(graded.g, graded.b));
        float cMin = min(graded.r, min(graded.g, graded.b));
        float sat = (cMax - cMin) / max(cMax, 1e-4);
        float vibBoost = (1.0 - smoothstep(0.16, 0.74, sat)) * smoothstep(0.03, 0.22, gLum) * 0.15;
        graded = max(mix(vec3(gLum), graded, 1.0 + vibBoost), vec3(0.0));

        col = mix(col, graded, gradeMask * (1.0 - uNight * 0.72));
      }

      // 5b. Custom UE5 Multi-Scale Local Exposure + First-Person Eye Adaptation + 3D Shadow-Map Volumetric Light Shafts!
      {
        vec3 volTex = volSample.rgb;

        // A) Zero-Pass Center-Weighted First-Person Eye Adaptation (Virtual Iris in Tunnels & Deep Pine Canopy!)
        //    Samples 5 L1-cached points of the already-blurred quarter-res log-luminance map (0 extra passes!).
        if (uDofScale < 0.5 && dioramaMask > 0.001) {
          float avgLog = (
            texture2D(tVolumetric, vec2(0.50, 0.50)).b * 0.32 +
            texture2D(tVolumetric, vec2(0.34, 0.40)).b * 0.17 +
            texture2D(tVolumetric, vec2(0.66, 0.40)).b * 0.17 +
            texture2D(tVolumetric, vec2(0.36, 0.62)).b * 0.17 +
            texture2D(tVolumetric, vec2(0.64, 0.62)).b * 0.17
          );
          float targetLog = mix(-1.40, -2.65, uNight);
          float irisEv = clamp((targetLog - avgLog) * 0.24, -0.14, 0.34);
          col *= mix(1.0, exp2(irisEv), dioramaMask);
        }

        // B) UE5 Local Exposure (Durand-Dorsey bilateral log-luminance base compression):
        //    Recovers deep pine/tunnel shadow detail AND sunlit brass/foam highlight richness while preserving 100% local micro-contrast!
        if (gradeMask > 0.001) {
          float logBase = volTex.b;
          float logPivot = mix(-1.45, -2.55, uNight);
          float baseScale = logBase < logPivot ? 0.78 : 0.86;
          float targetBase = logPivot + (logBase - logPivot) * baseScale;
          float localGain = clamp(exp2((targetBase - logBase) * mix(0.64, 0.50, uNight)), 0.82, 1.28);
          col *= mix(1.0, localGain, gradeMask);
        }

        // B) True 3D Shadow-Map Volumetric God Rays (Henyey-Greenstein scattering occluded by trees, trestles & moving train!)
        float shaftScatter = volTex.r;
        if (shaftScatter > 0.002) {
          float cosSun = dot(viewRay, uSunDir);
          // Dual-lobe Henyey-Greenstein: distinct forward golden crepuscular shafts + gentle valley air scatter
          float g1 = 0.72;
          float hgFwd = (1.0 - g1 * g1) / pow(max(1.0 + g1 * g1 - 2.0 * g1 * cosSun, 0.06), 1.5) * 0.22;
          float g2 = 0.14;
          float hgSoft = (1.0 - g2 * g2) / pow(max(1.0 + g2 * g2 - 2.0 * g2 * cosSun, 0.25), 1.5) * 0.22;
          float phase = mix(hgSoft * 0.72, hgFwd * 0.85 + hgSoft * 0.38, smoothstep(-0.20, 0.94, cosSun));
          float twilightVol = smoothstep(0.03, 0.16, abs(uNight - 0.5));
          vec3 shaftCol = mix(vec3(0.96, 0.74, 0.38), vec3(0.22, 0.42, 0.78), uNight);
          // Dramatic crepuscular shafts inside first-person valley; tasteful cinematic depth in wide orbit diorama!
          float fpBoost = mix(1.42, 1.0, uDofScale);
          float shaftAmt = shaftScatter * phase * mix(0.24, 0.15, uNight) * fpBoost * twilightVol * (1.0 - farMix * 0.55 * uDofScale);
          col += shaftCol * shaftAmt;
        }
      }

      // 6. First-Person Underwater Optics, Curved Surface Meniscus & Wet-Lens Droplets (0 cost when dry!)
      bool waterFxActive = (uWaterOptics.w > 0.5 && uWaterOptics.y > -0.08) || (uWaterOptics.z > 0.005);
      if (waterFxActive) {
        float underMask = 0.0;
        float meniscusBand = 0.0;
        if (uWaterOptics.w > 0.5 && uWaterOptics.y > -0.08) {
          float cosRay = max(dot(viewRay, uCamFwd), 1e-4);
          // Exact world Y where this pixel's ray crosses the near lens plane (full screen height ~0.048m at near=0.04)
          float nearRayY = uCamPos.y + viewRay.y * (uCamNear / cosRay);
          float surfWave = sin(vUv.x * 10.5 + uTime * 2.6) * 0.0011 + cos(vUv.x * 21.0 - uTime * 3.4) * 0.00045;
          float subPx = (uWaterOptics.x + surfWave) - nearRayY;
          underMask = smoothstep(-0.0012, 0.0016, subPx);
          meniscusBand = exp(-pow(subPx / 0.0011, 2.0)) * smoothstep(-0.055, -0.004, uWaterOptics.y);
        }

        // A) Submerged underwater refraction, spectral Beer-Lambert turquoise depth fog & dancing caustics
        if (underMask > 0.002) {
          vec2 underWave = vec2(
            sin(vUv.y * 19.0 + uTime * 2.4 + vUv.x * 5.0),
            cos(vUv.x * 16.0 - uTime * 2.0 + vUv.y * 4.0)
          ) * 0.0028 * underMask;
          vec2 uUv = clamp(vUv + underWave, vec2(0.002), vec2(0.998));
          vec3 refrCol = texture2D(tDiffuse, uUv).rgb;
          // Subtle chromatic dispersion across the liquid wave offset
          refrCol.r = texture2D(tDiffuse, clamp(uUv + underWave * 0.45, vec2(0.002), vec2(0.998))).r;
          refrCol.b = texture2D(tDiffuse, clamp(uUv - underWave * 0.45, vec2(0.002), vec2(0.998))).b;
          // Blend refracted color smoothly with already-graded lighting
          vec3 baseU = mix(col, refrCol * 0.96, 0.55);

          // Spectral Beer-Lambert water absorption (reds vanish fast -> luminous alpine aquamarine-teal!)
          float uDepth = clamp(viewZ, 0.04, 10.0);
          vec3 waterAbsorb = exp(-uDepth * vec3(1.22, 0.44, 0.28));
          vec3 deepTurq = mix(vec3(0.035, 0.28, 0.32), vec3(0.008, 0.044, 0.092), uNight);
          float uFog = 1.0 - exp(-uDepth * 0.62);
          vec3 uCol = mix(baseU * mix(vec3(1.0), waterAbsorb, 0.72), deepTurq, uFog * 0.82);

          // Organic cellular sunlight caustic web dancing across submerged stones & riverbanks (daytime)
          if (uNight < 0.88 && viewZ < 6.5) {
            vec2 cp = worldPos.xz * 4.4;
            vec2 q1 = vec2(cp.x * 0.82 + cp.y * 0.57, -cp.x * 0.57 + cp.y * 0.82);
            vec2 q2 = vec2(cp.x * 0.38 - cp.y * 0.92,  cp.x * 0.92 + cp.y * 0.38);
            float w1 = 1.0 - abs(sin(q1.x + uTime * 1.45 + 0.7 * cos(q1.y * 1.15 - uTime * 1.1)));
            float w2 = 1.0 - abs(sin(q2.x * 1.35 - uTime * 1.25 + 0.7 * sin(q2.y * 1.2 + uTime * 1.35)));
            float caust = pow(clamp(w1 * w2, 0.0, 1.0), 2.4);
            float caustFade = exp(-uDepth * 0.65) * (1.0 - smoothstep(0.18, 0.75, viewRay.y)) * (1.0 - uNight);
            uCol += vec3(0.15, 0.36, 0.34) * caust * caustFade * 0.56;
          }

          // Subtle luminous sunlit surface scatter when gazing upward from below
          float upGlow = pow(max(viewRay.y, 0.0), 1.8) * (1.0 - uNight * 0.85);
          uCol += vec3(0.08, 0.26, 0.28) * upGlow * (0.28 + 0.35 * uFog);

          // Gentle underwater edge optical vignette
          float uVig = clamp(1.0 - dot(d, d) * 0.42, 0.72, 1.0);
          col = mix(col, uCol * uVig, underMask);
        }

        // B) Delicate glistening surface-tension meniscus ribbon right where the camera crosses waterY!
        if (meniscusBand > 0.005) {
          vec3 menCol = mix(vec3(0.42, 0.84, 0.86), vec3(0.10, 0.22, 0.36), uNight);
          col = mix(col, menCol, meniscusBand * 0.34);
        }

        // C) Emerging / splashing clear water droplets sliding slowly down the camera lens (air side only!)
        float lensWet = uWaterOptics.z * (1.0 - underMask * 0.92);
        if (lensWet > 0.01) {
          vec3 drops = wetLensDroplets(vUv, uAspect, uTime, lensWet);
          if (length(drops.xy) > 1e-4 || drops.z > 0.005) {
            vec3 dropRefr = texture2D(tDiffuse, clamp(vUv + drops.xy, vec2(0.002), vec2(0.998))).rgb;
            float dropBlend = clamp(length(drops.xy) * 45.0, 0.0, 0.85);
            col = mix(col, dropRefr * 1.04, dropBlend);
            vec3 specTint = mix(vec3(0.85, 0.96, 1.0), vec3(0.24, 0.36, 0.52), uNight);
            col += specTint * drops.z * 0.38;
          }
        }
      }

      // 7. Subtle Natural 35mm Optical Vignette (clean studio backdrop, natural lens edge falloff)
      float vigStrength = max(uVignette, 0.13);
      col *= clamp(1.0 - dot(d, d) * vigStrength * 2.1, 0.74, 1.0);

      // 7. Custom Dual-Stock Cinema Tonemapper (Deep-Toe Filmic Day <-> AgX Vision3 Night) + Exact sRGB OETF!
      vec3 srgb = customFilmicCinemaToSRGB(col, uNight, dioramaMask);

      // 8. Post-Tonemap Silver-Halide Film Grain + Sub-LSB Triangular Anti-Banding Dither
      float g1 = filmGrainHash(gl_FragCoord.xy + vec2(fract(uTime * 1.37) * 97.3, fract(uTime * 0.83) * 61.7));
      float g2 = filmGrainHash(gl_FragCoord.xy * 0.73 - vec2(fract(uTime * 1.11) * 43.1, fract(uTime * 1.63) * 89.2));
      float triNoise = g1 + g2 - 1.0;
      if (uLiveOptics > 0.5) {
        float sLum = dot(srgb, lumaW);
        float grainEnv = (1.0 - smoothstep(0.55, 0.96, sLum)) * smoothstep(0.02, 0.16, sLum);
        float grainAmt = mix(0.008, 0.015, uNight) * (0.65 + 0.35 * dioramaMask);
        srgb += triNoise * grainAmt * grainEnv;
      }
      srgb = clamp(srgb + triNoise * (0.55 / 255.0), 0.0, 1.0);

      gl_FragColor = vec4(srgb, 1.0);
    }
  `,
});
const gradePass = new ShaderPass(CinematicGradeShader);
composer.addPass(gradePass);


// Custom Hybrid Static+Dynamic Contact-Hardening PCSS Shadow System:
//   - Static casters render ONCE on startup + during Day<->Night shifts (0.00 ms/frame steady state!)
//   - Dynamic casters (waterwheel, sheep, grandfather, swaying foliage) render EVERY frame at 60 FPS!
const hybridShadows = new HybridShadowSystem(built.scene, built.keyLight);

// Shader warm-up in slices, into the targets the frame really draws to (see shaderWarmup.ts), then
// the full static+dynamic shadow pass and the first frame, each in its own task.
const warmedPrograms = await warmProgramsAsync(
  renderer,
  [...sceneWarmJobs(built.scene, built.camera, composer.readBuffer), ...passWarmJobs(composer, composer.readBuffer)],
  sliceYield,
  !isCapture,
  (f) => setLoaderProgress(96 + f * 3, 'Warming optics & shadows…')
);
loadLog?.note(`warmed ${warmedPrograms} programs`);
if (!isCapture) await nextPaintFrame();
hybridShadows.update(renderer, true);
if (!isCapture) await nextPaintFrame();
composer.render();
const genTimeMs = performance.now() - t0;

if (isCapture) {
  composer.render();
}

// =========================================================================
// CINEMATIC EASED ORBIT CONTROLS OR FIRST-PERSON WALK MODE (?control=first)
// =========================================================================
let controls: OrbitControls | null = null;
let firstPerson: FirstPersonHandle | null = null;
let spatialAudio: SpatialAudioSystem | null = null;
let cozyMusic: CozyMusicSystem | null = null;
interface CameraPreset {
  pos: THREE.Vector3;
  target: THREE.Vector3;
}
const CAMERA_PRESETS: CameraPreset[] =
  sceneVariant === 'modern'
    ? [
        { pos: new THREE.Vector3(...SCENE_PARAMS.camera.position), target: new THREE.Vector3(...SCENE_PARAMS.camera.target) }, // 1: Hero Overview
        { pos: new THREE.Vector3(2.2, 6.4, 10.6),                  target: new THREE.Vector3(-2.7, 2.2, -0.1) },                // 2: Modern Green-Roof House
        { pos: new THREE.Vector3(4.8, 20.6, 33.5),                 target: new THREE.Vector3(0.3, 1.0, 1.2) },                  // 3: Whole Plate
        { pos: new THREE.Vector3(2.8, 6.2, 12.2),                  target: new THREE.Vector3(6.4, 3.6, 0.2) },                  // 4: Retro Rocket Tower
        { pos: new THREE.Vector3(1.8, 2.8, 6.2),                   target: new THREE.Vector3(1.6, 1.1, 1.5) },                  // 5: Macro River & Bridge
      ]
    : sceneVariant === 'train'
      ? [
          { pos: new THREE.Vector3(...SCENE_PARAMS.camera.position), target: new THREE.Vector3(...SCENE_PARAMS.camera.target) }, // 1: Hero Overview
          { pos: new THREE.Vector3(-2.8, 6.4, 9.8),                  target: new THREE.Vector3(1.1, 3.4, 1.1) },                  // 2: Steam Train & Viaduct
          { pos: new THREE.Vector3(0.4, 18.5, 31.0),                 target: new THREE.Vector3(0.0, 1.0, 0.0) },                  // 3: Whole Plate Elevated
          { pos: new THREE.Vector3(10.8, 5.2, 8.8),                  target: new THREE.Vector3(6.4, 2.4, -0.7) },                 // 4: Mountain & Stone Tunnel
          { pos: new THREE.Vector3(1.5, 3.4, 11.4),                  target: new THREE.Vector3(0.8, 1.6, 3.6) },                  // 5: River Trestle & Bridge
        ]
      : [
        { pos: new THREE.Vector3(...SCENE_PARAMS.camera.position), target: new THREE.Vector3(...SCENE_PARAMS.camera.target) }, // 1: Hero Overview
        { pos: new THREE.Vector3(-0.2, 4.4, 2.8),                  target: new THREE.Vector3(-2.4, 1.8, -1.8) },                // 2: Village & Watermill
        // 3: Whole plate, three-quarter view from above (~31 deg elevation, 8 deg right of front): village
        //    left, castle right, bridge and river toward the viewer. 38 units fits the plate in the 23 deg
        //    FOV and stays inside the 44-unit autofocus range.
        { pos: new THREE.Vector3(4.8, 20.6, 33.5),                 target: new THREE.Vector3(0.3, 1.0, 1.2) },
        { pos: new THREE.Vector3(2.8, 5.2, 2.2),                   target: new THREE.Vector3(6.2, 2.3, -2.0) },                 // 4: Ruined Castle
        { pos: new THREE.Vector3(1.8, 2.8, 6.2),                   target: new THREE.Vector3(1.6, 1.1, 1.5) },                  // 5: Macro River & Bridge
      ];

// Zero-alloc fly-to interpolation state
const flyStartPos = new THREE.Vector3();
const flyStartTgt = new THREE.Vector3();
const flyEndPos = new THREE.Vector3();
const flyEndTgt = new THREE.Vector3();
const tmpDir = new THREE.Vector3();
let flyT = 1.0;
const flyDuration = 1.35;
let targetZoomDist: number | null = null;
let autoOrbit = true;
let lastInteractTime = performance.now();

if (isFirstPerson) {
  autoOrbit = false;
  firstPerson = createFirstPersonController(built.scene, built.camera, renderer.domElement, sceneVariant, {
    isCapture,
  });
  lensPass.setOrbitAnchor(null);
  if (isCapture) {
    composer.render();
  }
}

if (!isCapture) {
  if (!isFirstPerson) {
    controls = new OrbitControls(built.camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.042;
    controls.rotateSpeed = isTouchDevice ? 0.64 : 0.56;
    controls.panSpeed = isTouchDevice ? 0.62 : 0.54;
    controls.zoomSpeed = isTouchDevice ? 0.92 : 0.85;
    // Keep enableZoom = true so iPad 2-finger pinch-to-zoom works natively via DOLLY_PAN;
    // desktop wheel events are intercepted in capture phase below for silky exponential dolly!
    controls.enableZoom = true;
    controls.touches = {
      ONE: THREE.TOUCH.ROTATE,
      TWO: THREE.TOUCH.DOLLY_PAN,
    };
    controls.minDistance = 2.8;
    controls.maxDistance = 40.0; // room for preset 3's whole-plate view
    controls.minPolarAngle = 0.14;
    controls.maxPolarAngle = Math.PI * 0.468;
    controls.autoRotate = true;
    controls.autoRotateSpeed = 0.10;
    controls.target.set(...SCENE_PARAMS.camera.target);
    controls.update();
    lensPass.setOrbitAnchor(controls.target);

    const stopAutoOrbit = () => {
      autoOrbit = false;
      if (controls) controls.autoRotate = false;
    };

    // Prevent Safari pinch-to-zoom page hijacking on iPadOS
    const preventGesture = (e: Event) => e.preventDefault();
    renderer.domElement.addEventListener('gesturestart', preventGesture, { passive: false });
    renderer.domElement.addEventListener('gesturechange', preventGesture, { passive: false });

    // Stop showcase auto-rotation the instant the user interacts, handing over full control!
    const activeTouchPointers = new Set<number>();
    let tapDownX = 0;
    let tapDownY = 0;
    let tapDownTime = 0;
    let tapMoved = false;
    let lastTapTime = 0;
    let lastTapX = 0;
    let lastTapY = 0;

    renderer.domElement.addEventListener(
      'pointerdown',
      (e: PointerEvent) => {
        stopAutoOrbit();
        lastInteractTime = performance.now();
        if (e.pointerType === 'touch') {
          activeTouchPointers.add(e.pointerId);
          if (activeTouchPointers.size === 1) {
            tapDownX = e.clientX;
            tapDownY = e.clientY;
            tapDownTime = performance.now();
            tapMoved = false;
          } else {
            // Multi-touch (pinch/pan): cancel any single-finger tap detection & clear wheel dolly target
            tapMoved = true;
            targetZoomDist = null;
          }
        }
      },
      { passive: true }
    );

    renderer.domElement.addEventListener(
      'pointermove',
      (e: PointerEvent) => {
        if (e.pointerType === 'touch' && activeTouchPointers.size === 1 && !tapMoved) {
          if (Math.hypot(e.clientX - tapDownX, e.clientY - tapDownY) > 16) {
            tapMoved = true;
          }
        }
      },
      { passive: true }
    );

    // Smooth exponential dolly zoom on desktop wheel / trackpad (capture phase overrides OrbitControls wheel handler cleanly
    // while leaving iPad 2-finger pinch-to-zoom intact!)
    renderer.domElement.addEventListener(
      'wheel',
      (e: WheelEvent) => {
        e.preventDefault();
        e.stopPropagation();
        flyT = 1.0; // Cancel any active fly-to gracefully
        stopAutoOrbit();
        lastInteractTime = performance.now();
        const curDist = targetZoomDist ?? built.camera.position.distanceTo(controls!.target);
        const delta = Math.max(-180, Math.min(180, e.deltaY));
        const factor = Math.exp(delta * 0.00125);
        targetZoomDist = Math.max(controls!.minDistance, Math.min(controls!.maxDistance, curDist * factor));
      },
      { capture: true, passive: false }
    );

    controls.addEventListener('start', () => {
      flyT = 1.0;
      stopAutoOrbit();
      lastInteractTime = performance.now();
      // Release desktop wheel dolly easing so touch 2-finger pinch-to-zoom never gets fought!
      targetZoomDist = null;
    });

    const flyToPresetLocal = (idx: number) => {
      const p = CAMERA_PRESETS[idx];
      if (!p || !controls) return;
      stopAutoOrbit();
      flyStartPos.copy(built.camera.position);
      flyStartTgt.copy(controls.target);
      flyEndPos.copy(p.pos);
      flyEndTgt.copy(p.target);
      flyT = 0.0;
      targetZoomDist = null;
      lastInteractTime = performance.now();
    };

    // Double-tap anywhere on the canvas on iPad/touch to smoothly fly back to Hero Overview!
    const onTouchPointerEnd = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') return;
      const wasSingle = activeTouchPointers.size === 1;
      activeTouchPointers.delete(e.pointerId);
      if (!wasSingle || tapMoved) return;
      const nowMs = performance.now();
      if (nowMs - tapDownTime > 280) return;
      if (nowMs - lastTapTime < 340 && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) < 34) {
        lastTapTime = 0;
        flyToPresetLocal(0);
      } else {
        lastTapTime = nowMs;
        lastTapX = e.clientX;
        lastTapY = e.clientY;
      }
    };
    renderer.domElement.addEventListener('pointerup', onTouchPointerEnd, { passive: true });
    renderer.domElement.addEventListener('pointercancel', (e: PointerEvent) => {
      activeTouchPointers.delete(e.pointerId);
      tapMoved = true;
    }, { passive: true });
  }

  const flyToPreset = (idx: number) => {
    const p = CAMERA_PRESETS[idx];
    if (!p || !controls) return;
    autoOrbit = false;
    controls.autoRotate = false;
    flyStartPos.copy(built.camera.position);
    flyStartTgt.copy(controls.target);
    flyEndPos.copy(p.pos);
    flyEndTgt.copy(p.target);
    flyT = 0.0;
    targetZoomDist = null;
    lastInteractTime = performance.now();
  };

  // Procedural 3D spatialized nature soundscape + warm felt-piano & violin chamber music.
  // The suspended AudioContext opens here, under the loader (a native call: ~250 ms on a 4x
  // throttled CPU), so the first touch only calls ctx.resume(). Not awaited: the graphs build when
  // the worker's bake lands, and "Ready" no longer waits for the bake. Opened after the first live
  // frame instead, it froze the fading-in scene for 330-510 ms in the phone probe.
  setLoaderProgress(99, 'Opening the soundscape…');
  await nextPaintFrame();
  const sa = createSpatialAudio(sceneVariant, controlMode);
  const cm = createCozyMusic(sceneVariant);
  spatialAudio = sa;
  cozyMusic = cm;
  void sa.prepare().then(() => cm.prepare(sa.getContext() ?? undefined));

  const soundBar = document.createElement('div');
  soundBar.className = 'scene-bar';

  const ICON_AUDIO_ON =
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M2.5 6.2h2.4l3.3-2.7v9L4.9 9.8H2.5a.8.8 0 0 1-.8-.8V7a.8.8 0 0 1 .8-.8z"/>' +
    '<path d="M11 5.6a3.4 3.4 0 0 1 0 4.8"/><path d="M13 3.7a6 6 0 0 1 0 8.6"/></svg>';
  const ICON_AUDIO_OFF =
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M2.5 6.2h2.4l3.3-2.7v9L4.9 9.8H2.5a.8.8 0 0 1-.8-.8V7a.8.8 0 0 1 .8-.8z"/>' +
    '<path d="M11 6l3.2 4"/><path d="M14.2 6L11 10"/></svg>';
  const ICON_MUSIC_ON =
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M6.2 12.2V4.3l7-1.5v7.9"/><circle cx="4.5" cy="12.2" r="1.7"/><circle cx="11.5" cy="10.7" r="1.7"/></svg>';
  const ICON_MUSIC_OFF =
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M6.2 12.2V4.3l7-1.5v5.1"/><circle cx="4.5" cy="12.2" r="1.7"/><path d="M2.2 2.2l11.6 11.6"/></svg>';
  const ICON_SUN =
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="8" cy="8" r="2.9"/><path d="M8 1.6v1.5M8 12.9v1.5M1.6 8h1.5M12.9 8h1.5M3.5 3.5l1.1 1.1M11.4 11.4l1.1 1.1M12.5 3.5l-1.1 1.1M4.6 11.4l-1.1 1.1"/></svg>';
  const ICON_MOON =
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M13.2 9.8A5.4 5.4 0 0 1 6.2 2.8a5.6 5.6 0 1 0 7 7z"/></svg>';

  const audioBtn = document.createElement('button');
  audioBtn.type = 'button';
  audioBtn.className = 'scene-icon-btn';

  const musicBtn = document.createElement('button');
  musicBtn.type = 'button';
  musicBtn.className = 'scene-icon-btn';

  const dayNightBtn = document.createElement('button');
  dayNightBtn.type = 'button';
  dayNightBtn.className = 'scene-icon-btn';

  // Icon only: the icon shows the state; aria-label names the action (keys M, N, T still work).
  const setIcon = (btn: HTMLButtonElement, iconSvg: string) => {
    btn.innerHTML = iconSvg;
  };

  const refreshAudioLabel = () => {
    const active = Boolean(spatialAudio?.isStarted() && !spatialAudio.isMuted());
    setIcon(audioBtn, active ? ICON_AUDIO_ON : ICON_AUDIO_OFF);
    audioBtn.classList.toggle('is-audio-on', active);
    audioBtn.setAttribute('aria-pressed', String(active));
    audioBtn.setAttribute('aria-label', active ? 'Mute 3D Audio' : 'Unmute 3D Audio');
  };
  const refreshMusicLabel = () => {
    const active = Boolean(cozyMusic?.isStarted() && !cozyMusic.isMuted());
    setIcon(musicBtn, active ? ICON_MUSIC_ON : ICON_MUSIC_OFF);
    musicBtn.classList.toggle('is-music-on', active);
    musicBtn.setAttribute('aria-pressed', String(active));
    musicBtn.setAttribute('aria-label', active ? 'Mute Music' : 'Unmute Music');
  };
  const refreshDayNightLabel = () => {
    const isNight = built.isNightTarget();
    setIcon(dayNightBtn, isNight ? ICON_MOON : ICON_SUN);
    dayNightBtn.classList.toggle('is-night', isNight);
    dayNightBtn.classList.toggle('is-day', !isNight);
    dayNightBtn.setAttribute('aria-pressed', String(isNight));
    dayNightBtn.setAttribute('aria-label', isNight ? 'Switch to Day' : 'Switch to Night');
    updateProceduralFavicon(isNight);
  };

  refreshAudioLabel();
  refreshMusicLabel();
  refreshDayNightLabel();
  soundBar.appendChild(audioBtn);
  soundBar.appendChild(musicBtn);
  soundBar.appendChild(dayNightBtn);

  // Scene picker: a native dropdown (phones get the system picker). Picking a scene reloads the
  // page with its ?scene=; other query parameters, such as ?control=first, are kept.
  const SCENES: Array<{ variant: SceneVariant; name: string }> = [
    { variant: 'classic', name: 'Classic' },
    { variant: 'modern', name: 'Modern' },
    { variant: 'train', name: 'Train' },
  ];
  const scenePicker = document.createElement('label');
  scenePicker.className = 'scene-select';
  const sceneSelect = document.createElement('select');
  sceneSelect.setAttribute('aria-label', 'Scene');
  for (const sc of SCENES) {
    const opt = document.createElement('option');
    opt.value = sc.variant;
    opt.textContent = sc.name;
    sceneSelect.appendChild(opt);
  }
  sceneSelect.value = sceneVariant;
  sceneSelect.addEventListener('change', () => {
    const params = new URLSearchParams(window.location.search);
    if (sceneSelect.value === 'classic') params.delete('scene');
    else params.set('scene', sceneSelect.value);
    const query = params.toString();
    window.location.assign(`${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
  });
  scenePicker.appendChild(sceneSelect);
  scenePicker.insertAdjacentHTML(
    'beforeend',
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 6.5L8 10l3.5-3.5"/></svg>'
  );
  soundBar.appendChild(scenePicker);
  document.body.appendChild(soundBar);

  let userExplicitMute = false;
  let userExplicitMusicMute = false;

  const ensureAudioStarted = () => {
    if (spatialAudio && !userExplicitMute && !spatialAudio.isStarted()) {
      void spatialAudio.start().then(() => {
        refreshAudioLabel();
        if (cozyMusic && !userExplicitMusicMute && !cozyMusic.isStarted()) {
          void cozyMusic.start(spatialAudio?.getContext() ?? undefined).then(refreshMusicLabel);
        }
      });
    } else if (cozyMusic && !userExplicitMusicMute && !cozyMusic.isStarted()) {
      void cozyMusic.start(spatialAudio?.getContext() ?? undefined).then(refreshMusicLabel);
    }
  };

  const handleAudioToggle = () => {
    if (!spatialAudio) return;
    if (!spatialAudio.isStarted()) {
      userExplicitMute = false;
      void spatialAudio.start().then(refreshAudioLabel);
    } else {
      const nowMuted = spatialAudio.toggleMute();
      userExplicitMute = nowMuted;
      refreshAudioLabel();
    }
  };

  const handleMusicToggle = () => {
    if (!cozyMusic) return;
    if (!cozyMusic.isStarted()) {
      userExplicitMusicMute = false;
      void cozyMusic.start(spatialAudio?.getContext() ?? undefined).then(refreshMusicLabel);
    } else {
      const nowMuted = cozyMusic.toggleMute();
      userExplicitMusicMute = nowMuted;
      refreshMusicLabel();
    }
  };

  const handleDayNightToggle = () => {
    built.toggleDayNight();
    refreshDayNightLabel();
  };

  audioBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    handleAudioToggle();
  });
  musicBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    handleMusicToggle();
  });
  dayNightBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    handleDayNightToggle();
  });
  renderer.domElement.addEventListener('pointerdown', ensureAudioStarted, { passive: true });
  renderer.domElement.addEventListener('pointerup', ensureAudioStarted, { passive: true });
  renderer.domElement.addEventListener('touchend', ensureAudioStarted, { passive: true });
  renderer.domElement.addEventListener('wheel', ensureAudioStarted, { passive: true });

  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'm' || e.key === 'M') {
      handleAudioToggle();
      return;
    }
    if (e.key === 'n' || e.key === 'N') {
      handleMusicToggle();
      return;
    }
    if (e.key === 't' || e.key === 'T') {
      handleDayNightToggle();
      return;
    }
    ensureAudioStarted();
    if (!isFirstPerson) {
      if (e.key >= '1' && e.key <= '5') {
        flyToPreset(Number(e.key) - 1);
      } else if (e.key === 'r' || e.key === 'R') {
        flyToPreset(0);
      } else if (e.code === 'Space') {
        e.preventDefault();
        autoOrbit = !autoOrbit;
        if (controls) controls.autoRotate = autoOrbit;
      }
    }
  });

  installDebugCopy({
    scene: sceneVariant,
    control: controlMode,
    camera: built.camera,
    root: built.scene,
    getNight: () => built.getNightBlend(),
  });
}

if (isCapture || isProbe) {
  window.__SCENE__ = built.scene;
  window.__CAMERA__ = built.camera;
  window.__RENDERER__ = renderer;
  window.__LENS__ = lensPass.uniforms;
  window.__LENS_BAND__ = () => lensPass.readBand(renderer);
  if (firstPerson) window.__FP__ = firstPerson;
  window.__SET_NIGHT__ = (e: number) => {
    built.setNightBlend(e);
    gradePass.uniforms.uNight.value = built.getNightBlend();
    hybridShadows.update(renderer, true);
  };
  window.__SET_CAMERA__ = (px, py, pz, tx, ty, tz, fov) => {
    built.camera.position.set(px, py, pz);
    if (typeof fov === 'number' && Number.isFinite(fov)) {
      built.camera.fov = fov;
      built.camera.updateProjectionMatrix();
    }
    built.camera.lookAt(tx, ty, tz);
    built.camera.updateMatrixWorld(true);
    if (controls) {
      controls.target.set(tx, ty, tz);
      controls.update();
    }
    lensPass.setOrbitAnchor(new THREE.Vector3(tx, ty, tz));
    renderer.info.reset();
    composer.render();
  };
  window.__RENDER_FRAME__ = () => {
    renderer.info.reset();
    composer.render();
  };
  // One whole live frame (update, shadows, render) for a serial perf probe; the pass list lets it
  // switch single passes off for a removal A/B.
  window.__STEP_FRAME__ = (now: number) => frame(now);
  window.__COMPOSER__ = composer;
  // Probes build their own counter materials and targets with the page's three.js.
  window.__THREE__ = THREE;
  window.__HYBRID_SHADOWS__ = hybridShadows;
}
window.__GEN_TIME_MS__ = +genTimeMs.toFixed(1);
window.__CPU_FRAME_MS__ = [];
window.__RENDERER_INFO__ = {
  calls: renderer.info.render.calls,
  triangles: renderer.info.render.triangles,
  geometries: renderer.info.memory.geometries,
  textures: renderer.info.memory.textures,
  programs: renderer.info.programs?.length ?? 0,
};
window.__SCENE_READY__ = true;

let prev = performance.now();
let liveFrameIdx = 0;
let activeDpr = dpr;
let emaFrameMs = 12.0;
const maxDpr = isCapture ? 1 : Math.min(window.devicePixelRatio || 1, dprCap);
const minDpr = isTouchDevice ? 0.85 : 1.0;

function applyPixelRatio(nextDpr: number) {
  activeDpr = nextDpr;
  renderer.setPixelRatio(activeDpr);
  composer.setPixelRatio(activeDpr);
  const { w, h } = getViewportSize();
  renderer.setSize(w, h);
  composer.setSize(w, h);
  gradePass.uniforms.uTexelSize.value.set(
    1 / Math.max(1, Math.floor(w * activeDpr)),
    1 / Math.max(1, Math.floor(h * activeDpr))
  );
}

const liveSunDir = new THREE.Vector3();

function animate(now: number) {
  requestAnimationFrame(animate);
  frame(now);
}

function frame(now: number) {
  const rawMs = now - prev;
  // The rAF timestamp can precede the performance.now() that seeded `prev`, so the first frame's
  // rawMs can be negative (-3 s on production); a negative dt blows up the animal pose smoothers.
  const dt = Math.min(0.05, Math.max(0, rawMs / 1000));
  prev = now;
  const c0 = performance.now();

  built.update(now * 0.001, dt);
  unrealDepthPass.setSunDirection(built.getKeyLightDir(liveSunDir));
  volumetricPass.setTime(now * 0.001);
  gradePass.uniforms.uTime.value = now * 0.001;

  if (firstPerson && !isCapture) {
    firstPerson.update(dt);
    const ws = firstPerson.getWaterState();
    gradePass.uniforms.uWaterOptics.value.set(
      ws.waterY,
      ws.eyeSubmerge,
      ws.wetLens,
      ws.inWater ? 1.0 : 0.0
    );
  } else if (controls) {
    if (flyT < 1.0) {
      flyT = Math.min(1.0, flyT + dt / flyDuration);
      // Quintic cinema ease-in-out
      const e = flyT < 0.5 ? 16 * flyT * flyT * flyT * flyT * flyT : 1 - Math.pow(-2 * flyT + 2, 5) / 2;
      built.camera.position.lerpVectors(flyStartPos, flyEndPos, e);
      controls.target.lerpVectors(flyStartTgt, flyEndTgt, e);
      if (flyT >= 1.0) {
        targetZoomDist = built.camera.position.distanceTo(controls.target);
      }
    } else if (targetZoomDist !== null) {
      tmpDir.subVectors(built.camera.position, controls.target);
      const curD = tmpDir.length();
      if (Math.abs(targetZoomDist - curD) > 0.002) {
        const nextD = curD + (targetZoomDist - curD) * (1 - Math.exp(-dt * 8.5));
        tmpDir.multiplyScalar(nextD / Math.max(0.001, curD));
        built.camera.position.copy(controls.target).add(tmpDir);
      }
    }
    controls.autoRotate = autoOrbit;
    controls.update();
  }

  if (spatialAudio) {
    spatialAudio.update(built.camera, now * 0.001, dt, built.getNightBlend());
    if (firstPerson && !isCapture) {
      spatialAudio.updateFoliageBrush(now * 0.001);
      spatialAudio.updateWaterWading(firstPerson.getWaterState(), now * 0.001, dt);
    }
  }
  if (cozyMusic) {
    cozyMusic.update();
  }

  if (!isCapture) {
    gradePass.uniforms.uNight.value = built.getNightBlend();
    // Update Hybrid PCSS Shadows EVERY frame at 60 FPS:
    //   - Rebuilds static depth ONLY while sun/moon moves during Day<->Night transitions
    //   - Always updates dynamic casters (spinning waterwheel, sheep, grandfather, swaying trees) at 60 FPS!
    liveFrameIdx++;
    hybridShadows.update(renderer, built.isTransitioning());
    // Camera-still Dynamic Resolution Scaling with hysteresis (never steps while camera moves -> zero crawl!)
    if (rawMs > 2 && rawMs < 80) {
      emaFrameMs = emaFrameMs * 0.92 + rawMs * 0.08;
      const cameraStill = flyT >= 1.0 && !autoOrbit && (now - lastInteractTime > 650);
      if (cameraStill && (liveFrameIdx % 30) === 0) {
        if (emaFrameMs > 16.0 && activeDpr > minDpr + 0.05) {
          applyPixelRatio(Math.max(minDpr, +(activeDpr - 0.25).toFixed(2)));
        } else if (emaFrameMs < 11.0 && activeDpr < maxDpr - 0.05) {
          applyPixelRatio(Math.min(maxDpr, +(activeDpr + 0.25).toFixed(2)));
        }
      }
    }
  }

  renderer.info.reset();
  composer.render();

  const c1 = performance.now();
  if (window.__CPU_FRAME_MS__ && window.__CPU_FRAME_MS__.length < 120) {
    window.__CPU_FRAME_MS__.push(c1 - c0);
  }
}
  // Phones: choose the start resolution from frames measured while the loader still covers the
  // canvas. The live scaler only steps while the camera is still, and the camera starts in
  // auto-orbit, so a slow phone would otherwise stay at full resolution until the first touch.
  if (isTouchDevice && !isCapture) {
    setLoaderProgress(99, 'Tuning resolution…');
    const savedOrbit = autoOrbit;
    autoOrbit = false;
    // Holds the live scaler (it waits for a still camera) while this measures.
    lastInteractTime = Infinity;
    const medianFrameMs = async (): Promise<number> => {
      const gaps: number[] = [];
      let last = -1;
      for (let i = 0; i < CALIB_SKIP + CALIB_FRAMES; i++) {
        const now = await new Promise<number>((r) => requestAnimationFrame(r));
        if (i >= CALIB_SKIP) gaps.push(now - last);
        last = now;
        frame(now);
      }
      gaps.sort((a, b) => a - b);
      return gaps[gaps.length >> 1];
    };
    const startDpr = activeDpr;
    const ms1 = await medianFrameMs();
    let ms2 = ms1;
    if (ms1 > CALIB_SLOW_MS) {
      // Fill cost scales with the pixel count, so with dpr squared; round down to 0.05.
      applyPixelRatio(Math.max(minDpr, Math.floor(activeDpr * Math.sqrt(CALIB_TARGET_MS / ms1) * 20) / 20));
      ms2 = await medianFrameMs();
      if (ms2 > ms1 * CALIB_FILL_GAIN) {
        // Fewer pixels did not help: the frame is not fill-bound, keep the sharp start resolution.
        applyPixelRatio(startDpr);
      } else if (ms2 > CALIB_SLOW_MS && activeDpr > minDpr + 0.01) {
        applyPixelRatio(minDpr);
      }
    }
    loadLog?.note(`start dpr ${startDpr} -> ${activeDpr} (${ms1.toFixed(1)} -> ${ms2.toFixed(1)} ms)`);
    autoOrbit = savedOrbit;
    lastInteractTime = performance.now();
  }

  loadLog?.ready(renderer);
  setLoaderProgress(100, 'Ready');
  if (isCapture) {
    dismissLoader(true);
  } else {
    requestAnimationFrame(() => dismissLoader(false));
  }

  requestAnimationFrame(animate);

  const handleViewportResize = () => {
    const { w, h } = getViewportSize();
    built.camera.aspect = w / h;
    built.camera.updateProjectionMatrix();
    applyPixelRatio(activeDpr);
  };
  window.addEventListener('resize', handleViewportResize);
  window.addEventListener('orientationchange', handleViewportResize);
  window.visualViewport?.addEventListener('resize', handleViewportResize);
}

void boot();
