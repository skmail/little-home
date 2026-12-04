// Time of each texture-worker part, alone and all three at once (as the loader runs them).
// Use: node scratch/perf/tex_parts.mjs <dist>
import fs from 'node:fs';
import path from 'node:path';
import { launch, openCase } from './lib.mjs';
const dist = path.resolve(process.argv[2]);
const wk = fs.readdirSync(path.join(dist, 'assets')).find((f) => f.startsWith('textureWorker-'));
const { browser } = await launch();
try {
  const { page } = await openCase(browser, dist, 'classic-orbit');
  const res = await page.evaluate(async ([url, partList]) => {
    const run = (part) => new Promise((resolve) => {
      const t0 = performance.now();
      const w = new Worker(url, { type: 'module' });
      const steps = [];
      w.onmessage = (e) => {
        if (e.data.type === 'progress') steps.push(`${Math.round(performance.now() - t0)} ${e.data.label}`);
        if (e.data.type === 'done' || e.data.type === 'error') { w.terminate(); window.__STEPS__ = window.__STEPS__ || {}; window.__STEPS__[part] = steps; resolve(performance.now() - t0); }
      };
      w.postMessage({ type: 'start', part });
    });
    const out = {};
    for (const p of partList.split(',')) out[p] = await run(p);
    const t0 = performance.now();
    const all = await Promise.all(partList.split(',').map(run));
    out.together = performance.now() - t0;
    out.togetherEach = all;
    out.steps = window.__STEPS__;
    return out;
  }, [`/assets/${wk}`, process.env.PARTS || 'masonry,nature,pbr']);
  console.log(JSON.stringify(res, (k, v) => (typeof v === 'number' ? Math.round(v) : v)));
} finally { await browser.close(); }
