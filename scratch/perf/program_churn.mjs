// Per-frame program re-resolution: materials whose version rises every frame, and materials whose
// cached lightsStateVersion differs from frame to frame (three re-runs getProgram for both).
// Use: node scratch/perf/program_churn.mjs <dist> <case>
import path from 'node:path';
import { launch, openCase } from './lib.mjs';
const [distArg, caseName] = process.argv.slice(2);
const { browser } = await launch();
try {
  const { page } = await openCase(browser, path.resolve(distArg), caseName);
  console.log(JSON.stringify(await page.evaluate(() => {
    const r = window.__RENDERER__;
    const mats = new Set();
    window.__SCENE__.traverse((o) => { if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => mats.add(m)); });
    for (const p of window.__COMPOSER__.passes) for (const v of Object.values(p)) if (v && v.isMaterial) mats.add(v);
    const list = [...mats];
    const snap = () => list.map((m) => [m.version, r.properties.get(m).lightsStateVersion]);
    let t = 20000;
    window.__STEP_FRAME__(t += 8);
    const a = snap();
    for (let i = 0; i < 10; i++) window.__STEP_FRAME__(t += 8.33);
    const b = snap();
    // three calls customProgramCacheKey only when it resolves a program: count the calls per material.
    const hs = window.__HYBRID_SHADOWS__;
    const extra = [hs.opaqueDepthMat, ...hs.extraDepthMats, hs.combineDepthMat];
    const all = [...list, ...extra];
    const calls = new Map();
    for (const m of all) {
      const orig = m.customProgramCacheKey;
      m.customProgramCacheKey = function () { calls.set(m, (calls.get(m) ?? 0) + 1); return orig.call(this); };
    }
    for (let i = 0; i < 10; i++) window.__STEP_FRAME__(t += 8.33);
    const resolves = [...calls.entries()].sort((x, y) => y[1] - x[1]).slice(0, 12)
      .map(([m, n]) => `${m.type}:${m.name || (String(m.customProgramCacheKey === undefined ? '' : '')) } id${m.id} ${(n / 10).toFixed(1)}/frame`);
    const versionChurn = [], lightChurn = [];
    list.forEach((m, i) => {
      const name = `${m.type}:${m.name || (m.customProgramCacheKey && String(m.customProgramCacheKey()).slice(0, 30)) || ''}`;
      if (b[i][0] - a[i][0] >= 10) versionChurn.push(`${name} +${b[i][0] - a[i][0]}`);
      if (a[i][1] !== undefined && b[i][1] !== a[i][1]) lightChurn.push(`${name} ${a[i][1]}->${b[i][1]}`);
    });
    return { materials: list.length, versionChurn, lightChurnCount: lightChurn.length, lightChurn: lightChurn.slice(0, 8), resolves };
  }), null, 1));
} finally { await browser.close(); }
