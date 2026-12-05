import * as THREE from 'three';
import { takeSculpt } from '../sculptBake';
import { sculptJobKey } from '../sculptJobs';
import type { ProceduralTextureSet } from '../textures';
import type { WalkGrid } from '../walkGrid';
import type { SceneVariant } from '../params';
import type { SmokePlumeConfig } from '../architecture';
import { hotSection, sliced } from '../../dev/hotSection';
import type { Sculpt, Track } from './shared';
import { addGrandfatherEyesAndSpectacles, createGrandfatherEyeTexture, enhanceGrandfatherHeadMaterial } from './villager/face';
import { applyObjectTriplanarFabric, createGrandfatherFabricMaterials } from './villager/cloth';
import { addGrandfatherBootsAndBelt } from './villager/legs';
import { buildTrainEngineerGrandfather } from './villager';
import { buildSheepFlock } from './sheep';
import { buildSeatedVillager } from './chair';
import { buildChimneySmoke } from './smoke';
import { buildSunBeams } from './sunBeams';
import { buildBirds } from './birds';
import { buildButterflies, buildDragonflies } from './insects';
export { buildTrainEngineerGrandfather };

export interface LifeSystem {
  update: (time: number, dt: number) => void;
  setNight: (nightE: number) => void;
  /** Sheep only walk where the grid says they fit; until attached they graze in place. */
  attachWalkGrid: (grid: WalkGrid) => void;
}

/**
 * The flock, the villager, the smoke, the sun beams and the small animals of the air, with a repaint
 * between those parts.
 */
export async function buildLifeAndAtmosphere(
  yieldFrame: () => Promise<void>,
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  chimney1Top: THREE.Vector3,
  chimney2Top: THREE.Vector3,
  _getBridgeDeckY: (wx: number, wz: number) => number | null,
  track: Track,
  variant: SceneVariant = 'classic',
  customSmokePlumes?: SmokePlumeConfig[],
  villagerSeat?: THREE.Object3D
): Promise<LifeSystem> {
  // Dev: a save to this file builds the section again in place (dev/hotSection.ts). The walk grid
  // follows: the chair and the villager stand in it, and the new flock gets its grid from it. The
  // materials patch their shaders here (sheep, head, fabric), so the new ones get programs of their own.
  const section = import.meta.hot ? hotSection<typeof import('./index')>('life', track, true) : undefined;
  const sculpts = import.meta.hot ? keepSculpts() : undefined;
  const parts = [textures, variant, chimney1Top, chimney2Top, customSmokePlumes, villagerSeat] as const;
  const steps = buildLifeSection(section ? section.track : track, sculpts ? sculpts.take : takeSculpt, ...parts);
  let r = steps.next();
  for (; !r.done; r = steps.next()) await yieldFrame();
  let own = r.value;
  scene.add(own.root);
  if (!import.meta.hot) return own;

  // buildScene holds this object: a rebuild puts the new section behind it.
  let night = 0;
  const system: LifeSystem = {
    update: (time, dt) => own.update(time, dt),
    setNight: (nightE) => {
      night = nightE;
      own.setNight(nightE);
    },
    // A new flock gets no grid in the switch: the old grid holds the old flock's bodies. It grazes in
    // place until the walk grid made after the switch reaches it here.
    attachWalkGrid: (grid) => own.attachWalkGrid(grid),
  };
  const hot = import.meta.hot;
  // The train's engineer (steamTrain.ts) was built at load from this module's functions (see its accept).
  const engineerAtLoad: unknown = hot.data.engineerReads;
  section!.built(own.root, async (mod, t) => {
    const next = await sliced(mod.buildLifeSection(t, sculpts!.again, ...parts));
    if (variant === 'train' && hot.data.engineerReads !== engineerAtLoad) return { root: next.root, reload: 'life: the train engineer changed' };
    return {
      root: next.root,
      apply() {
        next.setNight(night);
        own = next;
      },
    };
  });
  return system;
}

/**
 * Dev: the load takes each sculpt from the workers and keeps a copy; a rebuild takes copies of
 * those. A worker sculpt can be taken once (sculptBake.ts), and one made on the main thread holds a
 * task for up to ~290 ms (the sheep, desktop, sculptJobs.ts). The sculpts are lifeSculpt.ts's, and a
 * change there reloads (sculptJobs.ts imports it and does not accept), so the copies stay current.
 */
function keepSculpts(): { take: Sculpt; again: Sculpt } {
  const kept = new Map<string, THREE.BufferGeometry>();
  return {
    take: (job) => {
      const geo = takeSculpt(job);
      kept.set(sculptJobKey(job), geo.clone());
      return geo;
    },
    // A sculpt the load did not take (new in the edit) is made here, in one task.
    again: (job) => kept.get(sculptJobKey(job))?.clone() ?? takeSculpt(job),
  };
}

/** What this module builds, under one root: the section that a save to this file builds again (dev). */
export function* buildLifeSection(
  track: Track,
  sculpt: Sculpt,
  textures: ProceduralTextureSet,
  variant: SceneVariant,
  chimney1Top: THREE.Vector3,
  chimney2Top: THREE.Vector3,
  customSmokePlumes: SmokePlumeConfig[] | undefined,
  villagerSeat: THREE.Object3D | undefined
): Generator<void, LifeSystem & { root: THREE.Group }, void> {
  // The root stays at the origin: the chair on a given seat takes the seat's world place.
  const root = new THREE.Group();
  root.name = 'life';
  const sheep = buildSheepFlock(root, track, sculpt, textures, variant);

  yield;
  const villager = buildSeatedVillager(root, track, sculpt, textures, variant, villagerSeat);

  yield;
  const smoke = buildChimneySmoke(root, track, variant, chimney1Top, chimney2Top, customSmokePlumes, villager.pipeSmokeOrigin);

  yield;
  const beams = buildSunBeams(root, track);

  yield;
  const birds = buildBirds(root, track);

  yield;
  const butterflies = buildButterflies(root, track, birds.timeUniform);

  yield;
  const dragonflies = buildDragonflies(root, track, birds.timeUniform);

  return {
    root,
    attachWalkGrid: sheep.attachWalkGrid,
    setNight: (nightE: number) => {
      villager.setNight(nightE);
      beams.uniforms.uNight.value = nightE;
    },
    update: (time: number, dt: number) => {
      // Never step backwards or by a hitch: the sheep springs are only stable for 0 <= dt.
      sheep.update(time, Math.max(0, Math.min(dt, 0.1)));
      villager.update(time);
      birds.update(time);
      butterflies.update(time);
      dragonflies.update(time);
      smoke.uniforms.uTime.value = time;
      beams.uniforms.uTime.value = time;
    },
  };
}

if (import.meta.hot) {
  // Dev (docs/plan.md 13b): a save to this file rebuilds its section in the running page
  // (dev/hotSection.ts). The wiring runs once, at load: a change to it reloads the page, found by
  // comparing its source, as text, with the new module's. The train's engineer (steamTrain.ts) is
  // built at load from the functions in engineerReads (his own and what they call): the train
  // scene reloads when they change (the wiring's rebuild checks); the other scenes do not show him.
  const loadReads = String(buildLifeAndAtmosphere);
  const hot = import.meta.hot;
  // hot.data outlives the module: the new module writes its reads here before Vite calls the old one's accept.
  hot.data.loadReads = loadReads;
  hot.data.engineerReads = [
    buildTrainEngineerGrandfather,
    createGrandfatherFabricMaterials,
    applyObjectTriplanarFabric,
    enhanceGrandfatherHeadMaterial,
    addGrandfatherEyesAndSpectacles,
    createGrandfatherEyeTexture,
    addGrandfatherBootsAndBelt,
  ].join('\n');
  // Written out in full: Vite finds a module that accepts itself by this text.
  import.meta.hot.accept((next) => {
    const same = hot.data.loadReads === loadReads;
    void import('../../dev/hotSection').then((s) => s.updateSection('life', next, same, (why) => hot.invalidate(why)));
  });
}
