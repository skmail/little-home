import type * as THREE from 'three';
import type { SceneVariant } from './params';
import { buildHenGeometry, buildRabbitGeometry, HEN_SEED, RABBIT_SEED, type HenSpec } from './farmyardSculpt';

/**
 * SDF sculpts that can be built off the main thread. A job is plain data (it crosses to the worker);
 * runSculptJob builds the same geometry on either thread, so the main thread can fall back to it.
 */
export type SculptJob = { type: 'hen'; spec: HenSpec } | { type: 'rabbit'; seed: number };

export function sculptJobKey(job: SculptJob): string {
  return job.type === 'hen' ? `hen:${job.spec.kind}:${job.spec.seed}` : `rabbit:${job.seed}`;
}

export function runSculptJob(job: SculptJob): THREE.BufferGeometry {
  return job.type === 'hen' ? buildHenGeometry(job.spec) : buildRabbitGeometry(job.seed);
}

/** The sculpts a scene variant builds (the farmyard is classic only; see buildScene.ts). */
export function sculptJobsForVariant(variant: SceneVariant): SculptJob[] {
  if (variant !== 'classic') return [];
  return [
    { type: 'hen', spec: { kind: 'russet', seed: HEN_SEED.russet } },
    { type: 'hen', spec: { kind: 'cream', seed: HEN_SEED.cream } },
    { type: 'rabbit', seed: RABBIT_SEED },
  ];
}
