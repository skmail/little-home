// One image per effect: the default look (left) and the effect (right), same camera and clock,
// one row per case. Small on purpose, so reading it costs few tokens. Also prints the draw and
// program counts of both, so an effect's cost is visible next to its look.
// Use: node scratch/look/look.mjs <dist> <effect[,effect]> [--cases=classic-orbit,train-orbit] [--width=1400]
// Output: scratch/look/shots/<effect>.jpg
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { ROOT, launch, openCase, SCENES } from '../perf/lib.mjs';

const [dist, effect] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const flag = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=')[1] ?? d;
if (!dist || !effect) throw new Error('use: node scratch/look/look.mjs <dist> <effect> [--cases=a,b] [--width=1400]');
const cases = flag('cases', SCENES.map((s) => `${s}-orbit`).join(',')).split(',');
const width = Number(flag('width', '1400'));

const shot = async (browser, name, query, cam) => {
  const { page } = await openCase(browser, path.resolve(dist), name, { query });
  const out = await page.evaluate((cam) => {
    const c = cam ?? window.__PROBE_CAM__;
    for (let k = 0; k < 90; k++) {
      window.__SET_CAMERA__(...c);
      window.__STEP_FRAME__(10000 + k * (1000 / 60));
    }
    const r = window.__RENDERER__;
    return { cam: c, calls: r.info.render.calls, programs: r.info.programs.length };
  }, cam);
  const buf = await page.screenshot({ type: 'png' });
  await page.context().close();
  return { ...out, buf };
};

const half = Math.round(width / 2);
const rows = [];
const { browser } = await launch();
try {
  for (const name of cases) {
    const a = await shot(browser, name, '');
    const b = await shot(browser, name, `&effect=${effect}`, a.cam);
    console.log(`${name}: default calls ${a.calls} programs ${a.programs} | ${effect} calls ${b.calls} programs ${b.programs}`);
    const [la, lb] = await Promise.all([a.buf, b.buf].map((x) => sharp(x).resize({ width: half }).png().toBuffer()));
    const h = (await sharp(la).metadata()).height;
    rows.push({ la, lb, h });
  }
} finally {
  await browser.close();
}
const height = rows.reduce((s, r) => s + r.h, 0);
let y = 0;
const layers = rows.flatMap((r) => {
  const l = [{ input: r.la, left: 0, top: y }, { input: r.lb, left: half, top: y }];
  y += r.h;
  return l;
});
const outDir = path.join(ROOT, 'scratch/look/shots');
fs.mkdirSync(outDir, { recursive: true });
const file = path.join(outDir, `${effect.replace(/,/g, '+')}.jpg`);
await sharp({ create: { width: half * 2, height, channels: 3, background: '#000' } }).composite(layers).jpeg({ quality: 82 }).toFile(file);
console.log(file);
