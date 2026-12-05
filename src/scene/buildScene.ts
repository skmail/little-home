import { nextPaintFrame } from '../frameYield';
import * as THREE from 'three';
import { SCENE_PARAMS, type SceneVariant } from './params';
import { createProceduralTextures, type ProceduralTextureSet } from './textures';
import { createProceduralTexturesAsync } from './textureLoader';
import { watchPbrTextures } from '../look/hot';
import { sculptJobsForVariant } from './sculptJobs';
import { sculptsReady, startSculptBake, takeSculpt } from './sculptBake';
import { paintJobsForVariant } from './paintJobs';
import { paintsReady, startPaintBake, takePaint } from './paintBake';
import { splitTwoPassTransparent } from './transparentTwoPass';
import { buildPlateAndTable } from './plateAndTable';
import { buildTerrain, getTerrainHeight, setTerrainVariant } from './terrain';
import { buildRiver, buildRiverAsync } from './river';
import { buildArchitecture, buildArchitectureAsync } from './architecture';
import { buildVegetation, buildVegetationAsync } from './vegetation';
import { createWaterMaterial } from './water';
import { createParticleField } from './particles';
import { buildLifeAndAtmosphere } from './life';
import { buildFarmyardAnimals, FARMYARD_GROUP_NAME } from './farmyard';
import { buildWalkGrid, buildWalkGridAsync } from './walkGrid';
import { WIND_UNIFORMS } from './wind';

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

export interface BuildSceneOptions {
  onProgress?: (pct: number, label: string) => void;
  yieldFrames?: boolean;
  maxAnisotropy?: number;
  variant?: SceneVariant;
}

/** Single source of truth for daytime lighting presets across initial assembly and live Day<->Night transitions. */
function getDayLightPreset(variant: SceneVariant) {
  if (variant === 'train') {
    return {
      keyColor: 0xffe9ce,
      keyIntensity: 5.85,
      keyPosition: [16.4, 15.2, -2.6] as [number, number, number],
      hemiSky: 0x8eb8e2,
      hemiGround: 0x221d16,
      hemiIntensity: 0.28,
      fillColor: 0x8bb4de,
      fillIntensity: 0.38,
      fillPosition: [-10.5, 7.2, 14.5] as [number, number, number],
      bounceColor: 0xffd8b4,
      bounceIntensity: 0.0,
      bouncePosition: [9.0, 3.2, 13.5] as [number, number, number],
      envIntensity: 0.19,
    };
  }
  if (variant === 'modern') {
    return {
      keyColor: 0xffebd2,
      keyIntensity: 6.10,
      keyPosition: [16.4, 15.4, -2.4] as [number, number, number],
      hemiSky: 0x90bce4,
      hemiGround: 0x1a1a14,
      hemiIntensity: 0.28,
      fillColor: 0x8db6e0,
      fillIntensity: 0.39,
      fillPosition: [-10.5, 7.2, 14.5] as [number, number, number],
      bounceColor: 0xffdcb8,
      bounceIntensity: 0.34,
      bouncePosition: [9.0, 3.2, 13.5] as [number, number, number],
      envIntensity: 0.18,
    };
  }
  return {
    ...SCENE_PARAMS.lights,
    keyColor: 0xffe9ce,
    keyIntensity: 6.65,
    hemiSky: 0x8ab8e4,
    hemiGround: 0x1e1b14,
    hemiIntensity: 0.26,
    fillColor: 0x88b2e0,
    fillIntensity: 0.38,
    bounceColor: 0xffd8b4,
    bounceIntensity: 0.32,
    envIntensity: 0.16,
  };
}

export async function buildSceneAsync(
  aspect: number,
  renderer: THREE.WebGLRenderer,
  opts: BuildSceneOptions = {}
): Promise<BuiltScene> {
  const { onProgress, yieldFrames = true, maxAnisotropy = 8, variant = 'classic' } = opts;
  setTerrainVariant(variant);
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
  if (import.meta.hot) watchPbrTextures(textures.pbr);

  onProgress?.(56, 'Lighting stoneware studio…');
  await maybeYield();
  // The train's engineer is sculpted while the railway is built, before the life step, so every
  // sculpt must be in by now. The worker started with the texture forge and usually finished first.
  await sculptsReady();
  await paintsReady();

  return assembleBuiltScene(aspect, renderer, textures, onProgress, maybeYield, variant);
}

export function buildScene(
  aspect: number,
  renderer: THREE.WebGLRenderer,
  variant: SceneVariant = 'classic'
): BuiltScene {
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const textures = createProceduralTextures(maxAniso);
  return assembleBuiltSceneSync(aspect, renderer, textures, variant);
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
  scene.background = new THREE.Color(SCENE_PARAMS.table.color);

  // Procedural Golden-Hour Studio PMREM HDRI Environment (realistic IBL bounce on water, rock, glaze & iron!)
  const envRT = track(buildProceduralStudioEnvironment(renderer));
  scene.environment = envRT.texture;
  scene.environmentIntensity = SCENE_PARAMS.lights.envIntensity;

  const camera = new THREE.PerspectiveCamera(SCENE_PARAMS.camera.fov, aspect, 0.5, 140);
  camera.position.set(...SCENE_PARAMS.camera.position);
  camera.lookAt(...SCENE_PARAMS.camera.target);

  const L = getDayLightPreset(variant);
  scene.environmentIntensity = L.envIntensity;
  const hemi = new THREE.HemisphereLight(L.hemiSky, L.hemiGround, L.hemiIntensity);
  scene.add(hemi);

  const key = new THREE.DirectionalLight(L.keyColor, L.keyIntensity);
  key.position.set(...L.keyPosition);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.near = 4;
  key.shadow.camera.far = 44;
  key.shadow.camera.left = -9.8;
  key.shadow.camera.right = 9.8;
  key.shadow.camera.top = 9.8;
  key.shadow.camera.bottom = -9.8;
  key.shadow.bias = -0.00035;
  key.shadow.normalBias = 0.012;
  key.shadow.radius = 3.6;
  key.shadow.blurSamples = 8;
  scene.add(key);

  const coolSkyFill = new THREE.DirectionalLight(L.fillColor, L.fillIntensity);
  coolSkyFill.position.set(...L.fillPosition);
  scene.add(coolSkyFill);

  const warmBounce = new THREE.DirectionalLight(L.bounceColor, L.bounceIntensity);
  warmBounce.position.set(...L.bouncePosition);
  // On train scene, warm bounce is folded into studio PMREM HDRI + warm hemisphere ground bounce (-33% direct BRDF cost!)
  if (!isTrain) scene.add(warmBounce);

  const villageLantern = new THREE.PointLight(0xffa042, isNonClassic ? 0.0 : 0.08, 2.6, 2.0);
  villageLantern.position.set(-3.22, 1.84, 0.42);
  if (!isNonClassic) scene.add(villageLantern);

  const castleBrazier = new THREE.PointLight(0xff8c30, isNonClassic ? 0.0 : 1.25, 1.95, 2.0);
  castleBrazier.position.set(6.32, 3.05, -1.02);
  if (!isNonClassic) scene.add(castleBrazier);

  const frontLantern = new THREE.PointLight(0xff9c40, 0.0, 4.4, 2.0);
  frontLantern.position.set(-3.82, 1.88, 2.76);
  if (!isNonClassic) scene.add(frontLantern);

  const millLantern = new THREE.PointLight(0xff983b, 0.0, 4.4, 2.0);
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
  const river = await buildRiverAsync(sliceYield, scene, textures, track, water, particles);
  await maybeYield();
  const arch = await buildArchitectureAsync(sliceYield, scene, textures, track, water, particles, variant);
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
  particles.build(scene, track);

  onProgress?.(76, 'Planting forest, ferns & wildflowers…');
  await maybeYield();

  await buildVegetationAsync(sliceYield, scene, textures, track, variant);

  onProgress?.(84, isModern ? 'Sculpting sheep, birds & atmosphere…' : 'Sculpting sheep, birds & cottage life…');
  await maybeYield();

  const life = buildLifeAndAtmosphere(
    scene,
    textures,
    arch.chimney1Top,
    arch.chimney2Top,
    arch.getBridgeDeckY,
    track,
    variant,
    arch.smokePlumes,
    arch.villagerSeat
  );
  const farmyard = isNonClassic
    ? { update: () => {}, setNight: () => {}, attachWalkGrid: () => {} }
    : buildFarmyardAnimals(scene, track);

  onProgress?.(92, 'Mapping meadows & warming shaders…');
  await maybeYield();

  const walkGrid = await buildWalkGridAsync(
    renderer,
    scene,
    {
      terrainMeshes: groundObjects,
      waterMaterial: water.material,
      ignoreSubtrees: ['sheepFlock', FARMYARD_GROUP_NAME],
    },
    sliceYield
  );
  life.attachWalkGrid(walkGrid);
  // After the walk grid, which finds the water by its material.
  splitTwoPassTransparent(scene, track);
  farmyard.attachWalkGrid(walkGrid);
  if (import.meta.env.DEV) {
    Object.assign(window, {
      __ANIMALS__: {
        scene,
        walkGrid,
        step: (t: number, dt: number) => { life.update(t, dt); farmyard.update(t, dt); },
        setNight: (e: number) => { life.setNight(e); farmyard.setNight(e); },
      },
    });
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

function assembleBuiltSceneSync(
  aspect: number,
  renderer: THREE.WebGLRenderer,
  textures: ProceduralTextureSet,
  variant: SceneVariant = 'classic'
): BuiltScene {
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
  scene.background = new THREE.Color(SCENE_PARAMS.table.color);

  const envRT = track(buildProceduralStudioEnvironment(renderer));
  scene.environment = envRT.texture;
  scene.environmentIntensity = SCENE_PARAMS.lights.envIntensity;

  const camera = new THREE.PerspectiveCamera(SCENE_PARAMS.camera.fov, aspect, 0.5, 140);
  camera.position.set(...SCENE_PARAMS.camera.position);
  camera.lookAt(...SCENE_PARAMS.camera.target);

  const L = getDayLightPreset(variant);
  scene.environmentIntensity = L.envIntensity;
  const hemi = new THREE.HemisphereLight(L.hemiSky, L.hemiGround, L.hemiIntensity);
  scene.add(hemi);

  const key = new THREE.DirectionalLight(L.keyColor, L.keyIntensity);
  key.position.set(...L.keyPosition);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.near = 4;
  key.shadow.camera.far = 44;
  key.shadow.camera.left = -9.8;
  key.shadow.camera.right = 9.8;
  key.shadow.camera.top = 9.8;
  key.shadow.camera.bottom = -9.8;
  key.shadow.bias = -0.00035;
  key.shadow.normalBias = 0.012;
  key.shadow.radius = 3.6;
  key.shadow.blurSamples = 8;
  scene.add(key);

  const coolSkyFill = new THREE.DirectionalLight(L.fillColor, L.fillIntensity);
  coolSkyFill.position.set(...L.fillPosition);
  scene.add(coolSkyFill);

  const warmBounce = new THREE.DirectionalLight(L.bounceColor, L.bounceIntensity);
  warmBounce.position.set(...L.bouncePosition);
  // On train scene, warm bounce is folded into studio PMREM HDRI + warm hemisphere ground bounce (-33% direct BRDF cost!)
  if (!isTrain) scene.add(warmBounce);

  const villageLantern = new THREE.PointLight(0xffa042, isNonClassic ? 0.0 : 0.08, 2.6, 2.0);
  villageLantern.position.set(-3.22, 1.84, 0.42);
  if (!isNonClassic) scene.add(villageLantern);

  const castleBrazier = new THREE.PointLight(0xff8c30, isNonClassic ? 0.0 : 1.25, 1.95, 2.0);
  castleBrazier.position.set(6.32, 3.05, -1.02);
  if (!isNonClassic) scene.add(castleBrazier);

  const frontLantern = new THREE.PointLight(0xff9c40, 0.0, 4.4, 2.0);
  frontLantern.position.set(-3.82, 1.88, 2.76);
  if (!isNonClassic) scene.add(frontLantern);

  const millLantern = new THREE.PointLight(0xff983b, 0.0, 4.4, 2.0);
  millLantern.position.set(-1.56, 1.82, 0.34);
  if (!isNonClassic) scene.add(millLantern);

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

  const water = createWaterMaterial(SCENE_PARAMS.island.radius - 0.02);
  water.setLighting(0, key.position);
  track(water.material);
  const particles = createParticleField();
  const river = buildRiver(scene, textures, track, water, particles);
  const arch = buildArchitecture(scene, textures, track, water, particles, variant);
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
  particles.build(scene, track);
  buildVegetation(scene, textures, track, variant);
  const life = buildLifeAndAtmosphere(
    scene,
    textures,
    arch.chimney1Top,
    arch.chimney2Top,
    arch.getBridgeDeckY,
    track,
    variant,
    arch.smokePlumes,
    arch.villagerSeat
  );
  const farmyard = isNonClassic
    ? { update: () => {}, setNight: () => {}, attachWalkGrid: () => {} }
    : buildFarmyardAnimals(scene, track);

  const walkGrid = buildWalkGrid(renderer, scene, {
    terrainMeshes: groundObjects,
    waterMaterial: water.material,
    ignoreSubtrees: ['sheepFlock', FARMYARD_GROUP_NAME],
  });
  life.attachWalkGrid(walkGrid);
  // After the walk grid, which finds the water by its material.
  splitTwoPassTransparent(scene, track);
  farmyard.attachWalkGrid(walkGrid);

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
  river: ReturnType<typeof buildRiver>;
  arch: ReturnType<typeof buildArchitecture>;
  life: ReturnType<typeof buildLifeAndAtmosphere>;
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
  const L = getDayLightPreset(variant);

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
  const keyDuskPos = new THREE.Vector3(12.2, 9.6, -10.0);
  const keyMoonRisePos = new THREE.Vector3(-13.8, 12.8, -11.4);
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
    //    - Silvery Moon rises linearly from 0.0 -> 2.45 over e = 0.52..1.0!
    if (e < 0.50) {
      const k = clamp01(e / 0.48);
      key.color.copy(keyDayCol).lerp(keyDuskCol, k);
      key.position.lerpVectors(keyDayPos, keyDuskPos, k);
      key.intensity = L.keyIntensity * (1.0 - k);
    } else {
      const k = clamp01((e - 0.52) / 0.48);
      key.color.copy(keyNightCol);
      key.position.lerpVectors(keyMoonRisePos, keyNightPos, k);
      key.intensity = 2.45 * k;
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

    // 4. Cozy Linear Practical Lights (warm sheltered lantern glow with gentle slow candle breathing — zero strobe!)
    const warmEase = clamp01((e - 0.15) / 0.75);
    const f1 = Math.sin(time * 2.1) * 0.028 + Math.sin(time * 3.7 + 0.8) * 0.014;
    const f2 = Math.sin(time * 2.6 + 1.4) * 0.036 + Math.cos(time * 4.3) * 0.018;
    const f3 = Math.sin(time * 1.9 + 2.6) * 0.026 + Math.cos(time * 3.3) * 0.014;

    if (!isModern) {
      villageLantern.intensity = (0.08 + warmEase * 3.85) * (1.0 + f1);
      villageLantern.distance = 2.6 + warmEase * 3.4;

      castleBrazier.intensity = (1.25 + warmEase * 3.65) * (1.0 + f2);
      castleBrazier.distance = 1.95 + warmEase * 3.6;

      frontLantern.intensity = warmEase * 2.35 * (1.0 + f3);
      millLantern.intensity = warmEase * 1.85 * (1.0 + f1);
    }

    // 5. Windows, Water Optics, Forest Moonbeams & Fireflies
    water.setLighting(e, key.position);
    arch.setNight(e);
    particles.setNight(e);
    life.setNight(e);
    farmyard.setNight(e);
  };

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
