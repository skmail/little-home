// Flicker of the aged sleepers on a slow dolly toward the masonry-pier track: build A against build B.
// Use: node scratch/building_age_flicker.mjs <distA> <distB>
// A slow dolly (0.5 m/s, 1 unit = 3 m, 60 Hz steps) along the reported view line, 36 frames per build.
// Metric: share of pixels whose luminance flips direction over 3 consecutive frames by more than 4/255
// each way. Camera motion gives a floor that is the same in both builds; the difference is the shader.
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';

const dists = { A: path.resolve(process.argv[2]), B: path.resolve(process.argv[3]) };
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const executablePath = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));
const W = 2560, H = 1288, FRAMES = 36;
const from = [-0.4, 4.6, 6.2], target = [-1.12, 2.98, 3.25];
const len = Math.hypot(target[0] - from[0], target[1] - from[1], target[2] - from[2]);
const dir = target.map((t, i) => (t - from[i]) / len);
const STEP = 0.5 / 3 / 60;
// Strut, right-wing wall and balcony slab edge: concrete with little foliage in front.
const crop = { left: 0, top: 520, width: 1800, height: 560 }; // the tie band in this view

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'],
});
try {
  for (const k of ['A', 'B']) {
    const page = await (await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 })).newPage();
    page.on('pageerror', (e) => console.log('PAGEERROR', k, e.message));
    await page.route('http://scene.local/**', async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      const filePath = path.join(dists[k], pathname === '/' ? '/index.html' : pathname);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        await route.fulfill({ status: 200, contentType: mime[path.extname(filePath)] || 'application/octet-stream', body: fs.readFileSync(filePath) });
      } else await route.fulfill({ status: 404, body: 'Not found' });
    });
    await page.goto('http://scene.local/?capture=1&scene=train&control=orbit', { waitUntil: 'load' });
    await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 90000 });
    const lum = [];
    for (let f = 0; f < FRAMES; f++) {
      const p = from.map((c, i) => c + dir[i] * STEP * f);
      await page.evaluate(({ p, t }) => {
        window.__SET_NIGHT__(0);
        window.__SET_CAMERA__(p[0], p[1], p[2], t[0], t[1], t[2], 30);
        window.__RENDER_FRAME__();
      }, { p, t: target });
      const png = await page.screenshot({ type: 'png' });
      if (f === 0) fs.writeFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), 'flicker_' + k + '.png'), png);
      lum.push(await sharp(png).greyscale().raw().toBuffer());
    }
    const flips = (x0, y0, w, h) => {
      let n = 0, total = 0;
      for (let f = 2; f < FRAMES; f++) {
        const a = lum[f - 2], b = lum[f - 1], c = lum[f];
        for (let y = y0; y < y0 + h; y++) {
          for (let x = x0; x < x0 + w; x++) {
            const i = y * W + x;
            const d1 = b[i] - a[i], d2 = c[i] - b[i];
            if (d1 * d2 < 0 && Math.abs(d1) > 4 && Math.abs(d2) > 4) n++;
            total++;
          }
        }
      }
      return +(100 * n / total).toFixed(4);
    };
    // Per-pixel flip count map, so a rise can be located.
    const map = new Uint8Array(W * H);
    for (let f = 2; f < FRAMES; f++) {
      const a = lum[f - 2], b = lum[f - 1], c = lum[f];
      for (let i = 0; i < W * H; i++) {
        const d1 = b[i] - a[i], d2 = c[i] - b[i];
        if (d1 * d2 < 0 && Math.abs(d1) > 4 && Math.abs(d2) > 4) map[i] = Math.min(255, map[i] + 24);
      }
    }
    await sharp(Buffer.from(map), { raw: { width: W, height: H, channels: 1 } }).png().toFile(path.join(path.dirname(new URL(import.meta.url).pathname), 'flipmap_' + k + '.png'));
    console.log(k, 'flip % full frame', flips(0, 0, W, H), '| sleeper crop', flips(crop.left, crop.top, crop.width, crop.height));
    await page.close();
  }
} finally {
  await browser.close();
}
