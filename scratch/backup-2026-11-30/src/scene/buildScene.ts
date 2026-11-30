import * as THREE from 'three';
import { SCENE_PARAMS } from './params';
import { createProceduralTextures } from './textures';
import { buildPlateAndTable } from './plateAndTable';
import { buildTerrain } from './terrain';
import { buildRiver } from './river';
import { buildArchitecture } from './architecture';
import { buildVegetation } from './vegetation';
import { buildLifeAndAtmosphere } from './life';
import { WIND_UNIFORMS } from './wind';

export interface BuiltScene {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  update: (time: number, dt: number) => void;
  dispose: () => void;
}

/**
 * Generates a procedural golden-hour studio + sunlit sky PMREM HDRI environment map
 * so ceramic glaze, wet granite, water speculars, ironwork & waxy petals catch realistic IBL reflections.
 */
function buildProceduralStudioEnvironment(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x9fb2be);

  // Overhead sky zenith + earthy ground bounce dome
  const domeGeo = new THREE.SphereGeometry(40, 24, 16);
  const domeMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        float y = vDir.y;
        vec3 skyZenith = vec3(0.55, 0.72, 0.88);
        vec3 skyHorizon = vec3(0.95, 0.90, 0.80);
        vec3 groundCol = vec3(0.28, 0.30, 0.20);
        vec3 col = y >= 0.0
          ? mix(skyHorizon, skyZenith, pow(y, 0.65))
          : mix(skyHorizon * 0.65, groundCol, pow(-y, 0.55));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  envScene.add(new THREE.Mesh(domeGeo, domeMat));

  // Warm golden-hour sunlit key softbox aligned with main sun key light
  const keyPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(18, 18),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(4.2, 3.85, 3.1), side: THREE.DoubleSide })
  );
  keyPanel.position.set(16.5, 18.5, 6.5);
  keyPanel.lookAt(0, 0, 0);
  envScene.add(keyPanel);

  // Cool soft azure sky fill softbox from front-left
  const fillPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(20, 14),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(1.25, 1.48, 1.85), side: THREE.DoubleSide })
  );
  fillPanel.position.set(-16, 12, 10);
  fillPanel.lookAt(0, 0, 0);
  envScene.add(fillPanel);

  // Subtle warm studio rim card behind diorama
  const rimPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(16, 10),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(1.65, 1.55, 1.35), side: THREE.DoubleSide })
  );
  rimPanel.position.set(-6, 10, -18);
  rimPanel.lookAt(0, 0, 0);
  envScene.add(rimPanel);

  const envRT = pmrem.fromScene(envScene, 0.035);

  // Clean up temporary generator resources
  domeGeo.dispose();
  domeMat.dispose();
  keyPanel.geometry.dispose();
  (keyPanel.material as THREE.Material).dispose();
  fillPanel.geometry.dispose();
  (fillPanel.material as THREE.Material).dispose();
  rimPanel.geometry.dispose();
  (rimPanel.material as THREE.Material).dispose();
  pmrem.dispose();

  return envRT;
}

export function buildScene(aspect: number, renderer: THREE.WebGLRenderer): BuiltScene {
  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(obj: T): T => {
    disposables.push(obj);
    return obj;
  };

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(SCENE_PARAMS.table.color);

  // Procedural Golden-Hour Studio PMREM HDRI Environment (realistic IBL bounce on water, rock, glaze & iron!)
  const envRT = track(buildProceduralStudioEnvironment(renderer));
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.34;

  const camera = new THREE.PerspectiveCamera(SCENE_PARAMS.camera.fov, aspect, 0.5, 140);
  camera.position.set(...SCENE_PARAMS.camera.position);
  camera.lookAt(...SCENE_PARAMS.camera.target);

  // Studio + Golden-Hour Warm Afternoon Sun Lighting (warm sunlit highlights + cool blue sky bounce shadows!)
  const hemi = new THREE.HemisphereLight(
    0x9ec0e0,
    0x3a3e28,
    SCENE_PARAMS.lights.hemiIntensity * 0.85
  );
  scene.add(hemi);

  const key = new THREE.DirectionalLight(0xffe4b8, SCENE_PARAMS.lights.keyIntensity * 1.06);
  key.position.set(...SCENE_PARAMS.lights.keyPosition);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.near = 4;
  key.shadow.camera.far = 42;
  key.shadow.camera.left = -10.8;
  key.shadow.camera.right = 10.8;
  key.shadow.camera.top = 10.8;
  key.shadow.camera.bottom = -10.8;
  key.shadow.bias = -0.00035;
  key.shadow.normalBias = 0.024;
  key.shadow.radius = 5.2; // buttery-soft diffused sunlight shadows on the glazed ceramic plate!
  scene.add(key);

  const fill = new THREE.DirectionalLight(0xaac8ea, SCENE_PARAMS.lights.fillIntensity * 0.98);
  fill.position.set(...SCENE_PARAMS.lights.fillPosition);
  scene.add(fill);

  const rim = new THREE.DirectionalLight(0xffe8c2, SCENE_PARAMS.lights.rimIntensity * 1.18);
  rim.position.set(...SCENE_PARAMS.lights.rimPosition);
  scene.add(rim);

  // Procedural textures
  const textures = track(createProceduralTextures());

  // Assemble all procedural diorama subsystems
  buildPlateAndTable(scene, textures, track);
  buildTerrain(scene, textures, track);
  const river = buildRiver(scene, textures, track);
  const arch = buildArchitecture(scene, textures, track);
  buildVegetation(scene, textures, track);
  const life = buildLifeAndAtmosphere(
    scene,
    textures,
    arch.chimney1Top,
    arch.chimney2Top,
    arch.getBridgeDeckY,
    track
  );

  const isCapture = new URLSearchParams(window.location.search).has('capture');

  return {
    scene,
    camera,
    update: (time: number, dt: number) => {
      if (!isCapture) {
        WIND_UNIFORMS.uWindTime.value = time;
        // Organic gentle breathing wind gust envelope (0.72 .. 1.32)
        WIND_UNIFORMS.uWindStrength.value = 0.95 + 0.25 * Math.sin(time * 0.42) + 0.12 * Math.sin(time * 1.13);
        river.update(time);
        arch.update(time, dt);
        life.update(time, dt);
      }
    },
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}
