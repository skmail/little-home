// Time of each paint job, one at a time, in the built paint worker (desktop probe page).
// Use: node scratch/perf/paint_job_times.mjs <dist>
import fs from 'node:fs';
import path from 'node:path';
import { launch, openCase } from './lib.mjs';
const dist = path.resolve(process.argv[2]);
const workerFile = fs.readdirSync(path.join(dist, 'assets')).find((f) => f.startsWith('paintWorker'));
const { browser } = await launch();
try {
  const { page } = await openCase(browser, dist, 'modern-orbit');
  const jobs = ['rocketHull', 'rocketFins', 'hatchSteel', 'boardConcrete', 'weatherStreak', 'warmOakInterior', 'interiorWall'];
  console.log(await page.evaluate(async ({ url, jobs }) => {
    const w = new Worker(url, { type: 'module' });
    const out = [];
    for (const type of jobs) {
      const t0 = performance.now();
      await new Promise((r) => { w.onmessage = r; w.postMessage([{ type }]); });
      out.push(`${type} ${(performance.now() - t0).toFixed(0)} ms`);
    }
    w.terminate();
    return out.join('\n');
  }, { url: `/assets/${workerFile}`, jobs }));
} finally { await browser.close(); }
