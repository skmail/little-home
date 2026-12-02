// Stills of the aged concrete on the modern building, for a before/after pair.
// Use: node scratch/building_age_shots.mjs <dist> <outDir> [name:px,py,pz:tx,ty,tz:fov[:night] ...]
// With views on the command line it shoots only those (any object in the modern scene).
// The view `default` alone shoots the camera the scene starts with, in orbit control.
// Also prints the share of rain-run pixels on two concrete crops, so a change in run count has a number.
// A run pixel is concrete-coloured (warm grey, not foliage or glass) and darker than 0.92 x the median
// of its row inside an 81 px window: a run is a narrow dark mark on a wall that changes slowly sideways.
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';

const dist = path.resolve(process.argv[2]);
const outDir = path.resolve(process.argv[3]);
fs.mkdirSync(outDir, { recursive: true });
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const executablePath = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));
const W = 2560, H = 1288;
// The first two views are the ones the perf and flicker probes use.
const views = {
  walker: { pos: [1.98, 2.02, 2.35], target: [-3.095, 2.399, 1.004], fov: 62 },
  closeWall: { pos: [-0.6, 1.5, 0.2], target: [-2.6, 1.3, -1.4], fov: 50 },
  walkerTele: { pos: [1.98, 2.02, 2.35], target: [-3.095, 2.399, 1.004], fov: 24 },
  whole: { pos: [4.2, 3.4, 5.2], target: [-3.095, 1.9, 1.004], fov: 50 },
  // Reported 2026-12-02 as too clean: a tall face seen from 0.84 units.
  cleanFace: { pos: [-3.671, 1.783, 2.73], target: [-3.674, 1.83, 1.896], fov: 62 },
  cleanFaceWide: { pos: [-3.66, 1.9, 4.6], target: [-3.674, 1.83, 1.896], fov: 62 },
};
const extra = process.argv.slice(4).map((arg) => {
  const [name, p, t, fov, night] = arg.split(':');
  if (name === 'default') return [name, { keep: true }];
  return [name, { pos: p.split(',').map(Number), target: t.split(',').map(Number), fov: Number(fov), night: Number(night ?? 0) }];
});
if (extra.length) {
  for (const k of Object.keys(views)) delete views[k];
  for (const [name, v] of extra) views[name] = v;
}
// Balcony slab edge (walkerTele) and the entry steps (closeWall).
const crops = {
  walkerTele: { left: 540, top: 430, width: 1670, height: 170 },
  closeWall: { left: 0, top: 600, width: 1130, height: 500 },
};
const runShare = async (png, crop) => {
  const { data, info } = await sharp(png).extract(crop).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const w = info.width, h = info.height, R = 40;
  let concrete = 0, runs = 0;
  const lum = new Float32Array(w), ok = new Uint8Array(w), win = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3, r = data[i], g = data[i + 1], b = data[i + 2];
      lum[x] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      ok[x] = r >= g && g >= b && r - b > 8 && r - b < 80 && lum[x] > 60 && lum[x] < 235 ? 1 : 0;
    }
    for (let x = R; x < w - R; x++) {
      if (!ok[x]) continue;
      win.length = 0;
      for (let k = x - R; k <= x + R; k++) if (ok[k]) win.push(lum[k]);
      if (win.length < R) continue;
      win.sort((p, q) => p - q);
      concrete++;
      if (lum[x] < 0.92 * win[win.length >> 1]) runs++;
    }
  }
  return { concretePx: concrete, runSharePct: +(100 * runs / concrete).toFixed(2) };
};

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'],
});
try {
  const page = await (await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 })).newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  await page.route('http://scene.local/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const filePath = path.join(dist, pathname === '/' ? '/index.html' : pathname);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      await route.fulfill({ status: 200, contentType: mime[path.extname(filePath)] || 'application/octet-stream', body: fs.readFileSync(filePath) });
    } else await route.fulfill({ status: 404, body: 'Not found' });
  });
  // The start camera of first-person control is the walker's spawn, so `default` loads orbit control.
  const control = views.default ? '' : '&control=first';
  await page.goto('http://scene.local/?capture=1&scene=modern' + control, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 90000 });
  for (const [name, v] of Object.entries(views)) {
    await page.evaluate((v) => {
      window.__SET_NIGHT__(v.night ?? 0);
      // A view named "default" keeps the camera the scene starts with.
      if (!v.keep) window.__SET_CAMERA__(v.pos[0], v.pos[1], v.pos[2], v.target[0], v.target[1], v.target[2], v.fov);
      for (let i = 0; i < 3; i++) window.__RENDER_FRAME__();
    }, v);
    const png = await page.screenshot({ type: 'png' });
    fs.writeFileSync(path.join(outDir, name + '.png'), png);
    if (crops[name]) console.log(name, JSON.stringify(await runShare(png, crops[name])));
  }
} finally {
  await browser.close();
}
