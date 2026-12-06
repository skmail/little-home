import './style.css';
import { loadLog } from './loadLog';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { buildSceneAsync } from './scene/buildScene';
import { createSpatialAudio, type SpatialAudioSystem } from './scene/audio';
import { createCozyMusic, type CozyMusicSystem } from './scene/music';
import { prewarmAudioBuffersAsync } from './scene/audioPrebake';
import { LensBlurPass } from './lens';
import { UnrealDepthLightingPass } from './unrealDepthLight';
import { VolumetricAndLocalExposurePass } from './volumetricPass';
import { WaterBackdropRenderPass } from './waterPass';
import { bakeFlowObstacleTextureAsync } from './waterSimPass';
import { createSliceYield, nextPaintFrame } from './frameYield';
import { compileAhead, firstUse, passWarmJobs, sceneWarmJobs, warmProgramsAsync, type WarmProgram } from './shaderWarmup';
import { HybridShadowSystem, installHybridPCSSShadowChunk } from './scene/hybridShadows';
import { installLightRangeSkip } from './scene/lightLoop';
import { getControlMode, getSceneVariant, SCENE_PARAMS } from './scene/params';
import { createFirstPersonController, type FirstPersonHandle } from './firstPerson';
import { installDebugCopy } from './debugInfo';
import { updateProceduralFavicon } from './favicon';
import './look/atlas';
import { effectNamesFromQuery, loadLayers, setLookCommit } from './look/layer';
import { installLookHotSwap } from './look/hot';
import { installGradePass } from './post/gradePass';
import { getCameraPresets } from './ui/cameraPresets';
import { createConfiguredOrbitControls } from './ui/orbitSetup';
import {
  ICON_AUDIO_OFF,
  ICON_AUDIO_ON,
  ICON_MOON,
  ICON_MUSIC_OFF,
  ICON_MUSIC_ON,
  ICON_ORBIT,
  ICON_SUN,
  ICON_WALK,
} from './ui/hudIcons';
import { attachSceneAndEffectPickers } from './ui/hudPickers';
import { reloadState, wireDevReloadState, type SoundState, type TrainReload } from './dev/reloadState';
import { installProbeGlobals } from './dev/probeGlobals';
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

const gradePass = installGradePass({
  composer,
  lensPass,
  unrealDepthPass,
  volumetricPass,
  heroFocusPool: HERO_FOCUS_POOL,
  sharedNightUniform,
  sharedModernLookUniform,
  isCapture,
  isFirstPerson,
  rtW,
  rtH,
});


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
    if (saved.wheelRotX !== undefined) {
      const wheel = built.scene.getObjectByName('millWaterwheel');
      if (wheel) wheel.rotation.x = saved.wheelRotX;
    }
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
let devPaused = false;
let simTimeOffset = 0;
let spatialAudio: SpatialAudioSystem | null = null;
let cozyMusic: CozyMusicSystem | null = null;
const CAMERA_PRESETS = getCameraPresets(sceneVariant);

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
    controls = createConfiguredOrbitControls({
      camera: built.camera,
      domElement: renderer.domElement,
      lensPass,
      isTouchDevice,
      cameraPresets: CAMERA_PRESETS,
      savedTarget: savedOrbit.target,
      isFirstPerson: () => isFirstPerson,
      getAutoOrbit: () => autoOrbit,
      setAutoOrbit: (v) => { autoOrbit = v; },
      getTargetZoomDist: () => targetZoomDist,
      setTargetZoomDist: (v) => { targetZoomDist = v; },
      cancelFly: () => { flyT = 1.0; },
      startFlyTo: (pos, target) => {
        if (!controls) return;
        flyStartPos.copy(built.camera.position);
        flyStartTgt.copy(controls.target);
        flyEndPos.copy(pos);
        flyEndTgt.copy(target);
        flyT = 0.0;
        targetZoomDist = null;
        lastInteractTime = performance.now();
      },
      touchInteract: () => { lastInteractTime = performance.now(); },
    });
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

  attachSceneAndEffectPickers(soundBar, sceneVariant, effectNames);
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
    const soundOf = (s: SpatialAudioSystem | CozyMusicSystem | null, userMuted: boolean): SoundState =>
      userMuted ? 'muted' : s?.isStarted() && !s.isMuted() ? 'on' : 'idle';
    wireDevReloadState(import.meta.hot, {
      camera: built.camera,
      scene: built.scene,
      getNightBlend: () => built.getNightBlend(),
      isNightTarget: () => built.isNightTarget(),
      getControlMode: () => controlMode,
      setControlModeLive,
      getControls: () => controls,
      getAutoOrbit: () => autoOrbit,
      setAutoOrbit: (v) => { autoOrbit = v; },
      getFirstPerson: () => firstPerson,
      getSimTime: () => performance.now() * 0.001 - simTimeOffset,
      setSimTime: (t) => { simTimeOffset = performance.now() * 0.001 - t; },
      isPaused: () => devPaused,
      setPaused: (p) => { devPaused = p; },
      getAudioState: () => soundOf(spatialAudio, userExplicitMute),
      getMusicState: () => soundOf(cozyMusic, userExplicitMusicMute),
      setUserExplicitMute: (m) => { userExplicitMute = m; },
      setUserExplicitMusicMute: (m) => { userExplicitMusicMute = m; },
      resumeSound: () => {
        void sa.prepare().then(async () => {
          const ctx = sa.getContext();
          if (!ctx) return;
          await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 500))]);
          if (ctx.state === 'running') ensureAudioStarted();
        });
      },
    });
  }
}

if (isCapture || isProbe) {
  installProbeGlobals({
    built,
    renderer,
    composer,
    lensPass,
    gradePass,
    hybridShadows,
    getControls: () => controls,
    getFirstPerson: () => firstPerson,
    stepFrame: frame,
  });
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
