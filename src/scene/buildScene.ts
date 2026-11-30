import * as THREE from 'three';
import { SCENE_PARAMS } from './params';
import { createProceduralTextures } from './textures';
import { buildPlateAndTable } from './plateAndTable';
import { buildTerrain, getTerrainHeight } from './terrain';
import { buildRiver } from './river';
import { buildArchitecture } from './architecture';
import { buildVegetation } from './vegetation';
import { createWaterMaterial } from './water';
import { createParticleField } from './particles';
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
        vec3 skyZenith = vec3(0.34, 0.58, 0.88);
        vec3 skyHorizon = vec3(1.10, 0.94, 0.76);
        vec3 groundCol = vec3(0.14, 0.17, 0.10);
        vec3 col = y >= 0.0
          ? mix(skyHorizon, skyZenith, pow(y, 0.58))
          : mix(skyHorizon * 0.55, groundCol, pow(-y, 0.50));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  envScene.add(new THREE.Mesh(domeGeo, domeMat));

  // Crisp golden-hour HDR sun key panel (drives rich specular highlights on water, wet granite & iron!)
  const keyPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(14, 14),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(8.2, 7.0, 5.2), side: THREE.DoubleSide })
  );
  keyPanel.position.set(...SCENE_PARAMS.lights.keyPosition);
  keyPanel.lookAt(0, 0, 0);
  envScene.add(keyPanel);

  // Cool clear azure sky bounce softbox from front-left (reflects cool sky depth into shadowed cavities & water!)
  const fillPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(24, 16),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(1.35, 1.85, 2.55), side: THREE.DoubleSide })
  );
  fillPanel.position.set(-14, 14, 12);
  fillPanel.lookAt(0, 0, 0);
  envScene.add(fillPanel);

  // Crisp overhead sky skylight card for liquid-glass water Fresnel reflections
  const rimPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(20, 14),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 2.45, 2.75), side: THREE.DoubleSide })
  );
  rimPanel.position.set(2, 18, -12);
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
  scene.environmentIntensity = SCENE_PARAMS.lights.envIntensity;

  const camera = new THREE.PerspectiveCamera(SCENE_PARAMS.camera.fov, aspect, 0.5, 140);
  camera.position.set(...SCENE_PARAMS.camera.position);
  camera.lookAt(...SCENE_PARAMS.camera.target);

  // Unreal Engine–style multi-temperature directional + practical lighting rig:
  // 1) Crisp golden sun key from back-right with tight 2048x2048 shadow frustum (+/-9.8 -> 17% sharper texels!)
  // 2) Cool azure sky-shadow fill from front-left (rich cool-indigo crevices instead of muddy grey)
  // 3) Warm sunlit meadow/plate ground bounce from low front-right (Lumen GI bounce under eaves & arches!)
  // 4) Two zero-shadow localized warm practical point lights (village hearth lantern & castle keep brazier)
  const L = SCENE_PARAMS.lights;
  const hemi = new THREE.HemisphereLight(L.hemiSky, L.hemiGround, L.hemiIntensity);
  scene.add(hemi);

  const key = new THREE.DirectionalLight(L.keyColor, L.keyIntensity);
  key.position.set(...L.keyPosition);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.near = 4;
  key.shadow.camera.far = 44;
  key.shadow.camera.left = -9.8;
  key.shadow.camera.right = 9.8;
  key.shadow.camera.top = 9.8;
  key.shadow.camera.bottom = -9.8;
  key.shadow.bias = -0.00024;
  key.shadow.normalBias = 0.014;
  key.shadow.radius = 1.85;
  scene.add(key);

  const coolSkyFill = new THREE.DirectionalLight(L.fillColor, L.fillIntensity);
  coolSkyFill.position.set(...L.fillPosition);
  scene.add(coolSkyFill);

  const warmBounce = new THREE.DirectionalLight(L.bounceColor, L.bounceIntensity);
  warmBounce.position.set(...L.bouncePosition);
  scene.add(warmBounce);

  // Practical warm lantern/hearth spill tucked at cottage porch & doorway (tight radius so sunlit mill wall stays crisp!)
  const villageLantern = new THREE.PointLight(0xffa042, 0.95, 2.8, 2.0);
  villageLantern.position.set(-2.95, 1.48, 0.55);
  scene.add(villageLantern);

  // Practical warm torch/brazier glow tightly focused inside keep window chamber (lights window sills without bleeding outside!)
  const castleBrazier = new THREE.PointLight(0xff8c30, 1.25, 1.95, 2.0);
  castleBrazier.position.set(6.32, 3.05, -1.02);
  scene.add(castleBrazier);

  // Procedural textures
  const textures = track(createProceduralTextures());

  // Assemble all procedural diorama subsystems
  buildPlateAndTable(scene, textures, track);
  buildTerrain(scene, textures, track);
  // One water material for the river, the side pool and the mill race.
  const water = createWaterMaterial(SCENE_PARAMS.island.radius - 0.02);
  track(water.material);
  // One particle layer for the whole scene; the river and the mill add their splash and mist emitters to it.
  const particles = createParticleField();
  const river = buildRiver(scene, textures, track, water, particles);
  const arch = buildArchitecture(scene, textures, track, water, particles);
  particles.addMotes(180, SCENE_PARAMS.island.radius - 0.8, getTerrainHeight);
  particles.addLeaves(16, -7.0, -0.5, -7.0, -1.5, getTerrainHeight); // the forest, back left
  particles.build(scene, track);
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
        // Subtle living candle/hearth warmth flicker on practical cottage & castle lights
        villageLantern.intensity = 0.95 + Math.sin(time * 5.7) * 0.06 + Math.sin(time * 11.3) * 0.03;
        castleBrazier.intensity = 1.25 + Math.sin(time * 7.1 + 1.4) * 0.09 + Math.cos(time * 13.7) * 0.04;
        water.setTime(time);
        particles.setTime(time);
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
