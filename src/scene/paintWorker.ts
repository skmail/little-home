import { runPaintJob, type PaintJob } from './paintJobs';

export interface PaintResult {
  type: PaintJob['type'];
  images: Array<{ width: number; height: number; pixels: Uint8ClampedArray }>;
}

// One message per finished painting, its pixels transferred (zero copy).
self.onmessage = (e: MessageEvent<PaintJob[]>) => {
  for (const job of e.data) {
    const images = runPaintJob(job).map((c) => ({ width: c.width, height: c.height, pixels: c.pixels! }));
    const res: PaintResult = { type: job.type, images };
    (self as unknown as Worker).postMessage(res, images.map((i) => i.pixels.buffer));
  }
};
