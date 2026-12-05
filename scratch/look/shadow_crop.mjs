// Full-resolution shots of one case for a close look at shadows (step 11c); optional high camera
// (--top) that sees the whole table, so the plate's analytic shadow shows.
// Use: node scratch/look/shadow_crop.mjs <dist> <case> <query> <out-prefix> [--top]
import path from 'node:path';
import { launch, openCase } from '../perf/lib.mjs';
const [dist, name, query, out] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const top = process.argv.includes('--top');
const { browser } = await launch();
try {
  const { page } = await openCase(browser, path.resolve(dist), name, { query });
  await page.evaluate((top) => {
    const cam = top ? [0, 52, 22, 0, 0, 0, 50] : window.__PROBE_CAM__;
    for (let k = 0; k < 90; k++) { window.__SET_CAMERA__(...cam); window.__STEP_FRAME__(10000 + k * (1000 / 60)); }
  }, top);
  await page.screenshot({ path: `${out}.png`, type: 'png' });
} finally { await browser.close(); }
