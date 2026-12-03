import './style.css';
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
import { WaterBackdropRenderPass } from './waterPass';
import { HybridShadowSystem, installHybridPCSSShadowChunk } from './scene/hybridShadows';
import { getControlMode, getSceneVariant, SCENE_PARAMS } from './scene/params';
import { createFirstPersonController, type FirstPersonHandle } from './firstPerson';
import { installDebugCopy } from './debugInfo';
import { updateProceduralFavicon } from './favicon';

// Install our custom 1-tap early-out Contact-Hardening PCSS shadow shader chunk BEFORE materials compile!
installHybridPCSSShadowChunk();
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

const container = document.getElementById('app')!;
const loaderEl = document.getElementById('loader');
const loaderBarEl = document.getElementById('loader-bar');
const loaderStatusEl = document.getElementById('loader-status');

const setLoaderProgress = (pct: number, label: string) => {
  if (loaderBarEl) loaderBarEl.style.width = `${Math.max(4, Math.min(100, Math.round(pct)))}%`;
  if (loaderStatusEl) loaderStatusEl.textContent = label;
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
// Custom Hybrid Static+Dynamic Contact-Hardening PCSS Shadow Engine uses BasicShadowMap's sampler2D slot
// with our globally patched ShaderChunk.shadowmap_pars_fragment (autoUpdate stays false; HybridShadowSystem drives updates!)
renderer.shadowMap.type = THREE.BasicShadowMap;
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.needsUpdate = false;
// Count draw calls over the whole composer chain, not only its last full-screen pass.
renderer.info.autoReset = false;
container.appendChild(renderer.domElement);

async function boot(): Promise<void> {
  const t0 = performance.now();
  // Kick off off-screen audio DSP synthesis in parallel with procedural texture worker!
  if (!isCapture) {
    void prewarmAudioBuffersAsync();
  }
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const built = await buildSceneAsync(initSize.w / initSize.h, renderer, {
    onProgress: (pct, label) => setLoaderProgress(pct * 0.94, label),
    yieldFrames: !isCapture,
    maxAnisotropy: maxAniso,
    variant: sceneVariant,
  });

  setLoaderProgress(96, 'Warming optics & shadows…');
  if (!isCapture) {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }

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
const renderPass = new WaterBackdropRenderPass(built.scene, built.camera);
composer.addPass(renderPass);

// Unreal Engine–style half/quarter-res depth lighting pass (dual-radius GTAO + bilateral denoise + 1-bounce SSGI)
const initSunPos: [number, number, number] = [
  built.keyLight.position.x,
  built.keyLight.position.y,
  built.keyLight.position.z,
];
const unrealDepthPass = new UnrealDepthLightingPass(built.camera, initSunPos);
composer.addPass(unrealDepthPass);

// Depth-of-field lens (see lens.ts): three half-res passes make the bokeh blur; the grade pass
// below composites it over the sharp image and adds the vignette.
const HERO_FOCUS_DIST = new THREE.Vector3(...SCENE_PARAMS.camera.position).distanceTo(
  new THREE.Vector3(...SCENE_PARAMS.camera.target)
);
const lensPass = new LensBlurPass(
  built.camera,
  HERO_FOCUS_DIST,
  isFirstPerson ? 0.0 : isCapture ? 0.45 : 1.0,
  isCapture,
  unrealDepthPass.uniforms.tUnrealAO.value
);
composer.addPass(lensPass);

const CinematicGradeShader = new THREE.ShaderMaterial({
  uniforms: {
    ...lensPass.uniforms,
    ...unrealDepthPass.uniforms,
    tDiffuse: { value: null },
    tDof: { value: lensPass.texture },
    uExposure: { value: SCENE_PARAMS.tone.exposure },
    uVignette: { value: isCapture ? 0.0 : isFirstPerson ? 0.08 : 0.14 },
    uLiveOptics: { value: isCapture ? 0.0 : 1.0 },
    uModernLook: { value: sceneVariant === 'modern' || sceneVariant === 'train' ? 1.0 : 0.0 },
    uDofScale: { value: isFirstPerson ? 0.0 : 1.0 },
    uTime: { value: 0.0 },
    uNight: { value: 0.0 },
    // Size of one render-target pixel in uv.
    uTexelSize: { value: new THREE.Vector2(1 / rtW, 1 / rtH) },
  },
  vertexShader: LENS_VERT,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform sampler2D tDof;
    uniform sampler2D tUnrealAO;
    uniform sampler2D tUnrealGI;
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
    uniform float uDofScale;
    uniform float uTime;
    uniform float uNight;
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

    // =========================================================================
    // CUSTOM DUAL-STOCK CINEMA TONEMAPPER (Zero OutputPass, Low Register Footprint -> Locked 60 FPS!)
    //   - Day  (uNight = 0): Deep-Toe Filmic Cinema (velvety dark shadows, emerald foliage, crisp porcelain!)
    //   - Night(uNight = 1): Vision3 500T Night Curve (silky midnight shadows + creamy unclipped fireflies & hearth!)
    // =========================================================================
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

      // Highlight-only creamy desaturation (kicks in gently >1.45 in Day, >0.85 at Night so fireflies & hearth glow like AgX!)
      float peak = max(c.r, max(c.g, c.b));
      float hiStart = mix(1.45, 0.82, nightAmt);
      float hiDesat = smoothstep(hiStart, hiStart + 3.4, peak) * mix(0.22, 0.42, nightAmt);
      float hiLuma = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(c, vec3(hiLuma), hiDesat);

      // Deep-toe cinema RRT+ODT S-curve (velvety dark shadows in Day, slightly lifted midnight latitude at Night!)
      c = CINEMA_IN * c;
      vec3 a = c * (c + 0.0245786) - 0.000090537;
      vec3 b = c * (0.983729 * c + 0.4329510) + 0.238081;
      vec3 lin = clamp(CINEMA_OUT * (a / b), 0.0, 1.0);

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
          col = mix(col, casCol, focusSharpMask * mix(0.72, 0.82, uModernLook));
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
        col *= mbAO * cavityTint * contactShad * contactTint;

        // 2. Shadow-Safe 1-Bounce SSGI Color Bleed
        if (dioramaMask > 0.001 || uNight > 0.01) {
          gi = texture2D(tUnrealGI, vUv).rgb;
          float shadowGuard = smoothstep(0.45, 0.92, ao) * smoothstep(0.55, 0.95, contactShad);
          float giGain = mix(mix(0.055, 0.085, uModernLook) * shadowGuard, 0.36, uNight);
          col += gi * albedoProxy * (giGain * dioramaMask + 0.04 * uNight * (contactMask - dioramaMask));
        }
      }

      // 3. Depth-Layered ExponentialHeightFog & Directional Sun In-Scattering (skipped on ~45% studio backdrop/plate!)
      float depthSpan = 0.0;
      float heightFog = 0.0;
      float sunSide = 0.0;
      float sunAlign = 0.0;
      vec3 fogCol = vec3(0.0);
      float fogAmt = 0.0;
      if (dioramaMask > 0.001 || (uModernLook > 0.5 && contactMask > 0.001)) {
        float depthNear = max(vFocusBand.z - 6.8, 1.0);
        depthSpan = smoothstep(depthNear, depthNear + 18.5, viewZ);
        heightFog = exp(-max(worldPos.y - 0.35, 0.0) * 0.50);
        sunSide = smoothstep(-5.5, 6.5, worldPos.x * 0.55 - worldPos.z * 0.85);
        sunAlign = pow(max(dot(viewRay, uSunDir), 0.0), 3.2);
        vec3 shadowMistCol = mix(vec3(0.18, 0.27, 0.38), vec3(0.05, 0.09, 0.19), uNight);
        vec3 sunlitMistCol = mix(vec3(0.92, 0.72, 0.46), vec3(0.13, 0.21, 0.38), uNight);
        fogCol = mix(shadowMistCol, sunlitMistCol, clamp(sunSide * 0.65 + sunAlign * 0.55, 0.0, 1.0));
        fogAmt = depthSpan * (0.032 + 0.072 * heightFog) * dioramaMask;
        if (uModernLook < 0.5) {
          col = mix(col, fogCol, fogAmt);
          col += vec3(0.92, 0.62, 0.30) * sunAlign * depthSpan * heightFog * 0.052 * (1.0 - uNight * 0.85) * dioramaMask;
        }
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

      // 4a. Modern 360° Camera-Relative Aerial Perspective & River-Valley Mist (APPLIED AFTER DoF!)
      if (uModernLook > 0.5 && contactMask > 0.001) {
        float nearClear = 1.0 - dofC.a * uDofScale;
        col = mix(col, fogCol, fogAmt * nearClear);
        col += vec3(0.92, 0.62, 0.30) * sunAlign * depthSpan * heightFog * 0.045 * (1.0 - uNight * 0.85) * dioramaMask * nearClear;

        float farDepth = smoothstep(vFocusBand.z + 0.5, vFocusBand.z + 13.5, viewZ);
        float aerialAmt = clamp(farDepth * 0.20, 0.0, 0.22) * dioramaMask * nearClear;
        vec3 aerialCol = mix(
          mix(vec3(0.48, 0.59, 0.74), vec3(0.86, 0.75, 0.60), clamp(sunSide * 0.50 + sunAlign * 0.45, 0.0, 1.0)),
          vec3(0.06, 0.10, 0.20),
          uNight
        );
        col = mix(col, aerialCol, aerialAmt * mix(1.0, 0.65, uNight));

        float valleyMask = exp(-max(worldPos.y - 0.15, 0.0) * 1.05) * smoothstep(vFocusBand.z - 2.5, vFocusBand.z + 10.5, viewZ);
        float riverZone = exp(-pow((worldPos.x - 1.4) * 0.28, 2.0)) * dioramaMask;
        vec3 valleyMistCol = mix(
          mix(vec3(0.58, 0.70, 0.80), vec3(1.02, 0.82, 0.56), clamp(sunSide * 0.68 + sunAlign * 0.40, 0.0, 1.0)),
          vec3(0.08, 0.14, 0.26),
          uNight
        );
        float valleyAmt = valleyMask * (0.040 + 0.070 * riverZone) * nearClear;
        col = mix(col, valleyMistCol, valleyAmt);
        col += vec3(1.0, 0.72, 0.38) * valleyMask * (0.032 + 0.052 * riverZone) * (0.35 + 0.65 * sunSide) * (1.0 - uNight * 0.90) * nearClear;
      }

      // 4b & 5. Physical Optical Bloom, Halation, Split-Tone, Local Clarity & Kodak 2383 Grade (strictly gated to diorama pixels!)
      if (dioramaMask > 0.001) {
        if (uModernLook > 0.5) {
          vec3 dofWide = 0.5 * (
            texture2D(tDof, clamp(vUv + vec2(uTexelSize.x * 5.5, uTexelSize.y * 3.5), vec2(0.001), vec2(0.999))).rgb +
            texture2D(tDof, clamp(vUv - vec2(uTexelSize.x * 5.5, uTexelSize.y * 3.5), vec2(0.001), vec2(0.999))).rgb
          );
          vec3 tightHi = max(dofC.rgb - vec3(mix(0.86, 0.52, uNight)), vec3(0.0));
          vec3 wideHi  = max(dofWide  - vec3(mix(0.82, 0.48, uNight)), vec3(0.0));
          vec3 giHi    = max(gi       - vec3(mix(0.75, 0.40, uNight)), vec3(0.0));
          vec3 veil = (tightHi * 0.11 + wideHi * 0.09 + giHi * 0.08) * mix(1.0, 1.45, uNight);
          float hiPeak = max(wideHi.r, max(wideHi.g, wideHi.b));
          vec3 halation = vec3(1.0, 0.44, 0.15) * (hiPeak * 0.065) * mix(1.0, 1.35, uNight);
          col += (veil + halation) * dioramaMask;

          float flareCorner = smoothstep(0.12, 1.18, vUv.x * 0.65 + vUv.y * 0.60);
          col += vec3(1.0, 0.78, 0.46) * (flareCorner * flareCorner) * 0.028 * (1.0 - uNight * 0.92) * dioramaMask;
        }

        float lum = dot(col, lumaW);
        float shadowW = 1.0 - smoothstep(0.02, 0.24, lum);
        float highW = smoothstep(0.32, 1.15, lum);
        vec3 splitTone = mix(vec3(1.0), mix(vec3(0.92, 0.96, 1.07), vec3(0.86, 0.93, 1.10), uModernLook), shadowW * mix(0.58, 0.72, uModernLook));
        splitTone *= mix(vec3(1.0), mix(vec3(1.04, 1.01, 0.96), vec3(1.06, 1.01, 0.93), uModernLook), highW * mix(0.45, 0.56, uModernLook));
        vec3 graded = col * splitTone;
        float toe = mix(mix(0.87, 0.82, uModernLook), mix(1.06, 1.08, uModernLook), smoothstep(0.025, 0.44, lum));
        graded *= toe;

        if (uModernLook > 0.5) {
          float localAvgLum = max(dot(gi, lumaW), 0.02);
          float microRel = clamp((lum - localAvgLum) / (localAvgLum + 0.16), -0.35, 0.35);
          graded *= 1.0 + microRel * 0.11 * (1.0 - dofMix * 0.75);
          float greenDom = clamp((graded.g - max(graded.r, graded.b)) * 2.2, 0.0, 1.0);
          graded *= mix(vec3(1.0), vec3(0.955, 1.005, 1.045), greenDom * 0.32);
        }

        col = mix(col, graded, dioramaMask * (1.0 - uNight * 0.85));
      }

      // 6. Optical Vignette in linear space (subtle natural 35mm cinema lens falloff on modern even in captures!)
      float vigStrength = max(uVignette, uModernLook * 0.11);
      col *= clamp(1.0 - dot(d, d) * vigStrength * 2.2, 0.76, 1.0);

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

// Initial full static+dynamic shadow pass + shader compilation warm-up render
hybridShadows.update(renderer, true);
renderer.compile(built.scene, built.camera);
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

  // Procedural 3D spatialized nature soundscape + warm felt-piano & violin chamber music
  // Pre-open the suspended AudioContext + HRTF/Convolver graphs during loading so the user's
  // very first click/touch to grab the camera only calls ctx.resume() (0.05 ms -> ZERO freeze!).
  spatialAudio = createSpatialAudio(sceneVariant, controlMode);
  cozyMusic = createCozyMusic();
  await spatialAudio.prepare();
  await cozyMusic.prepare(spatialAudio.getContext() ?? undefined);

  const soundBar = document.createElement('div');
  soundBar.className = 'scene-bar';

  const ICON_AUDIO_ON =
    '<svg class="scene-pill-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M2.5 6.2h2.4l3.3-2.7v9L4.9 9.8H2.5a.8.8 0 0 1-.8-.8V7a.8.8 0 0 1 .8-.8z"/>' +
    '<path d="M11 5.6a3.4 3.4 0 0 1 0 4.8"/><path d="M13 3.7a6 6 0 0 1 0 8.6"/></svg>';
  const ICON_AUDIO_OFF =
    '<svg class="scene-pill-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M2.5 6.2h2.4l3.3-2.7v9L4.9 9.8H2.5a.8.8 0 0 1-.8-.8V7a.8.8 0 0 1 .8-.8z"/>' +
    '<path d="M11 6l3.2 4"/><path d="M14.2 6L11 10"/></svg>';
  const ICON_MUSIC_ON =
    '<svg class="scene-pill-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M6.2 12.2V4.3l7-1.5v7.9"/><circle cx="4.5" cy="12.2" r="1.7"/><circle cx="11.5" cy="10.7" r="1.7"/></svg>';
  const ICON_MUSIC_OFF =
    '<svg class="scene-pill-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M6.2 12.2V4.3l7-1.5v5.1"/><circle cx="4.5" cy="12.2" r="1.7"/><path d="M2.2 2.2l11.6 11.6"/></svg>';
  const ICON_SUN =
    '<svg class="scene-pill-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="8" cy="8" r="2.9"/><path d="M8 1.6v1.5M8 12.9v1.5M1.6 8h1.5M12.9 8h1.5M3.5 3.5l1.1 1.1M11.4 11.4l1.1 1.1M12.5 3.5l-1.1 1.1M4.6 11.4l-1.1 1.1"/></svg>';
  const ICON_MOON =
    '<svg class="scene-pill-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M13.2 9.8A5.4 5.4 0 0 1 6.2 2.8a5.6 5.6 0 1 0 7 7z"/></svg>';

  const audioBtn = document.createElement('button');
  audioBtn.type = 'button';
  audioBtn.className = 'scene-pill';

  const musicBtn = document.createElement('button');
  musicBtn.type = 'button';
  musicBtn.className = 'scene-pill';

  const dayNightBtn = document.createElement('button');
  dayNightBtn.type = 'button';
  dayNightBtn.className = 'scene-pill';

  const setPillContent = (btn: HTMLButtonElement, iconSvg: string, label: string, keyHint: string) => {
    btn.innerHTML = `${iconSvg}<span>${label}</span><span class="scene-pill-key">${keyHint}</span>`;
  };

  const refreshAudioLabel = () => {
    const active = Boolean(spatialAudio?.isStarted() && !spatialAudio.isMuted());
    setPillContent(audioBtn, active ? ICON_AUDIO_ON : ICON_AUDIO_OFF, '3D Audio', 'M');
    audioBtn.classList.toggle('is-audio-on', active);
    audioBtn.setAttribute('aria-pressed', String(active));
    audioBtn.setAttribute('aria-label', active ? 'Mute 3D Audio' : 'Unmute 3D Audio');
  };
  const refreshMusicLabel = () => {
    const active = Boolean(cozyMusic?.isStarted() && !cozyMusic.isMuted());
    setPillContent(musicBtn, active ? ICON_MUSIC_ON : ICON_MUSIC_OFF, 'Music', 'N');
    musicBtn.classList.toggle('is-music-on', active);
    musicBtn.setAttribute('aria-pressed', String(active));
    musicBtn.setAttribute('aria-label', active ? 'Mute Music' : 'Unmute Music');
  };
  const refreshDayNightLabel = () => {
    const isNight = built.isNightTarget();
    setPillContent(dayNightBtn, isNight ? ICON_MOON : ICON_SUN, isNight ? 'Night' : 'Day', 'T');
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
  gradePass.uniforms.uTime.value = now * 0.001;

  if (firstPerson && !isCapture) {
    firstPerson.update(dt);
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
      spatialAudio.updateFoliageBrush(firstPerson.getFoliageContact(), now * 0.001, dt);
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
