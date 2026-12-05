import * as THREE from 'three';
import type { SculptJob } from '../sculptJobs';

export type Track = <T extends { dispose: () => void }>(obj: T) => T;

/** Where a build of the section takes its sculpts from. */
export type Sculpt = (job: SculptJob) => THREE.BufferGeometry;

export const detRand = (n: number) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};
