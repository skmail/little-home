// Time of each sculpt job in the sculpt worker (one job per worker run, serial), and of the whole
// variant list in one worker. Use: node scratch/perf/sculpt_jobs_time.mjs <dist> <classic|modern|train>
import fs from 'node:fs';
import path from 'node:path';
import { launch, openCase } from './lib.mjs';
const dist = path.resolve(process.argv[2]);
const variant = process.argv[3] || 'classic';
const wk = fs.readdirSync(path.join(dist, 'assets')).find((f) => f.startsWith('sculptWorker-'));
const terrain = ['terrainTop', 'terrainSkirt', 'terrainLip'].map((type) => ({ type, variant }));
const sheep = { type: 'sheep', headTilt: 0.22, headTurn: 0.04, seed: 212 };
const jobs = variant === 'train'
  ? [...terrain, { type: 'trainMountainRock' }, sheep, { type: 'engineerUpperBody' }, { type: 'grandfatherHead' }, { type: 'engineerLowerBody' }, { type: 'grandfatherCap' }]
  : [...terrain, sheep, { type: 'grandfatherHead' }, { type: 'chairCushion' }, { type: 'grandfatherCap' },
     ...(variant === 'classic' ? [{ type: 'hen', spec: { kind: 'russet', seed: 41 } }, { type: 'hen', spec: { kind: 'cream', seed: 73 } }, { type: 'rabbit', seed: 57 }] : [])];
const { browser } = await launch();
try {
  const { page } = await openCase(browser, dist, 'classic-orbit');
  const res = await page.evaluate(async ([url, jobs]) => {
    const run = (list) => new Promise((resolve) => {
      const t0 = performance.now();
      const w = new Worker(url, { type: 'module' });
      let left = list.length;
      w.onmessage = () => { if (--left === 0) { w.terminate(); resolve(performance.now() - t0); } };
      w.postMessage(list);
    });
    const each = [];
    for (const j of jobs) each.push([j.type, Math.round(await run([j]))]);
    const all = Math.round(await run(jobs));
    return { each, all };
  }, [`/assets/${wk}`, jobs]);
  console.log(variant, 'all in one worker', res.all, 'ms');
  for (const [t, ms] of res.each) console.log(`  ${String(ms).padStart(4)} ms  ${t}`);
} finally { await browser.close(); }
