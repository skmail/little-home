import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { buildScene } from './scene/buildScene';
import { createSpatialAudio, type SpatialAudioSystem } from './scene/audio';
import { LENS_COC_GLSL, LENS_VERT, LensBlurPass } from './lens';
import { UnrealDepthLightingPass } from './unrealDepthLight';
import { SCENE_PARAMS } from './scene/params';

declare global {
  interface Window {
    __SCENE_READY__?: boolean;
    __SCENE__?: THREE.Scene;
    __CAMERA__?: THREE.Camera;
    __RENDERER__?: THREE.WebGLRenderer;
    __LENS__?: Record<string, { value: unknown }>;
    __RENDER_FRAME__?: () => void;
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
const container = document.getElementById('app')!;

const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'high-performance',
  preserveDrawingBuffer: isCapture,
});
const dpr = isCapture ? 1 : Math.min(window.devicePixelRatio, 2);
renderer.setPixelRatio(dpr);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = SCENE_PARAMS.tone.exposure;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap; // three removed PCFSoftShadowMap and already fell back to this
// Count draw calls over the whole composer chain, not only its last full-screen pass.
renderer.info.autoReset = false;
container.appendChild(renderer.domElement);

const t0 = performance.now();
const built = buildScene(window.innerWidth / window.innerHeight, renderer);

// =========================================================================
// AAA SINGLE-MERGED POST-PROCESSING PIPELINE (MSAA HalfFloat + Subtle Bloom + Filmic Grading!)
// =========================================================================
const rtW = Math.floor(window.innerWidth * dpr);
const rtH = Math.floor(window.innerHeight * dpr);
const msaaTarget = new THREE.WebGLRenderTarget(rtW, rtH, {
  type: THREE.HalfFloatType,
  samples: isCapture ? 4 : 4,
  // The lens blur reads scene depth. The composer clones this target, so each buffer gets its own.
  depthTexture: new THREE.DepthTexture(rtW, rtH),
});
const composer = new EffectComposer(renderer, msaaTarget);
composer.setPixelRatio(dpr);
composer.setSize(window.innerWidth, window.innerHeight);

const renderPass = new RenderPass(built.scene, built.camera);
composer.addPass(renderPass);

// Unreal Engine–style half/quarter-res depth lighting pass (dual-radius GTAO + bilateral denoise + soft-knee HDR bloom)
const unrealDepthPass = new UnrealDepthLightingPass(built.camera, SCENE_PARAMS.lights.keyPosition);
composer.addPass(unrealDepthPass);

// Depth-of-field lens (see lens.ts): three half-res passes make the bokeh blur; the grade pass
// below composites it over the sharp image and adds the vignette.
const HERO_FOCUS_DIST = new THREE.Vector3(...SCENE_PARAMS.camera.position).distanceTo(
  new THREE.Vector3(...SCENE_PARAMS.camera.target)
);
const lensPass = new LensBlurPass(
  built.camera,
  HERO_FOCUS_DIST,
  isCapture ? 0.45 : 1.0,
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
    uVignette: { value: isCapture ? 0.0 : 0.14 },
    // Size of one render-target pixel in uv.
    uTexelSize: { value: new THREE.Vector2(1 / rtW, 1 / rtH) },
  },
  vertexShader: LENS_VERT,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform sampler2D tDof;
    uniform sampler2D tUnrealAO;
    uniform sampler2D tUnrealBloom;
    uniform vec3 uCamPos;
    uniform vec3 uCamFwd;
    uniform vec3 uCamRight;
    uniform vec3 uCamUp;
    uniform float uTanHalfFov;
    uniform float uAspect;
    uniform vec3 uSunDir;
    uniform float uVignette;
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

    void main() {
      // Lightweight directional + sub-pixel FXAA inside the existing grade pass (0 extra draw calls!)
      // Eliminates 1-pixel geometric sparkle/shimmer on thin grass, wildflowers & foliage under MSAA while keeping textures crisp.
      vec3 rgbM  = texture2D(tDiffuse, vUv).rgb;
      vec3 rgbNW = texture2D(tDiffuse, vUv + vec2(-uTexelSize.x, -uTexelSize.y)).rgb;
      vec3 rgbNE = texture2D(tDiffuse, vUv + vec2( uTexelSize.x, -uTexelSize.y)).rgb;
      vec3 rgbSW = texture2D(tDiffuse, vUv + vec2(-uTexelSize.x,  uTexelSize.y)).rgb;
      vec3 rgbSE = texture2D(tDiffuse, vUv + vec2( uTexelSize.x,  uTexelSize.y)).rgb;
      const vec3 lumaW = vec3(0.299, 0.587, 0.114);
      float lumaM  = dot(rgbM,  lumaW);
      float lumaNW = dot(rgbNW, lumaW);
      float lumaNE = dot(rgbNE, lumaW);
      float lumaSW = dot(rgbSW, lumaW);
      float lumaSE = dot(rgbSE, lumaW);
      float lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
      float lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
      float lumaRange = lumaMax - lumaMin;

      vec3 col = rgbM;
      if (lumaRange > max(0.035, lumaMax * 0.08)) {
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

        // Also damp isolated 1-pixel sub-pixel fireflies/shimmer spikes without blurring smooth macro edges
        vec3 rgbAvg = 0.25 * (rgbNW + rgbNE + rgbSW + rgbSE);
        float lumaAvg = 0.25 * (lumaNW + lumaNE + lumaSW + lumaSE);
        float subpix = clamp(abs(lumaM - lumaAvg) / max(lumaRange, 1e-4), 0.0, 1.0);
        subpix = smoothstep(0.35, 1.0, subpix);
        col = mix(fxaaCol, mix(fxaaCol, rgbAvg, 0.42), subpix * 0.65);
      }

      // =========================================================================
      // UNREAL ENGINE–STYLE DEPTH LIGHTING (Multi-Bounce GTAO + Height Fog + Sun Scatter)
      // =========================================================================
      float viewZ = lensViewZ(vUv);
      vec2 ndc = vUv * 2.0 - 1.0;
      vec3 viewRay = normalize(uCamFwd + uCamRight * (ndc.x * uTanHalfFov * uAspect) + uCamUp * (ndc.y * uTanHalfFov));
      vec3 worldPos = uCamPos + viewRay * (viewZ / max(dot(viewRay, uCamFwd), 1e-4));
      float rXZ = length(worldPos.xz);
      float dioramaMask = (1.0 - smoothstep(8.55, 9.25, rXZ)) * (1.0 - smoothstep(uCamFar * 0.85, uCamFar * 0.95, viewZ));
      float contactMask = (1.0 - smoothstep(8.75, 9.85, rXZ)) * (1.0 - smoothstep(uCamFar * 0.85, uCamFar * 0.95, viewZ));

      // 1. Colored Multi-Bounce GTAO + cool sky-cavity shadow temperature shift
      float rawAO = texture2D(tUnrealAO, vUv).r;
      float aoStrength = mix(0.50, 0.92, dioramaMask) * contactMask;
      float ao = mix(1.0, rawAO, aoStrength);
      vec3 albedoProxy = clamp(col / (col + 0.48), 0.04, 0.92);
      vec3 mbAO = unrealMultiBounceAO(ao, albedoProxy);
      // Deep crevices lean cool atmospheric slate-blue like UE5 Lumen SkyLight occlusion
      vec3 cavityTint = mix(vec3(0.84, 0.91, 1.08), vec3(1.0), smoothstep(0.28, 0.92, ao));
      col *= mbAO * cavityTint;

      // 2. Depth-Layered ExponentialHeightFog & Directional Golden Sun In-Scattering
      //    Sculpts distinct foreground / midground / background depth planes across the diorama valley!
      float depthNear = max(vFocusDist - 6.8, 1.0);
      float depthSpan = smoothstep(depthNear, depthNear + 18.5, viewZ);
      float heightFog = exp(-max(worldPos.y - 0.35, 0.0) * 0.50);
      float sunSide = smoothstep(-5.5, 6.5, worldPos.x * 0.55 - worldPos.z * 0.85);
      float sunAlign = pow(max(dot(viewRay, uSunDir), 0.0), 3.2);
      vec3 shadowMistCol = vec3(0.18, 0.27, 0.38);
      vec3 sunlitMistCol = vec3(0.92, 0.72, 0.46);
      vec3 fogCol = mix(shadowMistCol, sunlitMistCol, clamp(sunSide * 0.65 + sunAlign * 0.55, 0.0, 1.0));
      float fogAmt = depthSpan * (0.032 + 0.072 * heightFog) * dioramaMask;
      col = mix(col, fogCol, fogAmt);
      col += vec3(0.92, 0.62, 0.30) * sunAlign * depthSpan * heightFog * 0.052 * dioramaMask;

      // Silky photographic DoF composite: C2-smooth far-field roll-in + natural soft near-field bleed (zero hard blur cliff!)
      vec4 dof = texture2D(tDof, vUv);
      float pixelCoc = lensCoc(vUv);
      float farMix = smoothstep(uTexelSize.y * 0.55, uTexelSize.y * 3.25, max(0.0, pixelCoc));
      float dofMix = clamp(farMix + dof.a - farMix * dof.a, 0.0, 1.0);
      col = mix(col, dof.rgb, dofMix);

      // 3. Soft HDR Filmic Bloom (warm cottage windows, castle hearth, waterfall & water glints)
      vec3 bloom = texture2D(tUnrealBloom, vUv).rgb;
      col += bloom * (0.16 * dioramaMask + 0.025 * (1.0 - dioramaMask));

      // 4. UE5 Filmic Shadow/Highlight Color Separation & Velvety Local Depth Contrast (diorama only!)
      float lum = dot(col, lumaW);
      float shadowW = 1.0 - smoothstep(0.02, 0.22, lum);
      float highW = smoothstep(0.32, 1.15, lum);
      vec3 splitTone = mix(vec3(1.0), vec3(0.93, 0.96, 1.06), shadowW * 0.55);
      splitTone *= mix(vec3(1.0), vec3(1.04, 1.01, 0.96), highW * 0.45);
      // Gentle filmic toe deepening so contact cavities & forest floor hold rich 3D depth
      vec3 graded = col * splitTone;
      float toe = mix(0.90, 1.05, smoothstep(0.03, 0.42, lum));
      graded *= toe;
      col = mix(col, graded, dioramaMask);

      // Lens vignette for the live view only; the reference backdrop is flat, so capture uses 0.
      vec2 d = vUv - 0.5;
      col *= clamp(1.0 - dot(d, d) * uVignette * 2.2, 0.78, 1.0);

      // Alpha is forced to 1. The spruce cards use alpha-to-coverage, so their edge pixels carry
      // alpha < 1 in the scene buffer; passed on to the canvas, the page showed through as white specks.
      gl_FragColor = vec4(max(col, 0.0), 1.0);
    }
  `,
});
const gradePass = new ShaderPass(CinematicGradeShader);
composer.addPass(gradePass);
composer.addPass(new OutputPass());


renderer.compile(built.scene, built.camera);
// Initial shadow pass + warm-up render
renderer.shadowMap.autoUpdate = true;
composer.render();
const genTimeMs = performance.now() - t0;

// In capture mode freeze shadow map; in live mode throttle shadow updates (every 5th frame = 12Hz for slow walkers,
// cutting ~80% of live GPU shadow rasterization cost on a 99.8% static world!).
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.needsUpdate = true;
if (isCapture) {
  composer.render();
}

// =========================================================================
// CINEMATIC EASED ORBIT CONTROLS + SMOOTH DOLLY + CAMERA PRESETS
// =========================================================================
let controls: OrbitControls | null = null;
let spatialAudio: SpatialAudioSystem | null = null;
interface CameraPreset {
  pos: THREE.Vector3;
  target: THREE.Vector3;
}
const CAMERA_PRESETS: CameraPreset[] = [
  { pos: new THREE.Vector3(...SCENE_PARAMS.camera.position), target: new THREE.Vector3(...SCENE_PARAMS.camera.target) }, // 1: Hero Overview
  { pos: new THREE.Vector3(-0.2, 4.4, 2.8),                  target: new THREE.Vector3(-2.4, 1.8, -1.8) },                // 2: Village & Watermill
  { pos: new THREE.Vector3(-0.6, 3.6, 7.6),                  target: new THREE.Vector3(0.4, 0.95, 2.8) },                 // 3: Bridge & Rocky Cove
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
let autoOrbit = false;
let lastInteractTime = performance.now();

if (!isCapture) {
  controls = new OrbitControls(built.camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.042;
  controls.rotateSpeed = 0.56;
  controls.panSpeed = 0.54;
  controls.enableZoom = false; // Handled below with silky exponential eased dolly!
  controls.minDistance = 2.8;
  controls.maxDistance = 32.0;
  controls.minPolarAngle = 0.14;
  controls.maxPolarAngle = Math.PI * 0.468;
  controls.autoRotate = false;
  controls.autoRotateSpeed = 0.38;
  controls.target.set(...SCENE_PARAMS.camera.target);
  controls.update();
  lensPass.setFocusTarget(controls.target);

  targetZoomDist = built.camera.position.distanceTo(controls.target);

  // Smooth exponential dolly zoom on wheel / trackpad pinch!
  renderer.domElement.addEventListener(
    'wheel',
    (e: WheelEvent) => {
      e.preventDefault();
      flyT = 1.0; // Cancel any active fly-to gracefully
      lastInteractTime = performance.now();
      const curDist = targetZoomDist ?? built.camera.position.distanceTo(controls!.target);
      const delta = Math.max(-180, Math.min(180, e.deltaY));
      const factor = Math.exp(delta * 0.00125);
      targetZoomDist = Math.max(controls!.minDistance, Math.min(controls!.maxDistance, curDist * factor));
    },
    { passive: false }
  );

  controls.addEventListener('start', () => {
    flyT = 1.0;
    lastInteractTime = performance.now();
    targetZoomDist = built.camera.position.distanceTo(controls!.target);
  });

  const flyToPreset = (idx: number) => {
    const p = CAMERA_PRESETS[idx];
    if (!p || !controls) return;
    flyStartPos.copy(built.camera.position);
    flyStartTgt.copy(controls.target);
    flyEndPos.copy(p.pos);
    flyEndTgt.copy(p.target);
    flyT = 0.0;
    targetZoomDist = null;
    lastInteractTime = performance.now();
  };

  // Procedural 3D spatialized ambient soundscape (unlocks smoothly on first user interaction or Sound pill click!)
  spatialAudio = createSpatialAudio();
  const audioBtn = document.createElement('button');
  audioBtn.type = 'button';
  audioBtn.style.cssText =
    'position:fixed;left:14px;bottom:14px;padding:6px 12px;border-radius:999px;border:1px solid rgba(255,255,255,0.16);' +
    'background:rgba(18,18,16,0.52);color:rgba(245,242,235,0.92);font:500 11px/1.3 system-ui,-apple-system,sans-serif;' +
    'backdrop-filter:blur(8px);letter-spacing:0.02em;cursor:pointer;user-select:none;transition:background 0.2s;';
  const refreshAudioLabel = () => {
    const active = spatialAudio?.isStarted() && !spatialAudio.isMuted();
    audioBtn.textContent = active ? '🔊 3D Audio: On (M)' : '🔇 3D Audio: Off (M)';
    audioBtn.style.background = active ? 'rgba(28,54,48,0.68)' : 'rgba(18,18,16,0.52)';
  };
  refreshAudioLabel();
  document.body.appendChild(audioBtn);

  let userExplicitMute = false;
  const ensureAudioStarted = () => {
    if (!spatialAudio || userExplicitMute) return;
    if (!spatialAudio.isStarted()) {
      void spatialAudio.start().then(refreshAudioLabel);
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
  audioBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    handleAudioToggle();
  });
  renderer.domElement.addEventListener('pointerdown', ensureAudioStarted, { passive: true });
  renderer.domElement.addEventListener('wheel', ensureAudioStarted, { passive: true });

  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'm' || e.key === 'M') {
      handleAudioToggle();
      return;
    }
    ensureAudioStarted();
    if (e.key >= '1' && e.key <= '5') {
      flyToPreset(Number(e.key) - 1);
    } else if (e.key === 'r' || e.key === 'R') {
      flyToPreset(0);
    } else if (e.code === 'Space') {
      e.preventDefault();
      autoOrbit = !autoOrbit;
      if (controls) controls.autoRotate = autoOrbit;
    }
  });

  // Minimal unobtrusive cinema camera HUD pill (bottom-right)
  const hud = document.createElement('div');
  hud.style.cssText =
    'position:fixed;right:14px;bottom:14px;padding:6px 12px;border-radius:999px;' +
    'background:rgba(18,18,16,0.48);color:rgba(245,242,235,0.88);font:500 11px/1.3 system-ui,-apple-system,sans-serif;' +
    'backdrop-filter:blur(8px);letter-spacing:0.02em;pointer-events:none;user-select:none;';
  hud.textContent = 'Drag: Orbit · Scroll: Dolly · 1–5: Cinema Views · Space: Auto-Orbit · M: Audio · R: Reset';
  document.body.appendChild(hud);
}

if (isCapture) {
  window.__SCENE__ = built.scene;
  window.__CAMERA__ = built.camera;
  window.__RENDERER__ = renderer;
  window.__LENS__ = lensPass.uniforms;
  window.__RENDER_FRAME__ = () => {
    renderer.info.reset();
    composer.render();
  };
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
const maxDpr = isCapture ? 1 : Math.min(window.devicePixelRatio, 2);
const minDpr = 1.0;

function applyPixelRatio(nextDpr: number) {
  activeDpr = nextDpr;
  renderer.setPixelRatio(activeDpr);
  composer.setPixelRatio(activeDpr);
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setSize(w, h);
  composer.setSize(w, h);
  gradePass.uniforms.uTexelSize.value.set(
    1 / Math.max(1, Math.floor(w * activeDpr)),
    1 / Math.max(1, Math.floor(h * activeDpr))
  );
}

function animate(now: number) {
  requestAnimationFrame(animate);
  const rawMs = now - prev;
  const dt = Math.min(0.05, rawMs / 1000);
  prev = now;
  const c0 = performance.now();

  built.update(now * 0.001, dt);

  if (controls) {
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
    // Gentle automatic showcase orbit kicks in softly after 22s of idle viewing unless user toggled manually
    if (!autoOrbit && now - lastInteractTime > 22000) {
      controls.autoRotate = true;
      controls.autoRotateSpeed = 0.24;
    } else if (!autoOrbit) {
      controls.autoRotate = false;
    }
    controls.update();
  }

  if (spatialAudio) {
    spatialAudio.update(built.camera, now * 0.001, dt);
  }

  if (!isCapture) {
    // Refresh shadows every 5th frame (~12 Hz) for slow walkers/wheel -> 80% lower live shadow-pass GPU load!
    if ((liveFrameIdx++ % 5) === 0) {
      renderer.shadowMap.needsUpdate = true;
    }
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
requestAnimationFrame(animate);

window.addEventListener('resize', () => {
  const w = window.innerWidth;
  const h = window.innerHeight;
  built.camera.aspect = w / h;
  built.camera.updateProjectionMatrix();
  applyPixelRatio(activeDpr);
});
