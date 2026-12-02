// Where does the lens blur land? Drives the live app with real input (preset keys, wheel, drag),
// then shoots each view twice: lens on, lens off (window.__LENS__.uDofStrength = 0).
//
//   node scratch/blur_map.mjs <distDir> <outDir> [view,view,...]
//
// Per view it prints the loss of fine detail (gradient energy, lens on against lens off) on a
// 16 x 9 grid of tiles, and saves <outDir>/<view>.jpg: lens on | lens off.
//   mid    loss in the 4 centre tiles (what the user looks at: OrbitControls keeps its target there)
//   mean   mean loss over all tiles that have detail
//   soft   share of those tiles that lose more than half of their detail
// The `floor` line is the same measurement on two lens-off shots: the noise of the instrument
// (water, wind and animals move between two shots).
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const [distArg, outArg, only] = process.argv.slice(2);
if (!distArg || !outArg) { console.error('usage: node scratch/blur_map.mjs <distDir> <outDir> [views]'); process.exit(2); }
const distDir = path.resolve(distArg), outDir = path.resolve(outArg);
fs.mkdirSync(outDir, { recursive: true });
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.wasm': 'application/wasm', '.json': 'application/json' };
const executablePath = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(p => fs.existsSync(p));

const W = 1280, H = 720, CX = W / 2, CY = H / 2;
const zoomIn = async (page, ticks = 16) => { for (let i = 0; i < ticks; i++) { await page.mouse.wheel(0, -170); await page.waitForTimeout(50); } };
const drag = async (page, dx, dy, button = 'left') => {
  await page.mouse.move(CX, CY);
  await page.mouse.down({ button });
  await page.mouse.move(CX + dx, CY + dy, { steps: 16 });
  await page.mouse.up({ button });
};
const preset = (n) => async (page) => { await page.keyboard.press(String(n)); await page.waitForTimeout(2200); };
// Each view starts from a preset, so the views do not depend on their order.
const VIEWS = {
  hero: [preset(1)],
  village: [preset(2)],
  plate: [preset(3)],
  castle: [preset(4)],
  bridge: [preset(5)],
  hero_close: [preset(1), zoomIn],
  village_close: [preset(2), zoomIn],
  castle_close: [preset(4), zoomIn],
  bridge_close: [preset(5), zoomIn],
  orbit_close: [preset(1), p => drag(p, -230, -40), zoomIn],
  pan_close: [preset(1), p => drag(p, 220, 60, 'right'), zoomIn],
  low_close: [preset(2), p => drag(p, 60, -260), zoomIn],
  half_close: [preset(1), p => zoomIn(p, 5)],
};

const TX = 16, TY = 9;
/** Gradient energy per tile of a grey image of W x H. */
async function energy(png) {
  const g = await sharp(png).resize(W, H).greyscale().raw().toBuffer();
  const e = new Float64Array(TX * TY), tw = W / TX, th = H / TY;
  for (let y = 0; y < H - 1; y++) for (let x = 0; x < W - 1; x++) {
    const i = y * W + x;
    e[Math.floor(y / th) * TX + Math.floor(x / tw)] += Math.abs(g[i] - g[i + 1]) + Math.abs(g[i] - g[i + W]);
  }
  return e;
}
/** Loss of detail of `a` against `b`, per tile; null where `b` has no detail to lose. */
function loss(a, b) {
  const floor = 2.0 * (W / TX) * (H / TY); // mean gradient of 2 grey levels: a flat tile
  return Array.from(b, (v, i) => (v < floor ? null : Math.max(0, 1 - a[i] / v)));
}
function summary(l) {
  const mid = [TX * 4 + 7, TX * 4 + 8, TX * 3 + 7, TX * 3 + 8].map(i => l[i]).filter(v => v !== null);
  const all = l.filter(v => v !== null);
  const mean = a => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
  return { mid: mean(mid), mean: mean(all), soft: all.filter(v => v > 0.5).length / Math.max(1, all.length) };
}
const pct = v => `${Math.round(v * 100)}`.padStart(4);

const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'] });
const errors = [];
try {
  const page = await (await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2 })).newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.route('http://scene.local/**', async (route) => {
    const pathname = decodeURIComponent(new URL(route.request().url()).pathname);
    const file = path.join(distDir, pathname === '/' ? '/index.html' : pathname);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
    else await route.fulfill({ status: 404, body: 'Not found' });
  });
  await page.goto('http://scene.local/?probe', { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 60000 });
  await page.waitForTimeout(1500);
  const lens = v => page.evaluate((s) => { window.__LENS__.uDofStrength.value = s; }, v);
  const shot = async () => { await page.waitForTimeout(250); return page.screenshot({ type: 'png' }); };

  console.log('view            mid mean soft   camera distance to origin   (percent of detail lost; floor = two lens-off shots)');
  for (const name of only ? only.split(',') : Object.keys(VIEWS)) {
    for (const step of VIEWS[name]) await step(page);
    await page.waitForTimeout(2600); // dolly easing and the focus spring come to rest
    const strength = await page.evaluate(() => window.__LENS__.uDofStrength.value);
    const on = await shot();
    await lens(0);
    const off = await shot(), off2 = await shot();
    await lens(strength);
    const eOff = await energy(off);
    const s = summary(loss(await energy(on), eOff)), f = summary(loss(await energy(off2), eOff));
    const dist = await page.evaluate(() => window.__CAMERA__.position.length());
    console.log(`${name.padEnd(14)} ${pct(s.mid)} ${pct(s.mean)} ${pct(s.soft)}   ${dist.toFixed(1).padStart(5)}   floor ${pct(f.mid)} ${pct(f.mean)} ${pct(f.soft)}`);
    const half = img => sharp(img).resize(W, H).toBuffer();
    await sharp({ create: { width: W * 2 + 8, height: H, channels: 3, background: '#fff' } })
      .composite([{ input: await half(on), left: 0, top: 0 }, { input: await half(off), left: W + 8, top: 0 }])
      .jpeg({ quality: 88 }).toFile(path.join(outDir, `${name}.jpg`));
  }
} finally {
  await browser.close();
}
if (errors.length) { console.error(`page errors: ${errors[0]}`); process.exit(1); }
