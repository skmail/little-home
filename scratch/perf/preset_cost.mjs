// GPU ms per frame at each orbit camera preset (main.ts CAMERA_PRESETS, copied here), so close-ups
// that fill the screen with one costly effect show. Use: node scratch/perf/preset_cost.mjs <dist> [scene=classic] [distB]
//   distB: A/B at each preset, interleaved.
import path from 'node:path';
import { launch, openCase, measure } from './lib.mjs';
const [distA, scene = 'classic', distB] = process.argv.slice(2);
const P = {
  classic: [[-0.2, 4.4, 2.8, -2.4, 1.8, -1.8, 'village'], [4.8, 20.6, 33.5, 0.3, 1.0, 1.2, 'plate'], [2.8, 5.2, 2.2, 6.2, 2.3, -2.0, 'castle'], [1.8, 2.8, 6.2, 1.6, 1.1, 1.5, 'river']],
  modern: [[2.2, 6.4, 10.6, -2.7, 2.2, -0.1, 'house'], [4.8, 20.6, 33.5, 0.3, 1.0, 1.2, 'plate'], [2.8, 6.2, 12.2, 6.4, 3.6, 0.2, 'rocket'], [1.8, 2.8, 6.2, 1.6, 1.1, 1.5, 'river']],
  train: [[-2.8, 6.4, 9.8, 1.1, 3.4, 1.1, 'train'], [0.4, 18.5, 31.0, 0.0, 1.0, 0.0, 'plate'], [10.8, 5.2, 8.8, 6.4, 2.4, -0.7, 'mountain'], [1.5, 3.4, 11.4, 0.8, 1.6, 3.6, 'trestle']],
}[scene];
const caseName = `${scene}-orbit`;
const { browser, gpuNs } = await launch();
try {
  const pages = [];
  for (const d of [distA, distB].filter(Boolean)) pages.push((await openCase(browser, path.resolve(d), caseName)).page);
  for (const p of P) {
    const res = pages.map(() => []);
    for (let r = 0; r < 3; r++) for (let k = 0; k < pages.length; k++) {
      await pages[k].evaluate((p) => { window.__PROBE_CAM__ = [p[0], p[1], p[2], p[3], p[4], p[5], window.__CAMERA__.fov]; }, p);
      res[k].push((await measure(pages[k], gpuNs, 30)).gpu);
    }
    const med = res.map((a) => a.sort((x, y) => x - y)[1]);
    console.log(`${p[6].padEnd(9)} ${med.map((m, k) => `${k ? 'B' : 'A'} ${m.toFixed(2)}`).join('  ')} ms gpu`);
  }
} finally { await browser.close(); }
