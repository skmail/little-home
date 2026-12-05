// Load A/B: ready time (window.__GEN_TIME_MS__) and programs compiled after ready, for two builds,
// rounds interleaved. "After ready" = programs after 120 stepped frames minus programs at ready:
// the sky must compile in the load's warm, never in the first frames.
// Use: node scratch/sky/load_ab.mjs <distA> <distB> [--cases=classic-walk,train-walk] [--rounds=3]
import path from 'node:path';
import { launch, openCase } from '../perf/lib.mjs';

const dists = process.argv.slice(2).filter((a) => !a.startsWith('--')).map((d) => path.resolve(d));
const flag = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const cases = flag('cases', 'classic-walk,modern-walk,train-walk').split(',');
const rounds = Number(flag('rounds', '3'));
const { browser } = await launch();
const out = {};
try {
  for (let r = 0; r < rounds; r++) {
    for (const c of cases) {
      for (const [i, dist] of dists.entries()) {
        // The program count the moment the scene is ready (openCase waits 1.2 s of live frames after).
        const before = (page) => page.addInitScript(() => {
          const t = setInterval(() => {
            if (window.__SCENE_READY__ === true && window.__RENDERER__) {
              window.__PROGS_AT_READY__ = window.__RENDERER__.info.programs.length;
              clearInterval(t);
            }
          }, 2);
        });
        const { page, genMs } = await openCase(browser, dist, c, { before });
        const progs = await page.evaluate(() => {
          const r = window.__RENDERER__;
          const before = window.__PROGS_AT_READY__;
          for (let k = 0; k < 120; k++) window.__STEP_FRAME__(20000 + k * (1000 / 60));
          return { before, after: r.info.programs.length };
        });
        await page.context().close();
        const key = `${c} ${'AB'[i]}`;
        (out[key] ??= []).push({ genMs, afterReady: progs.after - progs.before, programs: progs.after });
        console.log(key, genMs, progs);
      }
    }
  }
} finally {
  await browser.close();
}
for (const [k, v] of Object.entries(out)) {
  const g = v.map((x) => x.genMs).sort((a, b) => a - b);
  console.log(`${k}: ready median ${g[Math.floor(g.length / 2)]} ms (${g.join(', ')}), programs after ready ${v.map((x) => x.afterReady).join(',')}, programs ${v[0].programs}`);
}
