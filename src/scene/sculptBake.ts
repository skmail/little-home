import * as THREE from 'three';
import { runSculptJob, sculptJobKey, type SculptJob } from './sculptJobs';
import type { SculptResult } from './sculptWorker';

/**
 * Builds the scene's SDF sculpts in a worker while the texture worker runs, so "Sculpting sheep,
 * birds & cottage life" takes finished meshes instead of freezing the page (hen + rabbit: ~1 s on a
 * 4x throttled CPU). Any sculpt the worker did not deliver (no Worker, a worker error) is built on
 * the main thread by takeSculpt, so the scene is the same either way.
 */
const baked = new Map<string, THREE.BufferGeometry>();
let ready: Promise<void> = Promise.resolve();

export function startSculptBake(jobs: SculptJob[]): void {
  if (jobs.length === 0 || typeof Worker === 'undefined') return;
  ready = new Promise<void>((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./sculptWorker.ts', import.meta.url), { type: 'module' });
    } catch {
      resolve();
      return;
    }
    let left = jobs.length;
    const finish = () => {
      worker.terminate();
      resolve();
    };
    worker.onmessage = (e: MessageEvent<SculptResult>) => {
      const r = e.data;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(r.position, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(r.normal, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(r.color, 3));
      geo.setIndex(new THREE.BufferAttribute(r.index, 1));
      baked.set(r.key, geo);
      if (--left === 0) finish();
    };
    worker.onerror = finish;
    worker.onmessageerror = finish;
    worker.postMessage(jobs);
  });
}

/** Resolves when the worker has delivered every sculpt, or has failed. */
export function sculptsReady(): Promise<void> {
  return ready;
}

/** The baked geometry for `job` (ownership passes to the caller), or one built here and now. */
export function takeSculpt(job: SculptJob): THREE.BufferGeometry {
  const key = sculptJobKey(job);
  const geo = baked.get(key);
  if (geo) {
    baked.delete(key);
    return geo;
  }
  return runSculptJob(job);
}
