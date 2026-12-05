import * as THREE from 'three';
import type { SculptJob } from '../sculptJobs';

export type Track = <T extends { dispose: () => void }>(obj: T) => T;

/** Where a build of the section takes its sculpts from. */
export type Sculpt = (job: SculptJob) => THREE.BufferGeometry;

export const detRand = (n: number) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};


/** A value that eases toward a target, with its speed. */
export interface Spring {
  x: number;
  v: number;
}

/** One implicit step of h seconds of a critically damped spring of rate w: stable for any h >= 0. */
export function springStep(s: Spring, target: number, w: number, h: number) {
  const f = 1 + 2 * h * w;
  const hoo = h * w * w;
  const hhoo = h * hoo;
  const inv = 1 / (f + hhoo);
  const next = (f * s.x + h * s.v + hhoo * target) * inv;
  s.v = (s.v + hoo * (target - s.x)) * inv;
  s.x = next;
}
