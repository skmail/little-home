// 120 fps probe: cost of one whole live frame (update + shadows + all passes) at the Retina size.
// Use: node scratch/perf120.mjs [<distA> [<distB>]] [--only=classic-orbit,modern-orbit] [--drill] [--json=<file>]
//   no dist     builds the working tree first (scratch/perf/dist_now)
//   two dists   A/B, rounds interleaved
//   --only      cases from scratch/perf/lib.mjs (default: the orbit cases, day and night)
//   --drill     adds the diagnosis: one post pass off at a time, and a half-size viewport
// Columns: gpu = GPU ms per frame of the probe's own process (other apps do not change it; trust this),
// wall = ms per frame with a GPU sync (valid only when "GPU load" at the top is low).
// Target: 120 Hz = 8.33 ms wall. The GPU is shared with the compositor and other apps, so gpu must
// stay well below that.
import path from 'node:path';
import fs from 'node:fs';
import { CASES, FRAME_BUDGET_MS, buildDist, gpuLoad, launch, measure, openCase, quantile } from './perf/lib.mjs';

const args = process.argv.slice(2);
const flag = (name) => (args.find((a) => a.startsWith(`--${name}=`)) || '').slice(name.length + 3);
const distArgs = args.filter((a) => !a.startsWith('--'));
const dists = distArgs.length ? distArgs.map((d) => path.resolve(d)) : [buildDist()];
const keys = dists.map((_, i) => 'AB'[i]);
const only = flag('only').split(',').filter(Boolean);
const caseNames = only.length ? only : Object.keys(CASES).filter((n) => n.includes('orbit'));
const drill = args.includes('--drill');
const ROUNDS = 4;
const FRAMES = 60;

const load = await gpuLoad();
console.log(`GPU load before the probe: ${load.total} % (${load.rows.map((r) => `${r.name} ${r.pct}`).join(', ') || 'idle'})`);
if (load.total > 20) console.log('  -> the wall column is not valid in this run; read the gpu column');

const { browser, gpuNs } = await launch();
const out = { gpuLoadBefore: load, cases: {} };
const fmt = (n) => n.toFixed(2).padStart(6);
try {
  for (const name of caseNames) {
    out.cases[name] = {};
    const pages = [];
    // One page loads at a time: a page that builds while another holds the GPU takes about 3x longer.
    for (const dist of dists) pages.push(await openCase(browser, dist, name));
    const passCount = await pages[0].page.evaluate(() => window.__COMPOSER__.passes.length);

    const run = async (label, off = []) => {
      const acc = keys.map(() => ({ gpu: [], wall: [], last: null }));
      for (const p of pages) await p.page.evaluate((off) => { window.__COMPOSER__.passes.forEach((ps, i) => { ps.enabled = !off.includes(i); }); }, off);
      for (let r = 0; r < ROUNDS; r++) {
        const order = keys.map((_, i) => i);
        if (r % 2) order.reverse();
        for (const i of order) {
          const m = await measure(pages[i].page, gpuNs, FRAMES);
          acc[i].gpu.push(m.gpu);
          acc[i].wall.push(...m.times);
          acc[i].last = m;
        }
      }
      for (const p of pages) await p.page.evaluate(() => { window.__COMPOSER__.passes.forEach((ps) => { ps.enabled = true; }); });
      keys.forEach((k, i) => {
        const { times, gpu, ...info } = acc[i].last;
        const row = {
          gpu: +quantile(acc[i].gpu, 0.5).toFixed(2),
          gpuMin: +Math.min(...acc[i].gpu).toFixed(2),
          wallP50: +quantile(acc[i].wall, 0.5).toFixed(2),
          wallP95: +quantile(acc[i].wall, 0.95).toFixed(2),
          ...info,
        };
        (out.cases[name][k] ??= { genMs: pages[i].genMs })[label] = row;
        console.log(`  ${k} ${label.padEnd(13)} gpu ${fmt(row.gpu)} (min ${fmt(row.gpuMin)})  wall p50 ${fmt(row.wallP50)} p95 ${fmt(row.wallP95)}  ${row.buf.join('x')}  calls ${row.calls}  tris ${row.triangles}  programs ${row.programs}`);
      });
    };

    console.log(`\n${name}  (budget ${FRAME_BUDGET_MS.toFixed(2)} ms wall)`);
    await run('frame');
    if (drill) {
      // Pass order in main.ts: 0 scene + water backdrop, 1 depth lighting (AO/GI), 2 lens blur, 3 grade.
      if (passCount !== 4) console.log(`  (pass list changed: ${passCount} passes; check the indices below)`);
      await run('noDepthLight', [1]);
      await run('noLens', [2]);
      await run('noPost', [1, 2]);
      for (const p of pages) await p.page.setViewportSize({ width: 756, height: 491 });
      for (const p of pages) await p.page.waitForTimeout(400);
      await run('halfSize');
    }
    for (const p of pages) await p.page.context().close();
  }
} finally {
  await browser.close();
}
if (flag('json')) fs.writeFileSync(path.resolve(flag('json')), JSON.stringify(out, null, 1));
