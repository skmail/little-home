import type * as THREE from 'three';
import type { SceneVariant } from './params';
import { buildHenGeometry, buildRabbitGeometry, HEN_SEED, RABBIT_SEED, type HenSpec } from './farmyardSculpt';
import {
  buildSculptedCapGeometry,
  buildSculptedCushionGeometry,
  buildSculptedEngineerUpperBodyGeometry,
  buildSculptedHeadGeometry,
  buildSculptedLowerBodyGeometry,
  buildSculptedSheepGeometry,
} from './lifeSculpt';
import { buildTerrainLipGeometry, buildTerrainSkirtGeometry, buildTerrainTopGeometry, setTerrainVariant } from './terrain';
import { masterTunnelFrames } from './trainTrack';
import { buildMountainRockGeometry } from './trainMountainRock';

/**
 * SDF sculpts that can be built off the main thread. A job is plain data (it crosses to the worker);
 * runSculptJob builds the same geometry on either thread, so the main thread can fall back to it.
 */
export type SculptJob =
  | { type: 'hen'; spec: HenSpec }
  | { type: 'rabbit'; seed: number }
  | { type: 'sheep'; headTilt: number; headTurn: number; seed: number }
  | { type: 'grandfatherHead' }
  | { type: 'grandfatherCap' }
  | { type: 'engineerLowerBody' }
  | { type: 'engineerUpperBody' }
  | { type: 'chairCushion' }
  | { type: 'terrainTop' | 'terrainSkirt' | 'terrainLip'; variant: SceneVariant }
  | { type: 'trainMountainRock' };

/** The flock's one sheep sculpt (all instances share it). */
export const SHEEP_SCULPT: SculptJob = { type: 'sheep', headTilt: 0.22, headTurn: 0.04, seed: 212 };

export function sculptJobKey(job: SculptJob): string {
  switch (job.type) {
    case 'hen': return `hen:${job.spec.kind}:${job.spec.seed}`;
    case 'rabbit': return `rabbit:${job.seed}`;
    case 'sheep': return `sheep:${job.headTilt}:${job.headTurn}:${job.seed}`;
    default: return job.type;
  }
}

export function runSculptJob(job: SculptJob): THREE.BufferGeometry {
  switch (job.type) {
    case 'hen': return buildHenGeometry(job.spec);
    case 'rabbit': return buildRabbitGeometry(job.seed);
    case 'sheep': return buildSculptedSheepGeometry(job.headTilt, job.headTurn, job.seed);
    case 'grandfatherHead': return buildSculptedHeadGeometry();
    case 'grandfatherCap': return buildSculptedCapGeometry();
    case 'engineerLowerBody': return buildSculptedLowerBodyGeometry();
    case 'engineerUpperBody': return buildSculptedEngineerUpperBodyGeometry();
    case 'chairCushion': return buildSculptedCushionGeometry();
    case 'terrainTop':
      setTerrainVariant(job.variant);
      return buildTerrainTopGeometry();
    case 'terrainSkirt':
      setTerrainVariant(job.variant);
      return buildTerrainSkirtGeometry();
    case 'terrainLip':
      setTerrainVariant(job.variant);
      return buildTerrainLipGeometry();
    case 'trainMountainRock':
      return buildMountainRockGeometry(masterTunnelFrames());
  }
}

/**
 * The sculpts a scene variant builds, heaviest first (the workers pull them in this order, so the
 * long ones start first; desktop ms, measured 2026-12-04, in brackets). The build waits for all of
 * them before it starts. Classic and modern seat the grandfather in his rocking chair by the flock;
 * the train puts him in the cab and shows no flock (life.ts gives it no sheep mesh); the farmyard is
 * classic only (see buildScene.ts).
 */
export function sculptJobsForVariant(variant: SceneVariant): SculptJob[] {
  const terrainTop: SculptJob = { type: 'terrainTop', variant }; // 70
  const terrainSkirt: SculptJob = { type: 'terrainSkirt', variant }; // 29
  const terrainLip: SculptJob = { type: 'terrainLip', variant }; // 25
  const head: SculptJob = { type: 'grandfatherHead' }; // 137
  const cap: SculptJob = { type: 'grandfatherCap' }; // 28
  if (variant === 'train') {
    return [
      head,
      { type: 'trainMountainRock' }, // 105
      { type: 'engineerUpperBody' }, // 90
      terrainTop,
      { type: 'engineerLowerBody' }, // 52
      terrainSkirt,
      cap,
      terrainLip,
    ];
  }
  if (variant === 'classic') {
    return [
      SHEEP_SCULPT, // 289
      head,
      { type: 'hen', spec: { kind: 'russet', seed: HEN_SEED.russet } }, // 136
      { type: 'hen', spec: { kind: 'cream', seed: HEN_SEED.cream } }, // 115
      { type: 'rabbit', seed: RABBIT_SEED }, // 102
      terrainTop,
      terrainSkirt,
      cap,
      terrainLip,
      { type: 'chairCushion' }, // 23
    ];
  }
  return [SHEEP_SCULPT, head, terrainTop, terrainSkirt, cap, terrainLip, { type: 'chairCushion' }];
}
