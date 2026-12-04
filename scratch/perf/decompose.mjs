// Splits one live frame into its fixed parts by serial removal (base and removed runs alternate).
// Use: node scratch/perf/decompose.mjs <case> [<dist>]
// Rows: shadows (hybrid shadow update skipped), waterSim (GPU river step skipped), each composer
// pass off, all meshes hidden. Column = GPU ms per frame saved (the probe's own process).
import path from 'node:path';
import { buildDist, launch, measure, openCase, quantile } from './lib.mjs';

const [caseName, distArg] = process.argv.slice(2);
const dist = distArg ? path.resolve(distArg) : buildDist();
const PAIRS = 5;
const FRAMES = 30;
const { browser, gpuNs } = await launch();
try {
  const { page } = await openCase(browser, dist, caseName);
  const passNames = await page.evaluate(() => {
    const s = window.__HYBRID_SHADOWS__;
    s.__orig = s.update;
    const sim = window.__COMPOSER__.passes[0].waterSim;
    if (sim) sim.__orig = sim.update;
    window.__ALLMESH__ = [];
    window.__SCENE__.traverse((o) => { if ((o.isMesh || o.isPoints || o.isLine) && o.visible) window.__ALLMESH__.push(o); });
    window.__TOGGLE__ = (what, off) => {
      if (what === 'shadows') s.update = off ? () => {} : s.__orig;
      else if (what === 'waterSim') { if (sim) sim.update = off ? () => {} : sim.__orig; }
      else if (what === 'meshes') for (const o of window.__ALLMESH__) o.visible = !off;
      else if (what.startsWith('pass')) window.__COMPOSER__.passes[+what.slice(4)].enabled = !off;
    };
    return window.__COMPOSER__.passes.map((p) => p.constructor.name);
  });
  const base = await measure(page, gpuNs, FRAMES);
  console.log(`${caseName}: base ${base.gpu.toFixed(2)} ms gpu, calls ${base.calls}, passes ${passNames.join(' | ')}`);
  const rows = ['shadows', 'waterSim', ...passNames.map((_, i) => `pass${i}`).slice(1), 'meshes'];
  for (const what of rows) {
    const d = [];
    for (let r = 0; r < PAIRS; r++) {
      const a = await measure(page, gpuNs, FRAMES);
      await page.evaluate((w) => window.__TOGGLE__(w, true), what);
      const b = await measure(page, gpuNs, FRAMES);
      await page.evaluate((w) => window.__TOGGLE__(w, false), what);
      d.push(a.gpu - b.gpu);
    }
    const label = what.startsWith('pass') ? `${what} ${passNames[+what.slice(4)]}` : what;
    console.log(`  ${label.padEnd(44)} saves ${quantile(d, 0.5).toFixed(2).padStart(6)} ms  (spread ${Math.min(...d).toFixed(2)}..${Math.max(...d).toFixed(2)})`);
  }
} finally {
  await browser.close();
}
