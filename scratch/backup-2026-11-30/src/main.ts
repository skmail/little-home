import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { buildScene } from './scene/buildScene';
import { SCENE_PARAMS } from './scene/params';

declare global {
  interface Window {
    __SCENE_READY__?: boolean;
    __SCENE__?: THREE.Scene;
    __CAMERA__?: THREE.Camera;
    __RENDERER__?: THREE.WebGLRenderer;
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
renderer.toneMappingExposure = 1.02;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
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
});
const composer = new EffectComposer(renderer, msaaTarget);
composer.setPixelRatio(dpr);
composer.setSize(window.innerWidth, window.innerHeight);

const renderPass = new RenderPass(built.scene, built.camera);
composer.addPass(renderPass);

// Subtle warm hearth & water glint bloom (high threshold so foliage & stone stay tack-sharp!)
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(Math.floor(window.innerWidth * 0.5), Math.floor(window.innerHeight * 0.5)),
  0.19, // subtle cinematic bloom strength
  0.42, // smooth optical radius
  1.04  // only bright hearth windows & sunlit water sparkles bloom!
);
composer.addPass(bloomPass);

// Single merged AAA cinematic grading + miniature tilt-shift depth-of-field + macro lens vignette pass (0 extra passes!)
const CinematicGradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uVignette: { value: isCapture ? 0.05 : 0.14 },
    uTexelSize: { value: new THREE.Vector2(1 / Math.max(1, window.innerWidth), 1 / Math.max(1, window.innerHeight)) },
    uDofStrength: { value: isCapture ? 0.45 : 1.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uVignette;
    uniform vec2 uTexelSize;
    uniform float uDofStrength;
    varying vec2 vUv;
    void main() {
      // Subtle macro miniature tilt-shift depth of field (tack-sharp center focal plane, soft bokeh at extreme top/bottom!)
      float distFromFocus = abs(vUv.y - 0.50);
      float coc = smoothstep(0.24, 0.52, distFromFocus) * 2.2 * uDofStrength;
      vec4 tex = texture2D(tDiffuse, vUv);
      vec3 col = tex.rgb;
      if (coc > 0.05) {
        vec2 off = uTexelSize * coc;
        vec3 blur = col * 0.24;
        blur += texture2D(tDiffuse, vUv + vec2( off.x,  0.0  )).rgb * 0.11;
        blur += texture2D(tDiffuse, vUv + vec2(-off.x,  0.0  )).rgb * 0.11;
        blur += texture2D(tDiffuse, vUv + vec2( 0.0,    off.y)).rgb * 0.11;
        blur += texture2D(tDiffuse, vUv + vec2( 0.0,   -off.y)).rgb * 0.11;
        blur += texture2D(tDiffuse, vUv + vec2( off.x,  off.y) * 0.72).rgb * 0.08;
        blur += texture2D(tDiffuse, vUv + vec2(-off.x,  off.y) * 0.72).rgb * 0.08;
        blur += texture2D(tDiffuse, vUv + vec2( off.x, -off.y) * 0.72).rgb * 0.08;
        blur += texture2D(tDiffuse, vUv + vec2(-off.x, -off.y) * 0.72).rgb * 0.08;
        col = mix(col, blur, clamp(coc * 0.42, 0.0, 0.85));
      }

      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));

      // Warm golden-hour highlights / cool azure-tinted shadows cinematic split tone
      vec3 shadowTint = vec3(0.94, 0.98, 1.06);
      vec3 highTint = vec3(1.05, 1.01, 0.94);
      vec3 grade = mix(shadowTint, highTint, smoothstep(0.06, 0.74, luma));
      col *= grade;

      // Subtle micro-contrast filmic S-curve
      col = mix(col, col * col * (3.0 - 2.0 * clamp(col, 0.0, 1.0)), 0.06);

      // Delicate optical lens vignette framing the glazed ceramic plate
      vec2 d = vUv - 0.5;
      float vig = 1.0 - dot(d, d) * uVignette * 2.2;
      col *= clamp(vig, 0.78, 1.0);

      gl_FragColor = vec4(max(col, 0.0), tex.a);
    }
  `,
};
const gradePass = new ShaderPass(CinematicGradeShader);
composer.addPass(gradePass);
composer.addPass(new OutputPass());

renderer.compile(built.scene, built.camera);
// Initial shadow pass + warm-up render
renderer.shadowMap.autoUpdate = true;
composer.render();
const genTimeMs = performance.now() - t0;

// In deterministic capture mode keep shadow map frozen; in live mode update real-time shadows for wandering life!
if (isCapture) {
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  composer.render();
}

// =========================================================================
// CINEMATIC EASED ORBIT CONTROLS + SMOOTH DOLLY + CAMERA PRESETS
// =========================================================================
let controls: OrbitControls | null = null;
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

  window.addEventListener('keydown', (e: KeyboardEvent) => {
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
  hud.textContent = 'Drag: Orbit · Scroll: Dolly · 1–5: Cinema Views · Space: Auto-Orbit · R: Reset';
  document.body.appendChild(hud);
}

if (isCapture) {
  window.__SCENE__ = built.scene;
  window.__CAMERA__ = built.camera;
  window.__RENDERER__ = renderer;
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
function animate(now: number) {
  requestAnimationFrame(animate);
  const dt = Math.min(0.05, (now - prev) / 1000);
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
  renderer.setSize(w, h);
  composer.setSize(w, h);
  bloomPass.setSize(Math.floor(w * 0.5), Math.floor(h * 0.5));
  gradePass.uniforms.uTexelSize.value.set(1 / Math.max(1, w), 1 / Math.max(1, h));
});
