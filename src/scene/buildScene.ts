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
  toggleDayNight: () => boolean;
  isNightTarget: () => boolean;
  getNightBlend: () => number;
  getKeyLightDir: (out: THREE.Vector3) => THREE.Vector3;
  isTransitioning: () => boolean;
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
  // 1536x1536 over tight +/-9.8m frustum = 1.27 cm/texel (44% fewer shadow texels; Screen-Space Contact Shadows handle micro-detail!)
  key.shadow.mapSize.set(1536, 1536);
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

  // Practical warm lantern/hearth spill tucked by the cottage window eaves (subtle in Day, blooms cozy at dusk/night!)
  const villageLantern = new THREE.PointLight(0xffa042, 0.08, 2.6, 2.0);
  villageLantern.position.set(-3.22, 1.84, 0.42);
  scene.add(villageLantern);

  // Practical warm torch/brazier glow tightly focused inside keep window chamber (lights window sills without bleeding outside!)
  const castleBrazier = new THREE.PointLight(0xff8c30, 1.25, 1.95, 2.0);
  castleBrazier.position.set(6.32, 3.05, -1.02);
  scene.add(castleBrazier);

  // Additional cozy practical night lanterns (0.0 in Day -> eased warm golden glow blooming at dusk/night!)
  const frontLantern = new THREE.PointLight(0xff9c40, 0.0, 4.4, 2.0);
  frontLantern.position.set(-3.82, 1.88, 2.76);
  scene.add(frontLantern);

  const millLantern = new THREE.PointLight(0xff983b, 0.0, 4.4, 2.0);
  millLantern.position.set(-1.56, 1.82, 0.34);
  scene.add(millLantern);

  // Procedural textures
  const textures = track(createProceduralTextures());

  // Assemble all procedural diorama subsystems
  const plateTable = buildPlateAndTable(scene, textures, track);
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
  // Delicate bioluminescent night fireflies weaving gently between the forest trees (subtle accent at night!)
  particles.addFireflies(
    [
      // Back-left dense pine & oak forest (tucked between trunks & beneath canopy boughs)
      { x0: -7.0, x1: -2.6, z0: -5.6, z1: -1.3, yMin: 0.45, yMax: 2.45, count: 14 },
      // Front-left pine grove flanking the smaller stone cottage
      { x0: -7.1, x1: -4.4, z0: -0.9, z1: 3.2, yMin: 0.35, yMax: 1.95, count: 8 },
      // Back-center oak grove behind the watermill & upper river
      { x0: -2.2, x1: 1.6, z0: -6.9, z1: -2.6, yMin: 0.42, yMax: 2.15, count: 8 },
    ],
    SCENE_PARAMS.island.radius - 0.65,
    getTerrainHeight
  );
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

  // =========================================================================
  // CINEMA EASED DAY <-> SUNSET <-> MOONLIT NIGHT LIGHTING CONTROLLER
  // =========================================================================
  const bgDay = new THREE.Color(SCENE_PARAMS.table.color);
  const bgDusk = new THREE.Color(0x524250);
  const bgNight = new THREE.Color(0x0d1424);

  const keyDayCol = new THREE.Color(L.keyColor);
  const keyDuskCol = new THREE.Color(0xff8c48);
  const keyNightCol = new THREE.Color(0x8cb8ff);
  const keyDayPos = new THREE.Vector3(...L.keyPosition);
  const keyDuskPos = new THREE.Vector3(14.5, 6.2, -13.5);
  const keyNightPos = new THREE.Vector3(-12.5, 16.5, -10.5);

  const hemiDaySky = new THREE.Color(L.hemiSky);
  const hemiDuskSky = new THREE.Color(0x6e5a88);
  const hemiNightSky = new THREE.Color(0x213666);
  const hemiDayGnd = new THREE.Color(L.hemiGround);
  const hemiNightGnd = new THREE.Color(0x0a1120);

  const fillDayCol = new THREE.Color(L.fillColor);
  const fillNightCol = new THREE.Color(0x5882cc);
  const bounceDayCol = new THREE.Color(L.bounceColor);
  const bounceNightCol = new THREE.Color(0x3a5488);

  const smoothStep = (e0: number, e1: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  const quinticEase = (p: number) =>
    p < 0.5 ? 16 * p * p * p * p * p : 1 - Math.pow(-2 * p + 2, 5) / 2;

  let targetNight: 0 | 1 = 0;
  let nightProgress = 0.0; // linear 0..1 progress (eases smoothly over 2.2 s, reverses cleanly mid-flight!)
  let nightE = 0.0;
  let transitioning = false;
  const DAY_NIGHT_DURATION = 2.2;

  const applyLightingAt = (e: number, time: number) => {
    // 1. Background & studio tabletop: Day -> Rose-Amber Dusk -> Velvety Midnight Indigo
    if (e <= 0.5) {
      const k = e * 2.0;
      (scene.background as THREE.Color).copy(bgDay).lerp(bgDusk, k);
    } else {
      const k = (e - 0.5) * 2.0;
      (scene.background as THREE.Color).copy(bgDusk).lerp(bgNight, k);
    }
    plateTable.setNight(e);

    // 2. Celestial Key Light Arc: Golden Sun -> Warm Orange Sunset -> Crisp Silvery-Blue Moon!
    if (e <= 0.45) {
      const k = e / 0.45;
      key.color.copy(keyDayCol).lerp(keyDuskCol, k);
      key.position.lerpVectors(keyDayPos, keyDuskPos, k);
      key.intensity = L.keyIntensity * (1 - 0.62 * k);
    } else {
      const k = (e - 0.45) / 0.55;
      key.color.copy(keyDuskCol).lerp(keyNightCol, k);
      key.position.lerpVectors(keyDuskPos, keyNightPos, k);
      // Brief soft twilight saddle at k~0.25 before crisp moonlight rises smoothly to 2.45
      const dip = 1.0 - 0.35 * Math.sin(k * Math.PI);
      key.intensity = (L.keyIntensity * 0.38 * (1 - k) + 2.45 * k) * dip;
    }

    // 3. Hemisphere, Sky Fill, Bounce & Environment IBL
    if (e <= 0.5) {
      hemi.color.copy(hemiDaySky).lerp(hemiDuskSky, e * 2.0);
    } else {
      hemi.color.copy(hemiDuskSky).lerp(hemiNightSky, (e - 0.5) * 2.0);
    }
    hemi.groundColor.copy(hemiDayGnd).lerp(hemiNightGnd, e);
    hemi.intensity = L.hemiIntensity + (0.44 - L.hemiIntensity) * e;

    coolSkyFill.color.copy(fillDayCol).lerp(fillNightCol, e);
    coolSkyFill.intensity = L.fillIntensity + (0.34 - L.fillIntensity) * e;

    warmBounce.color.copy(bounceDayCol).lerp(bounceNightCol, e);
    warmBounce.intensity = L.bounceIntensity + (0.18 - L.bounceIntensity) * e;

    scene.environmentIntensity = L.envIntensity + (0.055 - L.envIntensity) * e;

    // 4. Cozy Eased Practical Lights (bloom warmly as dusk settles, flicker softly like real hearth fire!)
    const warmEase = smoothStep(0.18, 0.88, e);
    const f1 = Math.sin(time * 5.7) * 0.06 + Math.sin(time * 11.3) * 0.03;
    const f2 = Math.sin(time * 7.1 + 1.4) * 0.09 + Math.cos(time * 13.7) * 0.04;
    const f3 = Math.sin(time * 6.3 + 2.6) * 0.07 + Math.cos(time * 10.9) * 0.03;

    villageLantern.intensity = (0.08 + warmEase * 3.85) + f1 * (0.2 + warmEase * 1.4);
    villageLantern.distance = 2.6 + warmEase * 3.4;

    castleBrazier.intensity = (1.25 + warmEase * 3.65) + f2 * (1.0 + warmEase * 1.6);
    castleBrazier.distance = 1.95 + warmEase * 3.6;

    frontLantern.intensity = warmEase * (2.35 + f3 * 1.2);
    millLantern.intensity = warmEase * (1.85 + f1 * 1.1);

    // 5. Windows, Forest Moonbeams & Fireflies
    arch.setNight(e);
    particles.setNight(e);
    life.setNight(e);
  };

  const isCapture = new URLSearchParams(window.location.search).has('capture');

  return {
    scene,
    camera,
    toggleDayNight: () => {
      targetNight = targetNight === 1 ? 0 : 1;
      return targetNight === 1;
    },
    isNightTarget: () => targetNight === 1,
    getNightBlend: () => nightE,
    getKeyLightDir: (out: THREE.Vector3) => out.copy(key.position).normalize(),
    isTransitioning: () => transitioning,
    update: (time: number, dt: number) => {
      if (!isCapture) {
        WIND_UNIFORMS.uWindTime.value = time;
        // Organic gentle breathing wind gust envelope (0.72 .. 1.32)
        WIND_UNIFORMS.uWindStrength.value = 0.95 + 0.25 * Math.sin(time * 0.42) + 0.12 * Math.sin(time * 1.13);

        // Smoothly advance eased Day <-> Night transition
        const prevP = nightProgress;
        if (nightProgress < targetNight) {
          nightProgress = Math.min(targetNight, nightProgress + dt / DAY_NIGHT_DURATION);
        } else if (nightProgress > targetNight) {
          nightProgress = Math.max(targetNight, nightProgress - dt / DAY_NIGHT_DURATION);
        }
        transitioning = Math.abs(nightProgress - prevP) > 1e-5;
        nightE = quinticEase(nightProgress);
        applyLightingAt(nightE, time);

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
