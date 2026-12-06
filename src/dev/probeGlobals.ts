// Probe & capture window globals (`?probe=1` / `?capture=1`) for automated screenshots and perf harness.
import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import type { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import type { LensBlurPass } from '../lens';
import type { HybridShadowSystem } from '../scene/hybridShadows';
import type { FirstPersonHandle } from '../firstPerson';
import type { BuiltScene } from '../scene/buildScene';

export interface ProbeGlobalsHost {
  built: BuiltScene;
  renderer: THREE.WebGLRenderer;
  composer: EffectComposer;
  lensPass: LensBlurPass;
  gradePass: ShaderPass;
  hybridShadows: HybridShadowSystem;
  getControls: () => OrbitControls | null;
  getFirstPerson: () => FirstPersonHandle | null;
  stepFrame: (now: number) => void;
}

export function installProbeGlobals(host: ProbeGlobalsHost): void {
  const { built, renderer, composer, lensPass, gradePass, hybridShadows } = host;
  window.__SCENE__ = built.scene;
  window.__CAMERA__ = built.camera;
  window.__RENDERER__ = renderer;
  window.__LENS__ = lensPass.uniforms;
  window.__LENS_BAND__ = () => lensPass.readBand(renderer);
  const fp = host.getFirstPerson();
  if (fp) window.__FP__ = fp;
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
    const controls = host.getControls();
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
  window.__STEP_FRAME__ = (now: number) => host.stepFrame(now);
  window.__COMPOSER__ = composer;
  window.__THREE__ = THREE;
  window.__HYBRID_SHADOWS__ = hybridShadows;
}
