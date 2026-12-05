// Castle refine shots: the user's two report cameras plus close views of a merlon base and the hatch.
// Use: node scratch/castle/shot.mjs <dist> <prefix>   -> scratch/castle/<prefix>_<view>.jpg
// Views in castle-local space are turned to world through the castle group's matrix in the page.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { launch } from '../perf/lib.mjs';

const [dist, prefix, only] = process.argv.slice(2);
const OUT = path.join(import.meta.dirname);
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.json': 'application/json' };
// world: [px,py,pz, tx,ty,tz, fov]; local: same in castle-local units.
const VIEWS = {
  report: { world: [8.076, 5.888, 0.956, 6.787, 4.790, -0.723, 23] },
  merlonBase: { local: [0.95, 2.40, 0.95, 0.40, 2.18, 0.36, 26] },
  merlonJoint: { local: [0.72, 2.34, 0.95, 0.42, 2.18, 0.22, 20] },
  merlonFoot: { local: [0.95, 2.40, 0.95, 0.47, 2.19, 0.23, 8] },
  merlonBack: { local: [-0.15, 2.55, 0.10, 0.48, 2.20, -0.70, 34] },
  hatch: { local: [0.10, 2.62, 0.20, -0.12, 2.12, -0.52, 30] },
  hatchClose: { local: [0.10, 2.62, 0.20, -0.13, 2.13, -0.53, 9] },
  // The user's top-down brazier report (2026-12-05_20-37-43-437).
  brazierTop: { world: [6.958, 6.383, -0.868, 6.576, 4.309, -1.334, 23] },
  brazierClose: { local: [0.50, 2.66, 0.06, 0.22, 2.17, -0.26, 20] },
  brazierLow: { local: [-0.30, 2.42, 0.10, 0.20, 2.15, -0.24, 18] },
  // The front-left intact merlon crown, close.
  crownClose: { local: [-0.88, 2.78, 0.62, -0.44, 2.43, 0.08, 22] },
};
const { browser } = await launch();
const ctx = await browser.newContext({ viewport: { width: 838, height: 644 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.route('http://scene.local/**', async (route) => {
  const p = new URL(route.request().url()).pathname; const f = path.join(path.resolve(dist), p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
  else await route.fulfill({ status: 404, body: '' });
});
await page.goto('http://scene.local/?probe=1&effect=goldenEvening', { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 300000, polling: 200 });
await page.waitForTimeout(1500);
await page.evaluate(() => { window.requestAnimationFrame = () => 0; });
// SHOT_EVAL: a function body run in the page before the views (debug overrides).
if (process.env.SHOT_EVAL) await page.evaluate((src) => new Function(src)(), process.env.SHOT_EVAL);
for (const [name, v] of Object.entries(VIEWS)) {
  if (only && !only.split(',').includes(name)) continue;
  await page.evaluate((v) => {
    let c = v.world;
    if (v.local) {
      const castle = window.__SCENE__.getObjectByName('castle');
      castle.updateMatrixWorld(true);
      const P = castle.position.clone().set(v.local[0], v.local[1], v.local[2]).applyMatrix4(castle.matrixWorld);
      const T = castle.position.clone().set(v.local[3], v.local[4], v.local[5]).applyMatrix4(castle.matrixWorld);
      c = [P.x, P.y, P.z, T.x, T.y, T.z, v.local[6]];
    }
    for (let k = 0; k < 90; k++) { window.__SET_CAMERA__(...c); window.__STEP_FRAME__(10000 + k * (1000 / 60)); }
  }, v);
  const buf = await page.screenshot({ type: 'png' });
  await sharp(buf).jpeg({ quality: 88 }).toFile(path.join(OUT, `${prefix}_${name}.jpg`));
  console.log('wrote', `${prefix}_${name}.jpg`);
}
console.log('errors:', errors.length ? errors.join(' | ') : 'none');
await browser.close();
