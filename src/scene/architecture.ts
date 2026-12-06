// Architecture section orchestrator: composes per-structure builders and wires dev hot-section swaps.
import * as THREE from 'three';
import type { WaterMaterial } from './water';
import type { ParticleField } from './particles';
import type { ProceduralTextureSet } from './textures';
import type { SceneVariant } from './params';
import { wants } from '../solo';
import { splitTwoPassTransparent } from './transparentTwoPass';
import { hotSection, recordSplashes, sliced, type SplashSink } from '../dev/hotSection';
import { createCrossedLeafGeo } from './architecture/leafGeo';
import { mergeStaticMeshesByMaterial } from './architecture/mergeStatic';
import { createArchContext, flushBatchedTrim } from './architecture/materials';
import { buildWatermillAndRace } from './architecture/watermill';
import { buildStoneBridge } from './architecture/stoneBridge';
import type { SceneDefinition } from './scenes';

export { createCrossedLeafGeo };

type ClassicBuildingsMod = typeof import('./architecture/classicBuildings');

export interface SmokePlumeConfig {
  origin: THREE.Vector3;
  count: number;
  maxH: number;
  driftX: number;
  driftZ: number;
  baseRadius: number;
  maxOpacity: number;
  seedBase: number;
}

export interface ArchitectureRefs {
  chimney1Top: THREE.Vector3;
  chimney2Top: THREE.Vector3;
  smokePlumes?: SmokePlumeConfig[];
  /** Modern scene: where the seated villager goes (the rocket's viewing balcony). */
  villagerSeat?: THREE.Object3D;
  update: (time: number, dt: number) => void;
  setNight: (nightE: number) => void;
  getBridgeDeckY: (wx: number, wz: number) => number | null;
}

/** What this module builds itself, under one root: the section that a save to this file builds again (dev). */
interface ArchitectureSection {
  root: THREE.Group;
  waterwheel: THREE.Object3D;
  chimney1Top: THREE.Vector3;
  chimney2Top: THREE.Vector3;
  getBridgeDeckY: (wx: number, wz: number) => number | null;
  setNight: (nightE: number) => void;
  update: (time: number, dt: number) => void;
}

function emptyArchitectureSection(): ArchitectureSection {
  return {
    root: new THREE.Group(),
    waterwheel: new THREE.Object3D(),
    chimney1Top: new THREE.Vector3(),
    chimney2Top: new THREE.Vector3(),
    getBridgeDeckY: () => null,
    setNight: () => {},
    update: () => {},
  };
}

/**
 * Builds the architecture section and kept scene structures, yielding between stages so the loader repaints.
 */
export async function buildArchitectureAsync(
  yieldFrame: () => Promise<void>,
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  water: WaterMaterial,
  particles: ParticleField,
  variant: SceneVariant = 'classic',
  sceneDef?: SceneDefinition
): Promise<ArchitectureRefs> {
  // Dynamically load classic cottages + castle only for the classic scene (code-split in production).
  const classicMod = variant === 'classic' && wants('architecture')
    ? await import('./architecture/classicBuildings')
    : undefined;
  const steps = buildArchitectureSteps(scene, textures, track, water, particles, variant, sceneDef, classicMod);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
    await yieldFrame();
  }
}

/** The architecture build as stages: each `yield` is a point where the async build may repaint. */
function* buildArchitectureSteps(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  water: WaterMaterial,
  particles: ParticleField,
  variant: SceneVariant = 'classic',
  sceneDef?: SceneDefinition,
  classicMod?: ClassicBuildingsMod
): Generator<void, ArchitectureRefs, void> {
  const ownWanted = wants('architecture');
  const section = import.meta.hot && ownWanted ? hotSection<typeof import('./architecture')>('architecture', track, true) : undefined;
  const splashes: unknown[][] = [];
  let own = ownWanted
    ? yield* buildArchitectureSection(
        textures,
        section ? section.track : track,
        water,
        import.meta.hot ? recordSplashes(splashes, particles) : particles,
        variant,
        classicMod
      )
    : emptyArchitectureSection();
  if (ownWanted) scene.add(own.root);
  const kept = sceneDef
    ? yield* sceneDef.buildKeptStructures(scene, textures, track, water, particles)
    : { smokePlumes: undefined, villagerSeat: undefined, setNight: () => {}, update: () => {} };
  let night = 0;
  const refs: ArchitectureRefs = {
    chimney1Top: own.chimney1Top,
    chimney2Top: own.chimney2Top,
    smokePlumes: ownWanted ? kept.smokePlumes : (kept.smokePlumes ?? []),
    villagerSeat: kept.villagerSeat,
    getBridgeDeckY: own.getBridgeDeckY,
    setNight: (nightE: number) => {
      night = nightE;
      own.setNight(nightE);
      kept.setNight(nightE);
    },
    update: (time: number, dt: number) => {
      own.update(time, dt);
      kept.update(time, dt);
    },
  };
  if (import.meta.hot && section) {
    const loadReads = (s: ArchitectureSection, sp: unknown[][]) => JSON.stringify([s.chimney1Top, s.chimney2Top, sp]);
    const atLoad = loadReads(own, splashes);
    section.built(own.root, async (mod, t) => {
      const sp: unknown[][] = [];
      const nextClassic = variant === 'classic' ? await import('./architecture/classicBuildings') : undefined;
      const next = await sliced(mod.buildArchitectureSection(textures, t, water, recordSplashes(sp), variant, nextClassic));
      if (loadReads(next, sp) !== atLoad) return { root: next.root, reload: 'architecture: a chimney top or a mill splash moved' };
      splitTwoPassTransparent(next.root, t);
      return {
        root: next.root,
        apply() {
          next.waterwheel.rotation.x = own.waterwheel.rotation.x;
          next.setNight(night);
          own = next;
          refs.getBridgeDeckY = next.getBridgeDeckY;
        },
      };
    });
  }
  return refs;
}

/** The cottages, the mill and its water, the yard, the bridge and the castle (the brook in the other scenes). */
export function* buildArchitectureSection(
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  water: WaterMaterial,
  particles: SplashSink,
  variant: SceneVariant,
  classicMod?: ClassicBuildingsMod
): Generator<void, ArchitectureSection, void> {
  const isNonClassic = variant !== 'classic';
  const root = new THREE.Group();
  root.name = 'architecture';

  const ctx = createArchContext(textures, track, water);

  let mainHouse: THREE.Group | null = null;
  let frontHouse: THREE.Group | null = null;
  let chimney1Top = new THREE.Vector3();
  let chimney2Top = new THREE.Vector3();

  if (!isNonClassic && classicMod) {
    yield;
    const main = yield* classicMod.buildMainCottage(ctx);
    mainHouse = main.group;
    chimney1Top = main.chimneyTop;
    root.add(mainHouse);

    yield;
    const front = classicMod.buildFrontCottage(ctx, root);
    frontHouse = front.group;
    chimney2Top = front.chimneyTop;

    yield;
  }

  const wm = buildWatermillAndRace(ctx, root, particles, isNonClassic);
  yield;

  const br = buildStoneBridge(ctx);
  root.add(br.group);

  let castleRef: THREE.Group | null = null;
  if (!isNonClassic && classicMod) {
    yield;
    castleRef = yield* classicMod.buildRuinedCastle(ctx, root);
  }

  yield;

  mergeStaticMeshesByMaterial(br.group, track);
  if (!isNonClassic) {
    if (mainHouse) mergeStaticMeshesByMaterial(mainHouse, track);
    if (frontHouse) mergeStaticMeshesByMaterial(frontHouse, track);
    mergeStaticMeshesByMaterial(wm.wheelGroup, track);
    if (wm.mill) {
      const millExcl = new Set<THREE.Object3D>([wm.wheelGroup]);
      if (wm.flumeWater) millExcl.add(wm.flumeWater);
      if (wm.pourMesh) millExcl.add(wm.pourMesh);
      mergeStaticMeshesByMaterial(wm.mill, track, millExcl);
    }
    if (castleRef) mergeStaticMeshesByMaterial(castleRef, track);
    flushBatchedTrim(ctx, root);
  }

  let nightAmt = 0;

  return {
    root,
    waterwheel: wm.wheelGroup,
    chimney1Top,
    chimney2Top,
    getBridgeDeckY: br.getBridgeDeckY,
    setNight: (nightE: number) => {
      nightAmt = nightE;
      ctx.windowGlowUniforms.uNight.value = nightE;
    },
    update: (time: number, dt: number) => {
      if (!isNonClassic) {
        wm.wheelGroup.rotation.x -= dt * 1.15;
        ctx.windowGlowUniforms.uTime.value = time;
        if (wm.villageGlow) {
          const baseGlow = wm.hearth.intensity + nightAmt * wm.hearth.night.intensity;
          wm.villageGlow.intensity = baseGlow * (1.0 + Math.sin(time * 2.2) * 0.025 + Math.cos(time * 3.5) * 0.012);
          wm.villageGlow.distance = wm.hearth.distance + nightAmt * wm.hearth.night.distance;
        }
      }
    },
  };
}

if (import.meta.hot) {
  const loadReads = JSON.stringify(
    [buildArchitectureAsync, buildArchitectureSteps, createCrossedLeafGeo].map(String)
  );
  const hot = import.meta.hot;
  hot.data.loadReads = loadReads;
  import.meta.hot.accept((next) => {
    const same = hot.data.loadReads === loadReads;
    void import('../dev/hotSection').then((s) => s.updateSection('architecture', next, same, (why) => hot.invalidate(why)));
  });
}
