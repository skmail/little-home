import { PaintCanvas } from './paintCanvas';
import { runPaintJob, type PaintJob } from './paintJobs';
import type { PaintResult } from './paintWorker';

/**
 * Paints the scene's procedural maps in workers while the texture workers run, so "Carving river,
 * bridge & modern structures" takes finished pixels instead of freezing the page (modern: 1.5 s on
 * the desktop, measured 2026-12-04). A painting the worker did not deliver (no Worker, a worker
 * error) is painted on the main thread by takePaint, so the scene is the same either way.
 */
const baked = new Map<PaintJob['type'], PaintCanvas[]>();
let ready: Promise<void> = Promise.resolve();

/** Three workers pulling from one queue, heaviest first: modern's ~1.25 s of painting, of which the
 * rocket hull is ~0.8 s in two halves, ends in ~0.5 s (measured 2026-12-04). A pulled job goes to
 * whichever worker is free, so a slow job does not hold back the jobs dealt after it. */
const PAINT_WORKERS = 3;

export function startPaintBake(jobs: PaintJob[]): void {
  if (jobs.length === 0 || typeof Worker === 'undefined') return;
  const queue = [...jobs];
  const pool = Array.from({ length: Math.min(PAINT_WORKERS, jobs.length) }, () => drainInWorker(queue));
  ready = Promise.all(pool).then(() => undefined);
}

/** One worker takes the next queued job each time it delivers one, until the queue is empty. */
function drainInWorker(queue: PaintJob[]): Promise<void> {
  return new Promise<void>((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./paintWorker.ts', import.meta.url), { type: 'module' });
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
    worker.onmessage = (e: MessageEvent<PaintResult>) => {
      baked.set(e.data.type, e.data.images.map((i) => PaintCanvas.from(i.width, i.height, i.pixels)));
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

/** Resolves when the workers have delivered every painting, or have failed. */
export function paintsReady(): Promise<void> {
  return ready;
}

/** The baked pixels for `job` (ownership passes to the caller), or ones painted here and now. */
export function takePaint(job: PaintJob): PaintCanvas[] {
  const pixels = baked.get(job.type);
  if (pixels) {
    // Dev: keep baked canvases cached so hot-reloaded sections don't re-paint on the main thread.
    if (!import.meta.hot) baked.delete(job.type);
    return pixels;
  }
  const fresh = runPaintJob(job);
  if (import.meta.hot) baked.set(job.type, fresh);
  return fresh;
}
