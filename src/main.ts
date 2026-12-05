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
import { LENS_VERT, LensBlurPass } from './lens';
import { UnrealDepthLightingPass } from './unrealDepthLight';
import { VolumetricAndLocalExposurePass } from './volumetricPass';
import { WaterBackdropRenderPass } from './waterPass';
import { bakeFlowObstacleTextureAsync } from './waterSimPass';
import { createSliceYield, nextPaintFrame } from './frameYield';
import { compileAhead, firstUse, passWarmJobs, sceneWarmJobs, warmProgramsAsync, type WarmProgram } from './shaderWarmup';
import { HybridShadowSystem, installHybridPCSSShadowChunk } from './scene/hybridShadows';
import { installLightRangeSkip } from './scene/lightLoop';
import { getControlMode, getSceneVariant, SCENE_PARAMS, SCENE_VARIANTS } from './scene/params';
import { createFirstPersonController, type FirstPersonHandle } from './firstPerson';
import { installDebugCopy } from './debugInfo';
import { updateProceduralFavicon } from './favicon';
import './look/atlas';
import { EFFECT_NAMES, effectNamesFromQuery, glsl, loadLayers, look, setLookCommit, watchLook, watchProgram } from './look/layer';
import { effectUrl, installLookHotSwap, showEffects } from './look/hot';
import { addedPasses, readAddedPasses } from './look/post';
import { reloadState, saveReloadState, type SoundState, type TrainReload } from './dev/reloadState';
import { setSectionCommit } from './dev/hotSection';

// Effect layers resolve before anything is built; with no ?effect this fetches nothing.
const effectNames = effectNamesFromQuery(window.location.search);
await loadLayers(effectNames);
if (import.meta.hot) installLookHotSwap(import.meta.hot);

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
let controlMode = getControlMode();
let isFirstPerson = controlMode === 'first';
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

// The grade shader lives in the look atlas (src/look/glsl/grade/), stage by stage; effects replace stages.
const gradeLook = look('post.grade');
const CinematicGradeShader = new THREE.ShaderMaterial({
  uniforms: {
    ...gradeLook.uniforms,
    ...lensPass.uniforms,
    ...unrealDepthPass.uniforms,
    ...volumetricPass.uniforms,
    tDiffuse: { value: null },
    tDof: { value: lensPass.texture },
    uExposure: { value: look('light.exposure') },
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
  fragmentShader: glsl(gradeLook.fragmentShader),
});
if (import.meta.hot) {
  // Hot swap: new uniform values go on the live uniforms; new text is a new program, kept beside the old one.
  const readGrade = () => {
    const g = look('post.grade');
    return { uniforms: g.uniforms, fragmentShader: glsl(g.fragmentShader) };
  };
  watchProgram(readGrade, ({ uniforms, fragmentShader }) => {
    // A new wrapper each time, never `.value =` on the old one: the build spread the entry's own
    // uniform objects in, so a set would write into the effect.
    for (const [name, u] of Object.entries(uniforms)) CinematicGradeShader.uniforms[name] = { value: u.value };
    if (fragmentShader !== CinematicGradeShader.fragmentShader) {
      CinematicGradeShader.fragmentShader = fragmentShader;
      CinematicGradeShader.needsUpdate = true;
    }
  });
  watchLook(() => look('light.exposure'), (e) => (CinematicGradeShader.uniforms.uExposure.value = e));
}
const gradePass = new ShaderPass(CinematicGradeShader);
// Passes an effect adds (post.added), each at its place around the grade.
let added = addedPasses();
for (const p of added.beforeGrade) composer.addPass(p);
composer.addPass(gradePass);
for (const p of added.afterGrade) composer.addPass(p);
if (import.meta.hot) {
  // Hot swap: the added passes of a stack are built once and kept (with their programs), so going
  // back to a stack is only a pass change; they go back at their places around the grade.
  const stacks = new Map<string, typeof added>([[JSON.stringify(readAddedPasses()), added]]);
  watchProgram(readAddedPasses, (list) => {
    for (const p of [...added.beforeGrade, ...added.afterGrade]) composer.removePass(p);
    const key = JSON.stringify(list);
    added = stacks.get(key) ?? addedPasses(list);
    stacks.set(key, added);
    let at = composer.passes.indexOf(gradePass);
    for (const p of added.beforeGrade) composer.insertPass(p, at++);
    at = composer.passes.indexOf(gradePass) + 1;
    for (const p of added.afterGrade) composer.insertPass(p, at++);
  });
}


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
// Dev: a live look swap (an effect switch, a hot edit). The prepare work and the new programs compile
// while the old look stays on screen and moves (each material keeps its old program beside the new
// one). Then every new program gets its first use in one task: a sync GL call waits for the GPU's
// queued frames once, the rest are quick. No frame is held: a held frame only turns that wait into
// a still picture (measured, docs/plan.md 12b). The whole new look goes on in the same task, and the
// next frame draws it.
if (import.meta.hot) {
  setLookCommit(async (swap) => {
    const before = new Set(renderer.info.programs);
    await swap.prepare();
    const jobs = () => [...sceneWarmJobs(built.scene, built.camera, composer.readBuffer), ...passWarmJobs(composer, composer.readBuffer)];
    if (swap.programs) await compileAhead(renderer, jobs, swap.rehearse, 8);
    firstUse(renderer, renderer.info.programs!.filter((p) => !before.has(p)) as WarmProgram[]);
    swap.apply();
    // A program that compiles in the frames after the switch blocks them: an apply outside watchProgram changed it.
    const known = new Set(renderer.info.programs);
    void nextPaintFrame()
      .then(nextPaintFrame)
      .then(() => {
        const late = renderer.info.programs?.filter((p) => !known.has(p)) ?? [];
        if (late.length > 0) console.warn(`[look] ${late.length} programs compiled after the swap: ${late.map((p) => p.name).join(', ')} (a watchLook apply changed a program: use watchProgram)`);
      });
  });
}
// Dev: after a full reload the scene takes back the saved view, night and train here, before the
// shadows and the first frame, so the lens focus and the shadows start from the restored state.
if (import.meta.hot && !isCapture) {
  const saved = reloadState();
  if (saved) {
    built.camera.position.set(...saved.camera.position);
    built.camera.quaternion.set(...saved.camera.quaternion);
    built.camera.fov = saved.camera.fov;
    built.camera.updateProjectionMatrix();
    built.camera.updateMatrixWorld(true);
    built.setNightBlend(saved.night.blend);
    if (built.isNightTarget() !== saved.night.toNight) built.toggleDayNight();
    gradePass.uniforms.uNight.value = built.getNightBlend();
    const train = built.scene.getObjectByName('steamTrain')?.userData.reload as TrainReload | undefined;
    if (train && saved.train) train.write(saved.train);
  }
}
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

const savedOrbit = {
  pos: built.camera.position.clone(),
  target: new THREE.Vector3(...SCENE_PARAMS.camera.target),
  fov: built.camera.fov,
  near: built.camera.near,
  far: built.camera.far,
};
let savedWalkerPose: { x: number; y: number; z: number; yaw: number; pitch: number } | null = null;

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

// Dev: a section rebuilt from a save (dev/hotSection.ts) goes in like a look swap. Its new programs
// compile and the walker's colliders are built again, in slices, while the old section draws. Then,
// in one task, every new program gets its first use and the switch happens: the new root in the old
// one's place, the section's users, the colliders, and the lists that the shadow and water passes
// made from the scene at load (the static shadow draws again in the next frame).
if (import.meta.hot && !isCapture) {
  setSectionCommit(async (s) => {
    const before = new Set(renderer.info.programs);
    // One job per child of the new root: compile slices stay short, and a light in the root (the
    // village glow) is not counted twice beside the old root's.
    const jobs = sceneWarmJobs(built.scene, built.camera, composer.readBuffer, s.next.children);
    await compileAhead(renderer, () => jobs, (fn) => fn(), 8);
    const putWalker = await firstPerson?.stageSection?.(s.old, s.next);
    firstUse(renderer, renderer.info.programs!.filter((p) => !before.has(p)) as WarmProgram[]);
    s.apply();
    putWalker?.();
    hybridShadows.rescan?.();
    renderPass.rescan?.();
    // A program that compiles in the frames after the switch blocks them: the warm-up missed it.
    const known = new Set(renderer.info.programs);
    await nextPaintFrame();
    await nextPaintFrame();
    const late = renderer.info.programs?.filter((p) => !known.has(p)) ?? [];
    if (late.length > 0) console.warn(`[section] ${late.length} programs compiled after the switch: ${late.map((p) => p.name).join(', ')}`);
  });
}

if (!isCapture) {
  const ensureOrbitControls = () => {
    if (controls) return controls;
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
    controls.autoRotate = autoOrbit;
    controls.autoRotateSpeed = 0.10;
    controls.target.copy(savedOrbit.target);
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
        if (isFirstPerson) return;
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
        if (isFirstPerson) return;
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
        if (isFirstPerson || !controls) return;
        e.preventDefault();
        e.stopPropagation();
        flyT = 1.0; // Cancel any active fly-to gracefully
        stopAutoOrbit();
        lastInteractTime = performance.now();
        const curDist = targetZoomDist ?? built.camera.position.distanceTo(controls.target);
        const delta = Math.max(-180, Math.min(180, e.deltaY));
        const factor = Math.exp(delta * 0.00125);
        targetZoomDist = Math.max(controls.minDistance, Math.min(controls.maxDistance, curDist * factor));
      },
      { capture: true, passive: false }
    );

    controls.addEventListener('start', () => {
      if (isFirstPerson) return;
      flyT = 1.0;
      stopAutoOrbit();
      lastInteractTime = performance.now();
      // Release desktop wheel dolly easing so touch 2-finger pinch-to-zoom never gets fought!
      targetZoomDist = null;
    });

    const flyToPresetLocal = (idx: number) => {
      const p = CAMERA_PRESETS[idx];
      if (!p || !controls || isFirstPerson) return;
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
      if (isFirstPerson || e.pointerType !== 'touch') return;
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
    return controls;
  };

  if (!isFirstPerson) {
    controls = ensureOrbitControls();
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
  const ICON_WALK =
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="9.2" cy="2.9" r="1.3"/><path d="M6.2 6.8l2-1.4 1.8.8 1.6 1.7"/><path d="M8.4 5.8l-1 3.7 2.4 2 .7 2.8"/><path d="M7.4 9.5L5.2 14"/></svg>';
  const ICON_ORBIT =
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="8" cy="5.4" r="2.3"/>' +
    '<path d="M12.5 7.4c1.3.5 2 1.2 2 1.9 0 1.5-2.9 2.7-6.5 2.7S1.5 10.8 1.5 9.3c0-.7.7-1.4 2-1.9"/>' +
    '<path d="M6.8 10.4l2 1.6-2 1.6"/></svg>';

  const audioBtn = document.createElement('button');
  audioBtn.type = 'button';
  audioBtn.className = 'scene-icon-btn';

  const musicBtn = document.createElement('button');
  musicBtn.type = 'button';
  musicBtn.className = 'scene-icon-btn';

  const dayNightBtn = document.createElement('button');
  dayNightBtn.type = 'button';
  dayNightBtn.className = 'scene-icon-btn';

  const controlBtn = document.createElement('button');
  controlBtn.type = 'button';
  controlBtn.className = 'scene-icon-btn';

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

  const refreshControlLabel = () => {
    setIcon(controlBtn, isFirstPerson ? ICON_ORBIT : ICON_WALK);
    controlBtn.classList.toggle('is-first-person', isFirstPerson);
    controlBtn.setAttribute('aria-pressed', String(isFirstPerson));
    controlBtn.setAttribute('aria-label', isFirstPerson ? 'Switch to Orbit View' : 'Switch to First-Person Walk');
    controlBtn.title = isFirstPerson ? 'Orbit view' : 'First-person walk';
  };

  refreshAudioLabel();
  refreshMusicLabel();
  refreshDayNightLabel();
  refreshControlLabel();
  soundBar.appendChild(audioBtn);
  soundBar.appendChild(musicBtn);
  soundBar.appendChild(dayNightBtn);
  soundBar.appendChild(controlBtn);

  // Pickers: native dropdowns (phones get the system picker). Picking reloads the page with the
  // new query parameter; the others, such as ?control=first, are kept. In dev an effect swaps live.
  const makePicker = (label: string, param: string, options: Array<{ value: string; name: string }>, current: string) => {
    const picker = document.createElement('label');
    picker.className = 'scene-select';
    const select = document.createElement('select');
    select.setAttribute('aria-label', label);
    for (const o of options) {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.name;
      select.appendChild(opt);
    }
    select.value = current;
    select.addEventListener('change', () => {
      // In dev an effect swaps in place; a reload only when the swap cannot apply it.
      if (import.meta.hot && param === 'effect') {
        const names = select.value.split(',').filter(Boolean);
        void showEffects(names).then(({ unwatched }) => {
          if (unwatched.length === 0) return;
          console.info(`[look] no live swap for ${unwatched.join(', ')}: reloading`);
          window.location.assign(effectUrl(names));
        });
        return;
      }
      const params = new URLSearchParams(window.location.search);
      // The first option is the default, which needs no parameter.
      if (select.value === options[0].value) params.delete(param);
      else params.set(param, select.value);
      const query = params.toString();
      window.location.assign(`${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
    });
    // Dev: a live swap from elsewhere (a variant Claude pushed) shows its stack here.
    if (import.meta.hot && param === 'effect') {
      window.addEventListener('look:effects', (e) => {
        const value = (e as CustomEvent<string[]>).detail.join(',');
        if (![...select.options].some((o) => o.value === value)) {
          const opt = document.createElement('option');
          opt.value = value;
          opt.textContent = value.split(',').join(' + ');
          select.appendChild(opt);
        }
        select.value = value;
      });
    }
    picker.appendChild(select);
    picker.insertAdjacentHTML(
      'beforeend',
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 6.5L8 10l3.5-3.5"/></svg>'
    );
    soundBar.appendChild(picker);
  };
  const SCENES = SCENE_VARIANTS.map((value) => ({ value, name: value[0].toUpperCase() + value.slice(1) }));
  makePicker('Scene', 'scene', SCENES, sceneVariant);
  // Effects are the files in src/look/effects/; a stack typed in the URL (?effect=a,b) shows as its own entry.
  if (EFFECT_NAMES.length > 0) {
    const current = effectNames.join(',');
    const effects = [{ value: '', name: 'Default look' }, ...EFFECT_NAMES.map((n) => ({ value: n, name: n }))];
    if (current && !EFFECT_NAMES.includes(current)) effects.push({ value: current, name: effectNames.join(' + ') });
    makePicker('Effect', 'effect', effects, current);
  }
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
  const setControlModeLive = (next: 'orbit' | 'first') => {
    if (next === controlMode) return;
    controlMode = next;
    isFirstPerson = next === 'first';
    if (isFirstPerson) {
      if (controls) {
        savedOrbit.pos.copy(built.camera.position);
        savedOrbit.target.copy(controls.target);
        savedOrbit.fov = built.camera.fov;
        savedOrbit.near = built.camera.near;
        savedOrbit.far = built.camera.far;
        controls.enabled = false;
        controls.autoRotate = false;
      }
      autoOrbit = false;
      flyT = 1.0;
      targetZoomDist = null;
      firstPerson = createFirstPersonController(built.scene, built.camera, renderer.domElement, sceneVariant, {
        isCapture,
      });
      if (savedWalkerPose) {
        firstPerson.setPose(savedWalkerPose.x, savedWalkerPose.y, savedWalkerPose.z, savedWalkerPose.yaw, savedWalkerPose.pitch);
      }
      lensPass.uniforms.uDofStrength.value = 0.0;
      lensPass.setOrbitAnchor(null);
      gradePass.uniforms.uDofScale.value = 0.0;
      gradePass.uniforms.uVignette.value = 0.11;
      if (isProbe) window.__FP__ = firstPerson;
    } else {
      if (document.pointerLockElement) document.exitPointerLock();
      if (firstPerson) {
        const st = firstPerson.getState();
        savedWalkerPose = { x: st.x, y: st.y, z: st.z, yaw: st.yaw, pitch: st.pitch };
        firstPerson.dispose();
        firstPerson = null;
        if (isProbe) delete window.__FP__;
      }
      gradePass.uniforms.uWaterOptics.value.set(0, 0, 0, 0);
      built.camera.fov = savedOrbit.fov;
      built.camera.near = savedOrbit.near;
      built.camera.far = savedOrbit.far;
      built.camera.updateProjectionMatrix();
      built.camera.position.copy(savedOrbit.pos);
      const oc = ensureOrbitControls();
      oc.target.copy(savedOrbit.target);
      oc.enabled = true;
      oc.enableDamping = false;
      oc.update();
      oc.enableDamping = true;
      lensPass.uniforms.uDofStrength.value = 1.0;
      lensPass.setOrbitAnchor(oc.target);
      gradePass.uniforms.uDofScale.value = 1.0;
      gradePass.uniforms.uVignette.value = 0.17;
    }
    const params = new URLSearchParams(window.location.search);
    if (isFirstPerson) params.set('control', 'first');
    else params.delete('control');
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
    refreshControlLabel();
  };

  controlBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setControlModeLive(isFirstPerson ? 'orbit' : 'first');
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

  // Enter messages the Claude session in iTerm2 (screenshot + debug). Dev only: a build drops it.
  if (import.meta.env.DEV) {
    void import('./dev/claudeBridge').then((m) =>
      m.installClaudeBridge({
        scene: sceneVariant,
        control: controlMode,
        camera: built.camera,
        root: built.scene,
        getNight: () => built.getNightBlend(),
        renderer,
        render: () => {
          renderer.info.reset();
          composer.render();
        },
        // Same flight as the number-key presets; Claude's pushed variants use it to show what they made.
        flyTo: (pos, tgt) => {
          if (!controls) {
            if (!firstPerson) return false;
            const dx = tgt.x - pos.x;
            const dy = tgt.y - pos.y;
            const dz = tgt.z - pos.z;
            const yaw = Math.atan2(-dx, -dz);
            const pitch = Math.atan2(dy, Math.hypot(dx, dz));
            firstPerson.setPose(pos.x, pos.y - 0.50, pos.z, yaw, pitch);
            built.camera.position.copy(pos);
            built.camera.lookAt(tgt);
            built.camera.updateMatrixWorld(true);
            return true;
          }
          autoOrbit = false;
          controls.autoRotate = false;
          flyStartPos.copy(built.camera.position);
          flyStartTgt.copy(controls.target);
          flyEndPos.copy(pos);
          flyEndTgt.copy(tgt);
          flyT = 0.0;
          targetZoomDist = null;
          lastInteractTime = performance.now();
          return true;
        },
        setPaused: (p) => {
          devPaused = p;
        },
        isPaused: () => devPaused,
      })
    );
  }

  if (import.meta.hot) {
    // Dev: a full reload comes back where the user was (src/dev/reloadState.ts). The scene took
    // its part before the first frame; the controls and the sound take theirs here.
    const train = built.scene.getObjectByName('steamTrain')?.userData.reload as TrainReload | undefined;
    const soundOf = (s: SpatialAudioSystem | CozyMusicSystem | null, userMuted: boolean): SoundState =>
      userMuted ? 'muted' : s?.isStarted() && !s.isMuted() ? 'on' : 'idle';
    import.meta.hot.on('vite:beforeFullReload', () => {
      const cam = built.camera;
      const w = firstPerson?.getState();
      saveReloadState({
        camera: {
          position: [cam.position.x, cam.position.y, cam.position.z],
          quaternion: [cam.quaternion.x, cam.quaternion.y, cam.quaternion.z, cam.quaternion.w],
          fov: cam.fov,
        },
        orbit: controls ? { target: [controls.target.x, controls.target.y, controls.target.z], autoOrbit } : undefined,
        walker: w && { x: w.x, y: w.y, z: w.z, yaw: w.yaw, pitch: w.pitch },
        night: { blend: built.getNightBlend(), toNight: built.isNightTarget() },
        train: train?.read(),
        sound: { audio: soundOf(spatialAudio, userExplicitMute), music: soundOf(cozyMusic, userExplicitMusicMute) },
      });
    });

    const saved = reloadState();
    if (saved) {
      if (controls && saved.orbit) {
        autoOrbit = saved.orbit.autoOrbit;
        controls.autoRotate = autoOrbit;
        // The controls' first update queued a damped step of auto orbit, which would drift the
        // restored view for a second; one undamped update spends it.
        controls.enableDamping = false;
        controls.update();
        controls.enableDamping = true;
        // That update and the first one moved the camera (and clamped it against the default target).
        built.camera.position.set(...saved.camera.position);
        controls.target.set(...saved.orbit.target);
        controls.update();
      }
      if (firstPerson && saved.walker) {
        const p = saved.walker;
        firstPerson.setPose(p.x, p.y, p.z, p.yaw, p.pitch);
      }
      userExplicitMute = saved.sound.audio === 'muted';
      userExplicitMusicMute = saved.sound.music === 'muted';
      if (saved.sound.audio === 'on' || saved.sound.music === 'on') {
        // A reload drops the page's user activation: the sound comes back now where the browser
        // lets a page start it by itself, elsewhere at the first input, as on any load. A resume
        // the browser refuses stays pending, hence the time limit.
        void sa.prepare().then(async () => {
          const ctx = sa.getContext();
          if (!ctx) return;
          await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 500))]);
          if (ctx.state === 'running') ensureAudioStarted();
        });
      }
    }
  }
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
let devPaused = false;
let simTimeOffset = 0;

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

  if (devPaused) {
    simTimeOffset += dt;
  } else {
    const simTime = now * 0.001 - simTimeOffset;
    built.update(simTime, dt);
    unrealDepthPass.setSunDirection(built.getKeyLightDir(liveSunDir));
    volumetricPass.setTime(simTime);
    gradePass.uniforms.uTime.value = simTime;
  }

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
    controls.autoRotate = autoOrbit && !devPaused;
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
    if (!devPaused) hybridShadows.update(renderer, built.isTransitioning());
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
