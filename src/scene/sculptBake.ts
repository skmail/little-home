import * as THREE from 'three';
import { runSculptJob, sculptJobKey, type SculptJob } from './sculptJobs';
import type { SculptResult } from './sculptWorker';

/**
 * Builds the scene's SDF sculpts in workers while the texture workers run, so the build takes
 * finished meshes instead of freezing the page. The workers pull jobs from one queue, heaviest first,
 * so they finish close together: one worker took 755 ms for classic's ten sculpts and was the last to
 * finish before the build could start. Two end within the texture workers' time; a third saved no
 * load time, only added a thread (desktop, measured 2026-12-04). Any sculpt
 * a worker did not deliver (no Worker, a worker error) is built on the main thread by takeSculpt, so
 * the scene is the same either way.
 */
const SCULPT_WORKERS = 2;
const baked = new Map<string, THREE.BufferGeometry>();
let ready: Promise<void> = Promise.resolve();

export function startSculptBake(jobs: SculptJob[]): void {
  if (jobs.length === 0 || typeof Worker === 'undefined') return;
  const queue = [...jobs];
  const pool = Array.from({ length: Math.min(SCULPT_WORKERS, jobs.length) }, () => drainInWorker(queue));
  ready = Promise.all(pool).then(() => undefined);
}

/** One worker takes the next queued job each time it delivers one, until the queue is empty. */
function drainInWorker(queue: SculptJob[]): Promise<void> {
  return new Promise<void>((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./sculptWorker.ts', import.meta.url), { type: 'module' });
    } catch {
      resolve();
      return;
    }
    const next = () => {
      const job = queue.shift();
      if (!job) {
        worker.terminate();
        resolve();
        return;
      }
      worker.postMessage([job]);
    };
    worker.onmessage = (e: MessageEvent<SculptResult>) => {
      const r = e.data;
      const geo = new THREE.BufferGeometry();
      for (const a of r.attributes) geo.setAttribute(a.name, new THREE.BufferAttribute(a.array, a.itemSize));
      geo.setIndex(new THREE.BufferAttribute(r.index, 1));
      baked.set(r.key, geo);
      next();
    };
    const fail = () => {
      worker.terminate();
      resolve();
    };
    worker.onerror = fail;
    worker.onmessageerror = fail;
    next();
  });
}

/** Resolves when the workers have delivered every sculpt, or have failed. */
export function sculptsReady(): Promise<void> {
  return ready;
}

/** The baked geometry for `job` (ownership passes to the caller), or one built here and now. */
export function takeSculpt(job: SculptJob): THREE.BufferGeometry {
  const key = sculptJobKey(job);
  const geo = baked.get(key);
  if (geo) {
    if (import.meta.hot) return geo.clone();
    baked.delete(key);
    return geo;
  }
  const fresh = runSculptJob(job);
  if (import.meta.hot) baked.set(key, fresh.clone());
  return fresh;
}

/** Dev HMR helper: caches cloned sculpt geometries taken at load so hot-reloaded sections reuse them instantly. */
export function keepSculpts(): { take: typeof takeSculpt; again: typeof takeSculpt } {
  const kept = new Map<string, THREE.BufferGeometry>();
  return {
    take: (job) => {
      const geo = takeSculpt(job);
      kept.set(sculptJobKey(job), geo.clone());
      return geo;
    },
    again: (job) => kept.get(sculptJobKey(job))?.clone() ?? takeSculpt(job),
  };
}
