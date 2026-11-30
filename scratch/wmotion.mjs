// Water motion check: N frames of the live loop (hero camera; capture mode freezes time), spaced over one flow cycle.
// Prints the white (foam) share of a water box per frame: a steady share means the foam travels and does not pulse.
// Usage: node scratch/wmotion.mjs [frames=12] [spanMs=3400]
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
const N = Number(process.argv[2] || 12), SPAN = Number(process.argv[3] || 3400);
const distDir = path.resolve('dist');
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };
const exe = [process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => fs.existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'] });
try {
  const page = await (await browser.newContext({ viewport: { width: 1376, height: 768 }, deviceScaleFactor: 1 })).newPage();
  await page.route('http://scene.local/**', async (route) => {
    const pn = new URL(route.request().url()).pathname;
    const fp = path.join(distDir, pn === '/' ? '/index.html' : pn);
    if (fs.existsSync(fp) && fs.statSync(fp).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(fp)] || 'application/octet-stream', body: fs.readFileSync(fp) });
    else await route.fulfill({ status: 404, body: '' });
  });
  await page.goto('http://scene.local/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 15000 });
  await page.waitForTimeout(1500);
  const box = { left: 545, top: 500, width: 170, height: 170 }; // pool below the lower fall
  const shares = [], tiles = [];
  for (let i = 0; i < N; i++) {
    await page.waitForTimeout(SPAN / N);
    const png = await page.screenshot({ type: 'png' });
    const { data } = await sharp(png).extract(box).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    let w = 0; for (let k = 0; k < data.length; k += 3) if (Math.min(data[k], data[k + 1], data[k + 2]) > 185) w++;
    shares.push(w / (data.length / 3));
    if (i % 4 === 0) tiles.push(await sharp(png).extract({ left: 500, top: 440, width: 320, height: 250 }).png().toBuffer());
  }
  const mean = shares.reduce((a, b) => a + b) / N;
  console.log('foam share per frame:', shares.map(s => (s * 100).toFixed(1)).join(' '));
  console.log('mean %', (mean * 100).toFixed(1), 'min %', (Math.min(...shares) * 100).toFixed(1), 'max %', (Math.max(...shares) * 100).toFixed(1));
  await sharp({ create: { width: 320 * tiles.length, height: 250, channels: 3, background: '#000' } }).composite(tiles.map((t, i) => ({ input: t, left: i * 320, top: 0 }))).png().toFile('scratch/wmotion.png');
} finally { await browser.close(); }
