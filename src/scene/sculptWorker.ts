import { runSculptJob, sculptJobKey, type SculptJob } from './sculptJobs';

export interface SculptResult {
  key: string;
  attributes: Array<{ name: string; array: Float32Array; itemSize: number }>;
  index: Uint16Array | Uint32Array;
}

// One message per finished sculpt, its arrays transferred (zero copy).
self.onmessage = (e: MessageEvent<SculptJob[]>) => {
  for (const job of e.data) {
    const geo = runSculptJob(job);
    const attributes: SculptResult['attributes'] = [];
    for (const name of Object.keys(geo.attributes)) {
      const a = geo.getAttribute(name);
      attributes.push({ name, array: a.array as Float32Array, itemSize: a.itemSize });
    }
    const res: SculptResult = { key: sculptJobKey(job), attributes, index: geo.index!.array as Uint16Array | Uint32Array };
    (self as unknown as Worker).postMessage(res, [...attributes.map((a) => a.array.buffer), res.index.buffer]);
  }
};
