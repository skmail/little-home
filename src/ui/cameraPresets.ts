// Per-scene orbit camera fly-to presets (keys 1-5).
import * as THREE from 'three';
import { SCENE_PARAMS, type SceneVariant } from '../scene/params';

export interface CameraPreset {
  pos: THREE.Vector3;
  target: THREE.Vector3;
}

export function getCameraPresets(sceneVariant: SceneVariant): CameraPreset[] {
  if (sceneVariant === 'modern') {
    return [
      { pos: new THREE.Vector3(...SCENE_PARAMS.camera.position), target: new THREE.Vector3(...SCENE_PARAMS.camera.target) },
      { pos: new THREE.Vector3(2.2, 6.4, 10.6),                  target: new THREE.Vector3(-2.7, 2.2, -0.1) },
      { pos: new THREE.Vector3(4.8, 20.6, 33.5),                 target: new THREE.Vector3(0.3, 1.0, 1.2) },
      { pos: new THREE.Vector3(2.8, 6.2, 12.2),                  target: new THREE.Vector3(6.4, 3.6, 0.2) },
      { pos: new THREE.Vector3(1.8, 2.8, 6.2),                   target: new THREE.Vector3(1.6, 1.1, 1.5) },
    ];
  }
  if (sceneVariant === 'train') {
    return [
      { pos: new THREE.Vector3(...SCENE_PARAMS.camera.position), target: new THREE.Vector3(...SCENE_PARAMS.camera.target) },
      { pos: new THREE.Vector3(-2.8, 6.4, 9.8),                  target: new THREE.Vector3(1.1, 3.4, 1.1) },
      { pos: new THREE.Vector3(0.4, 18.5, 31.0),                 target: new THREE.Vector3(0.0, 1.0, 0.0) },
      { pos: new THREE.Vector3(10.8, 5.2, 8.8),                  target: new THREE.Vector3(6.4, 2.4, -0.7) },
      { pos: new THREE.Vector3(1.5, 3.4, 11.4),                  target: new THREE.Vector3(0.8, 1.6, 3.6) },
    ];
  }
  return [
    { pos: new THREE.Vector3(...SCENE_PARAMS.camera.position), target: new THREE.Vector3(...SCENE_PARAMS.camera.target) },
    { pos: new THREE.Vector3(-0.2, 4.4, 2.8),                  target: new THREE.Vector3(-2.4, 1.8, -1.8) },
    { pos: new THREE.Vector3(4.8, 20.6, 33.5),                 target: new THREE.Vector3(0.3, 1.0, 1.2) },
    { pos: new THREE.Vector3(2.8, 5.2, 2.2),                   target: new THREE.Vector3(6.2, 2.3, -2.0) },
    { pos: new THREE.Vector3(1.8, 2.8, 6.2),                   target: new THREE.Vector3(1.6, 1.1, 1.5) },
  ];
}
