import { afterNextFrame, nextPaintFrame } from '../frameYield';
import * as THREE from 'three';
import { SCENE_PARAMS, type SceneVariant } from './params';
import type { ProceduralTextureSet } from './textures';
import { createProceduralTexturesAsync } from './textureLoader';
import { watchTextures } from '../look/hot';
import { look, watchLook } from '../look/layer';
import type { EnvironmentLight, LampId, Vec3 } from '../look/atlas/light';
import { installLightingSlot } from '../look/lighting';
import { addOutlineHulls } from '../look/outline';
import { sculptJobsForVariant } from './sculptJobs';
import { sculptsReady, startSculptBake, takeSculpt } from './sculptBake';
import { paintJobsForVariant } from './paintJobs';
import { paintsReady, startPaintBake, takePaint } from './paintBake';
import { splitTwoPassTransparent } from './transparentTwoPass';
import { buildPlateAndTable } from './plateAndTable';
import { buildTerrain, getTerrainHeight, setTerrainVariant } from './terrain';
import { buildRiverAsync, type RiverSystem } from './river';
import { buildArchitectureAsync, type ArchitectureRefs } from './architecture';
import { buildVegetationAsync } from './vegetation';
import { createWaterMaterial } from './water';
import { createParticleField } from './particles';
import { buildLifeAndAtmosphere, type LifeSystem } from './life';
import { buildFarmyardAnimals, FARMYARD_GROUP_NAME } from './farmyard';
import { buildWalkGridAsync } from './walkGrid';
import { setWalkGridFollow } from '../dev/hotSection';
import { WIND_UNIFORMS } from './wind';
import { checkSolo, isSolo, wants } from '../solo';

export interface BuiltScene {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  keyLight: THREE.DirectionalLight;
  update: (time: number, dt: number) => void;
  toggleDayNight: () => boolean;
  isNightTarget: () => boolean;
  getNightBlend: () => number;
  /** Jump straight to a day/night blend; capture-mode shots only (the live app animates via toggleDayNight). */
  setNightBlend: (e: number) => void;
  getKeyLightDir: (out: THREE.Vector3) => THREE.Vector3;
  isTransitioning: () => boolean;
  dispose: () => void;
}

/** A GLSL float literal: always a decimal point, at least two decimals (the dome's own text). */
const glslFloat = (n: number) => (String(n).split('.')[1]?.length ?? 0) >= 2 ? String(n) : n.toFixed(2);
const glslVec3 = (v: Vec3) => `vec3(${v.map(glslFloat).join(', ')})`;

/**
 * The studio environment (light.environment): a sky dome and three bright cards, so glaze, wet
 * stone, water and iron catch image-based light and reflections.
 */
function studioEnvScene(env: EnvironmentLight): THREE.Scene {
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(env.background);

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
        vec3 skyZenith = ${glslVec3(env.zenith)};
        vec3 skyHorizon = ${glslVec3(env.horizon)};
        vec3 groundCol = ${glslVec3(env.ground)};
        vec3 col = y >= 0.0
          ? mix(skyHorizon, skyZenith, pow(y, 0.58))
          : mix(skyHorizon * 0.55, groundCol, pow(-y, 0.50));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  envScene.add(new THREE.Mesh(domeGeo, domeMat));

  // The sun's card (drives the specular highlights on water, wet granite and iron), the cool sky
  // softbox from the front left (sky in shadowed cavities and water), and the overhead sky card
  // (the water's Fresnel reflections).
  for (const [panel, w, h] of [
    [env.key, 14, 14],
    [env.fill, 24, 16],
    [env.rim, 20, 14],
  ] as const) {
    const card = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(...panel.color), side: THREE.DoubleSide })
    );
    card.position.set(...panel.position);
    card.lookAt(0, 0, 0);
    envScene.add(card);
  }

  return envScene;
}

/** Bakes the studio environment's scene into a PMREM map, and frees the scene. */
function buildProceduralStudioEnvironment(
  renderer: THREE.WebGLRenderer,
  envScene: THREE.Scene,
  // Dev: one generator for the load and every live swap, so its blur program compiles once.
  keptPmrem?: THREE.PMREMGenerator
): THREE.WebGLRenderTarget {
  const pmrem = keptPmrem ?? new THREE.PMREMGenerator(renderer);
  if (!keptPmrem) pmrem.compileEquirectangularShader();
  const envRT = pmrem.fromScene(envScene, 0.035);

  // Clean up temporary generator resources
  envScene.traverse((o) => {
    const m = o as THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
    if (!m.isMesh) return;
    m.geometry.dispose();
    m.material.dispose();
  });
  if (!keptPmrem) pmrem.dispose();

  return envRT;
}

export interface BuildSceneOptions {
  onProgress?: (pct: number, label: string) => void;
  yieldFrames?: boolean;
  maxAnisotropy?: number;
  variant?: SceneVariant;
}

export async function buildSceneAsync(
  aspect: number,
  renderer: THREE.WebGLRenderer,
  opts: BuildSceneOptions = {}
): Promise<BuiltScene> {
  const { onProgress, yieldFrames = true, maxAnisotropy = 8, variant = 'classic' } = opts;
  setTerrainVariant(variant);
  checkSolo(variant);
  const maybeYield = async () => {
    if (yieldFrames) await nextPaintFrame();
  };

  // The sculpt worker runs beside the texture worker; its meshes are taken at the sculpting step.
  startSculptBake(sculptJobsForVariant(variant));
  startPaintBake(paintJobsForVariant(variant));

  // Phase 1 (0 -> 54%): Off-screen Web Worker generates all 38 procedural textures & PBR triplets (0 ms main-thread freeze!)
  onProgress?.(2, 'Starting procedural texture forge…');
  const textures = await createProceduralTexturesAsync((workerPct, label) => {
    onProgress?.(Math.round(3 + workerPct * 51), label);
  }, maxAnisotropy);
  if (import.meta.hot) watchTextures(textures);

  onProgress?.(56, 'Lighting stoneware studio…');
  await maybeYield();
  // The train's engineer is sculpted while the railway is built, before the life step, so every
  // sculpt must be in by now. The worker started with the texture forge and usually finished first.
  await sculptsReady();
  await paintsReady();

  return assembleBuiltScene(aspect, renderer, textures, onProgress, maybeYield, variant);
}

async function assembleBuiltScene(
  aspect: number,
  renderer: THREE.WebGLRenderer,
  textures: ProceduralTextureSet,
  onProgress?: (pct: number, label: string) => void,
  paintYield: () => Promise<void> = async () => {},
  variant: SceneVariant = 'classic'
): Promise<BuiltScene> {
  let sliceStart = performance.now();
  const maybeYield = async () => {
    await paintYield();
    sliceStart = performance.now();
  };
  // The section repaint points inside the builders paint only once 8 ms of work ran since the last
  // paint: a fast CPU runs several sections a frame, a slow one still paints between them.
  const sliceYield = async () => {
    if (performance.now() - sliceStart >= 8) await maybeYield();
  };
  const isModern = variant === 'modern';
  const isTrain = variant === 'train';
  const isNonClassic = isModern || isTrain;
  setTerrainVariant(variant);
  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(obj: T): T => {
    disposables.push(obj);
    return obj;
  };
  track(textures);

  const scene = new THREE.Scene();
  // Before any material of the scene compiles.
  installLightingSlot(scene);
  // The light rig: atlas entries (src/look/atlas/light.ts), the day rig of this scene.
  const L = look(`light.${variant}`);
  scene.background = new THREE.Color(L.sky.day);

  // The studio environment (light.environment), baked once into a PMREM map.
  const devPmrem = import.meta.hot ? new THREE.PMREMGenerator(renderer) : undefined;
  let envRT = track(buildProceduralStudioEnvironment(renderer, studioEnvScene(look('light.environment')), devPmrem));
  scene.environment = envRT.texture;
  scene.environmentIntensity = L.environment;
  if (import.meta.hot) {
    // The bake's target format (PMREM: half float, linear), so the warmed programs are the ones it uses.
    const envTarget = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, colorSpace: THREE.LinearSRGBColorSpace });
    const envCamera = new THREE.PerspectiveCamera(90, 1, 0.1, 100);
    watchLook(
      () => look('light.environment'),
      (_, envScene: THREE.Scene) => {
        envRT.dispose();
        envRT = track(buildProceduralStudioEnvironment(renderer, envScene, devPmrem));
        scene.environment = envRT.texture;
      },
      // The new scene's programs compile while the old look stays on screen; the swap gives them their
      // first use with its other new programs, before the bake (the apply) draws with them.
      async (env) => {
        const envScene = studioEnvScene(env);
        const target = renderer.getRenderTarget();
        renderer.setRenderTarget(envTarget);
        const ready = renderer.compileAsync(envScene, envCamera);
        renderer.setRenderTarget(target);
        await ready;
        return envScene;
      }
    );
  }

  const camera = new THREE.PerspectiveCamera(SCENE_PARAMS.camera.fov, aspect, 0.5, 140);
  camera.position.set(...SCENE_PARAMS.camera.position);
  camera.lookAt(...SCENE_PARAMS.camera.target);

  const hemi = new THREE.HemisphereLight(L.hemi.sky, L.hemi.ground, L.hemi.intensity);
  scene.add(hemi);

  const key = new THREE.DirectionalLight(L.key.color, L.key.intensity);
  key.position.set(...L.key.position);
  key.castShadow = true;
  // The shadow camera is fitted to the plate. Map size, bias and softness: HybridShadowSystem
  // (main.ts) and the entry light.shadow.
  key.shadow.camera.near = 4;
  key.shadow.camera.far = 44;
  key.shadow.camera.left = -9.8;
  key.shadow.camera.right = 9.8;
  key.shadow.camera.top = 9.8;
  key.shadow.camera.bottom = -9.8;
  scene.add(key);

  const coolSkyFill = new THREE.DirectionalLight(L.fill.color, L.fill.intensity);
  coolSkyFill.position.set(...L.fill.position);
  scene.add(coolSkyFill);

  const warmBounce = new THREE.DirectionalLight(L.bounce.color, L.bounce.intensity);
  warmBounce.position.set(...L.bounce.position);
  // On train scene, warm bounce is folded into studio PMREM HDRI + warm hemisphere ground bounce (-33% direct BRDF cost!)
  if (!isTrain) scene.add(warmBounce);

  // The village's practical lights (classic scene): colour and strength are atlas entries (light.*Lantern, light.castleBrazier).
  const lampLight = (id: LampId) => {
    const l = look(id);
    return new THREE.PointLight(l.color, l.intensity, l.distance, 2.0);
  };
  const villageLantern = lampLight('light.villageLantern');
  villageLantern.position.set(-3.22, 1.84, 0.42);
  if (!isNonClassic) scene.add(villageLantern);

  const castleBrazier = lampLight('light.castleBrazier');
  castleBrazier.position.set(6.32, 3.05, -1.02);
  if (!isNonClassic) scene.add(castleBrazier);

  const frontLantern = lampLight('light.frontLantern');
  frontLantern.position.set(-3.82, 1.88, 2.76);
  if (!isNonClassic) scene.add(frontLantern);

  const millLantern = lampLight('light.millLantern');
  millLantern.position.set(-1.56, 1.82, 0.34);
  if (!isNonClassic) scene.add(millLantern);

  onProgress?.(60, 'Shaping porcelain plate & hills…');
  await maybeYield();

  const groundStart = scene.children.length;
  const plateTable = buildPlateAndTable(scene, textures, track);
  buildTerrain(
    scene,
    textures,
    track,
    takePaint({ type: 'terrainGround', variant })[0],
    takeSculpt({ type: 'terrainTop', variant }),
    takeSculpt({ type: 'terrainSkirt', variant }),
    takeSculpt({ type: 'terrainLip', variant })
  );
  const groundObjects = scene.children.slice(groundStart);

  onProgress?.(
    68,
    isTrain
      ? 'Carving river, mountain tunnel & elevated railway…'
      : isModern
        ? 'Carving river, bridge & modern structures…'
        : 'Carving river, bridge & village…'
  );
  await maybeYield();

  const water = createWaterMaterial(SCENE_PARAMS.island.radius - 0.02);
  water.setLighting(0, key.position);
  track(water.material);
  const particles = createParticleField();
  // A solo load without the river gets one that does nothing (the water material stays: the walk grid reads it).
  const river: RiverSystem = wants('river')
    ? await buildRiverAsync(sliceYield, scene, textures, track, water, particles)
    : { update: () => {} };
  await maybeYield();
  const arch = await buildArchitectureAsync(sliceYield, scene, textures, track, water, particles, variant);
  // Motes, leaves and fireflies belong to the village and forest: a solo load has none of them.
  if (!isSolo) {
    particles.addMotes(180, SCENE_PARAMS.island.radius - 0.8, getTerrainHeight);
    particles.addLeaves(16, -7.0, -0.5, -7.0, -1.5, getTerrainHeight);
    particles.addFireflies(
      [
        { x0: -7.0, x1: -2.6, z0: -5.6, z1: -1.3, yMin: 0.45, yMax: 2.45, count: 14 },
        { x0: -7.1, x1: -4.4, z0: -0.9, z1: 3.2, yMin: 0.35, yMax: 1.95, count: 8 },
        { x0: -2.2, x1: 1.6, z0: -6.9, z1: -2.6, yMin: 0.42, yMax: 2.15, count: 8 },
      ],
      SCENE_PARAMS.island.radius - 0.65,
      getTerrainHeight
    );
  }
  particles.build(scene, track);

  onProgress?.(76, 'Planting forest, ferns & wildflowers…');
  await maybeYield();

  if (wants('vegetation')) await buildVegetationAsync(sliceYield, scene, textures, track, variant);

  onProgress?.(84, isModern ? 'Sculpting sheep, birds & atmosphere…' : 'Sculpting sheep, birds & cottage life…');
  await maybeYield();

  // The flock is part of life: a solo load of the flock builds life, then leaves only the flock in the scene.
  const life: LifeSystem =
    wants('life') || wants('sheepFlock')
      ? await buildLifeAndAtmosphere(
          sliceYield,
          scene,
          textures,
          arch.chimney1Top,
          arch.chimney2Top,
          arch.getBridgeDeckY,
          track,
          variant,
          arch.smokePlumes,
          arch.villagerSeat
        )
      : { update: () => {}, setNight: () => {}, attachWalkGrid: () => {} };
  if (!wants('life') && wants('sheepFlock')) {
    const root = scene.getObjectByName('life')!;
    for (const c of [...root.children]) if (c.name !== 'sheepFlock') root.remove(c);
  }
  const farmyard = isNonClassic || !wants('farmyard')
    ? { update: () => {}, setNight: () => {}, attachWalkGrid: () => {} }
    : buildFarmyardAnimals(scene, track);

  onProgress?.(92, 'Mapping meadows & warming shaders…');
  await maybeYield();

  const walkGridOptions = {
    terrainMeshes: groundObjects,
    waterMaterial: water.material,
    ignoreSubtrees: ['sheepFlock', FARMYARD_GROUP_NAME],
  };
  const walkGrid = await buildWalkGridAsync(renderer, scene, walkGridOptions, sliceYield);
  life.attachWalkGrid(walkGrid);
  // After the walk grid, which finds the water by its material.
  splitTwoPassTransparent(scene, track);
  farmyard.attachWalkGrid(walkGrid);
  // Last: a hull set (an effect's outline.hulls) finds every mesh the build made.
  addOutlineHulls(scene, track);
  if (import.meta.env.DEV) {
    const animals = {
      scene,
      walkGrid,
      step: (t: number, dt: number) => { life.update(t, dt); farmyard.update(t, dt); },
      setNight: (e: number) => { life.setNight(e); farmyard.setNight(e); },
    };
    Object.assign(window, { __ANIMALS__: animals });
    if (import.meta.hot) {
      // A section rebuilt in place (dev/hotSection.ts) can move what animals walk on. The new grid is
      // made from the live scene, one stage a task after a frame, so the scene keeps drawing.
      setWalkGridFollow(async () => {
        const grid = await buildWalkGridAsync(renderer, scene, walkGridOptions, afterNextFrame);
        life.attachWalkGrid(grid);
        farmyard.attachWalkGrid(grid);
        animals.walkGrid = grid;
      });
    }
  }

  return createLightingController({
    scene,
    camera,
    hemi,
    key,
    coolSkyFill,
    warmBounce,
    villageLantern,
    castleBrazier,
    frontLantern,
    millLantern,
    plateTable,
    water,
    particles,
    river,
    arch,
    life,
    farmyard,
    disposables,
    variant,
  });
}

function createLightingController(parts: {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  hemi: THREE.HemisphereLight;
  key: THREE.DirectionalLight;
  coolSkyFill: THREE.DirectionalLight;
  warmBounce: THREE.DirectionalLight;
  villageLantern: THREE.PointLight;
  castleBrazier: THREE.PointLight;
  frontLantern: THREE.PointLight;
  millLantern: THREE.PointLight;
  plateTable: ReturnType<typeof buildPlateAndTable>;
  water: ReturnType<typeof createWaterMaterial>;
  particles: ReturnType<typeof createParticleField>;
  river: RiverSystem;
  arch: ArchitectureRefs;
  life: LifeSystem;
  farmyard: ReturnType<typeof buildFarmyardAnimals>;
  disposables: Array<{ dispose: () => void }>;
  variant: SceneVariant;
}): BuiltScene {
  const {
    scene,
    camera,
    hemi,
    key,
    coolSkyFill,
    warmBounce,
    villageLantern,
    castleBrazier,
    frontLantern,
    millLantern,
    plateTable,
    water,
    particles,
    river,
    arch,
    life,
    farmyard,
    disposables,
    variant,
  } = parts;
  const isModern = variant !== 'classic';

  // =========================================================================
  // CINEMA EASED DAY <-> SUNSET <-> MOONLIT NIGHT LIGHTING CONTROLLER
  // The values are atlas entries: the scene's day rig, light.dusk and light.night.
  // =========================================================================
  const readRig = () => ({
    day: look(`light.${variant}`),
    dusk: look('light.dusk'),
    night: look('light.night'),
    lamps: {
      village: look('light.villageLantern'),
      brazier: look('light.castleBrazier'),
      front: look('light.frontLantern'),
      mill: look('light.millLantern'),
    },
  });
  let { day: L, night: N, lamps } = readRig();

  const bgDay = new THREE.Color();
  const bgDusk = new THREE.Color();
  const bgNight = new THREE.Color();

  const keyDayCol = new THREE.Color();
  const keyDuskCol = new THREE.Color();
  const keyNightCol = new THREE.Color();
  const keyDayPos = new THREE.Vector3();
  const keyDuskPos = new THREE.Vector3();
  const keyMoonRisePos = new THREE.Vector3();
  const keyNightPos = new THREE.Vector3();

  const hemiDaySky = new THREE.Color();
  const hemiDuskSky = new THREE.Color();
  const hemiNightSky = new THREE.Color();
  const hemiDayGnd = new THREE.Color();
  const hemiNightGnd = new THREE.Color();

  const fillDayCol = new THREE.Color();
  const fillNightCol = new THREE.Color();
  const bounceDayCol = new THREE.Color();
  const bounceNightCol = new THREE.Color();

  const setRig = (r: ReturnType<typeof readRig>) => {
    ({ day: L, night: N, lamps } = r);
    villageLantern.color.set(lamps.village.color);
    castleBrazier.color.set(lamps.brazier.color);
    frontLantern.color.set(lamps.front.color);
    millLantern.color.set(lamps.mill.color);
    const D = r.dusk;
    bgDay.set(L.sky.day);
    bgDusk.set(L.sky.dusk);
    bgNight.set(L.sky.night);
    keyDayCol.set(L.key.color);
    keyDuskCol.set(D.key.color);
    keyNightCol.set(N.key.color);
    keyDayPos.set(...L.key.position);
    keyDuskPos.set(...D.key.position);
    keyMoonRisePos.set(...N.key.rise);
    keyNightPos.set(...N.key.position);
    hemiDaySky.set(L.hemi.sky);
    hemiDuskSky.set(D.hemi.sky);
    hemiNightSky.set(N.hemi.sky);
    hemiDayGnd.set(L.hemi.ground);
    hemiNightGnd.set(N.hemi.ground);
    fillDayCol.set(L.fill.color);
    fillNightCol.set(N.fill.color);
    bounceDayCol.set(L.bounce.color);
    bounceNightCol.set(N.bounce.color);
  };
  setRig(readRig());

  const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

  let targetNight: 0 | 1 = 0;
  let nightProgress = 0.0; // steady linear 0..1 progress over 2.2 s (reverses cleanly mid-flight)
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

    // 2. Flicker-Free Linear Celestial Crossfade:
    //    - Setting Sun fades linearly to 0.0 over e = 0.0..0.48,
    //    - At e = 0.48..0.52 (intensity === 0.0 -> invisible), key silently moves to moonrise sky (ZERO shadow whip!),
    //    - Silvery Moon rises linearly from 0.0 to light.night's key intensity over e = 0.52..1.0!
    if (e < 0.50) {
      const k = clamp01(e / 0.48);
      key.color.copy(keyDayCol).lerp(keyDuskCol, k);
      key.position.lerpVectors(keyDayPos, keyDuskPos, k);
      key.intensity = L.key.intensity * (1.0 - k);
    } else {
      const k = clamp01((e - 0.52) / 0.48);
      key.color.copy(keyNightCol);
      key.position.lerpVectors(keyMoonRisePos, keyNightPos, k);
      key.intensity = N.key.intensity * k;
    }

    // 3. Hemisphere, Sky Fill, Bounce & Environment IBL
    if (e <= 0.5) {
      hemi.color.copy(hemiDaySky).lerp(hemiDuskSky, e * 2.0);
    } else {
      hemi.color.copy(hemiDuskSky).lerp(hemiNightSky, (e - 0.5) * 2.0);
    }
    hemi.groundColor.copy(hemiDayGnd).lerp(hemiNightGnd, e);
    hemi.intensity = L.hemi.intensity + (N.hemi.intensity - L.hemi.intensity) * e;

    coolSkyFill.color.copy(fillDayCol).lerp(fillNightCol, e);
    coolSkyFill.intensity = L.fill.intensity + (N.fill.intensity - L.fill.intensity) * e;

    warmBounce.color.copy(bounceDayCol).lerp(bounceNightCol, e);
    warmBounce.intensity = L.bounce.intensity + (N.bounce.intensity - L.bounce.intensity) * e;

    scene.environmentIntensity = L.environment + (N.environment - L.environment) * e;

    // 4. Cozy Linear Practical Lights (warm sheltered lantern glow with gentle slow candle breathing — zero strobe!)
    const warmEase = clamp01((e - 0.15) / 0.75);
    const f1 = Math.sin(time * 2.1) * 0.028 + Math.sin(time * 3.7 + 0.8) * 0.014;
    const f2 = Math.sin(time * 2.6 + 1.4) * 0.036 + Math.cos(time * 4.3) * 0.018;
    const f3 = Math.sin(time * 1.9 + 2.6) * 0.026 + Math.cos(time * 3.3) * 0.014;

    if (!isModern) {
      const { village, brazier, front, mill } = lamps;
      villageLantern.intensity = (village.intensity + warmEase * village.night.intensity) * (1.0 + f1);
      villageLantern.distance = village.distance + warmEase * village.night.distance;

      castleBrazier.intensity = (brazier.intensity + warmEase * brazier.night.intensity) * (1.0 + f2);
      castleBrazier.distance = brazier.distance + warmEase * brazier.night.distance;

      frontLantern.intensity = (front.intensity + warmEase * front.night.intensity) * (1.0 + f3);
      frontLantern.distance = front.distance + warmEase * front.night.distance;
      millLantern.intensity = (mill.intensity + warmEase * mill.night.intensity) * (1.0 + f1);
      millLantern.distance = mill.distance + warmEase * mill.night.distance;
    }

    // 5. Windows, Water Optics, Forest Moonbeams & Fireflies
    water.setLighting(e, key.position);
    arch.setNight(e);
    particles.setNight(e);
    life.setNight(e);
    farmyard.setNight(e);
  };

  if (import.meta.hot) {
    // New rig values go on the live lights at the current blend (the lantern flicker at time 0).
    watchLook(readRig, (r) => {
      setRig(r);
      coolSkyFill.position.set(...L.fill.position);
      warmBounce.position.set(...L.bounce.position);
      applyLightingAt(nightE, 0);
    });
  }

  const isCapture = new URLSearchParams(window.location.search).has('capture');

  return {
    scene,
    camera,
    keyLight: key,
    toggleDayNight: () => {
      targetNight = targetNight === 1 ? 0 : 1;
      return targetNight === 1;
    },
    isNightTarget: () => targetNight === 1,
    getNightBlend: () => nightE,
    setNightBlend: (e: number) => {
      nightProgress = nightE = Math.max(0, Math.min(1, e));
      targetNight = nightE >= 0.5 ? 1 : 0;
      applyLightingAt(nightE, 0);
    },
    getKeyLightDir: (out: THREE.Vector3) => out.copy(key.position).normalize(),
    isTransitioning: () => transitioning,
    update: (time: number, dt: number) => {
      if (!isCapture) {
        WIND_UNIFORMS.uWindTime.value = time;
        // Living alpine valley wind: serene calm lulls -> rising breeze -> dramatic sweeping gusts -> elastic recoil!
        const gustWave = 0.5 + 0.5 * Math.sin(time * 0.46 + 0.6 * Math.sin(time * 0.19));
        const gustSurge = Math.pow(gustWave, 2.15) * (0.68 + 0.32 * (0.5 + 0.5 * Math.sin(time * 1.08 + 1.1)));
        WIND_UNIFORMS.uWindGust.value = gustSurge;
        WIND_UNIFORMS.uWindStrength.value = 0.52 + 0.34 * (0.5 + 0.5 * Math.sin(time * 0.27)) + 0.78 * gustSurge;
        // Gently meandering valley wind direction (+/- 18 deg organic veer, zero allocations!)
        const windAng = 0.57 + 0.22 * Math.sin(time * 0.16) + 0.10 * Math.sin(time * 0.33 + 1.4);
        WIND_UNIFORMS.uWindDir.value.set(Math.cos(windAng), Math.sin(windAng));

        // Smoothly advance eased Day <-> Night transition
        const prevP = nightProgress;
        if (nightProgress < targetNight) {
          nightProgress = Math.min(targetNight, nightProgress + dt / DAY_NIGHT_DURATION);
        } else if (nightProgress > targetNight) {
          nightProgress = Math.max(targetNight, nightProgress - dt / DAY_NIGHT_DURATION);
        }
        transitioning = Math.abs(nightProgress - prevP) > 1e-5;
        nightE = nightProgress; // pure linear Day <-> Night animation
        applyLightingAt(nightE, time);

        water.setTime(time);
        particles.setTime(time);
        river.update(time);
        arch.update(time, dt);
        life.update(time, dt);
        farmyard.update(time, dt);
      }
    },
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}
