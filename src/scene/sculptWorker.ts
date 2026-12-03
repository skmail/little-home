import { runSculptJob, sculptJobKey, type SculptJob } from './sculptJobs';

export interface SculptResult {
  key: string;
  position: Float32Array;
  normal: Float32Array;
  color: Float32Array;
  index: Uint16Array | Uint32Array;
}

// One message per finished sculpt, its arrays transferred (zero copy).
self.onmessage = (e: MessageEvent<SculptJob[]>) => {
  for (const job of e.data) {
    const geo = runSculptJob(job);
    const res: SculptResult = {
      key: sculptJobKey(job),
      position: geo.getAttribute('position').array as Float32Array,
      normal: geo.getAttribute('normal').array as Float32Array,
      color: geo.getAttribute('color').array as Float32Array,
      index: geo.index!.array as Uint16Array | Uint32Array,
    };
    (self as unknown as Worker).postMessage(res, [res.position.buffer, res.normal.buffer, res.color.buffer, res.index.buffer]);
  }
};
