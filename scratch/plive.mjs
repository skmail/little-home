// Particle check from the hero camera in the LIVE loop (time runs). Saves the full frame and 3x crops of
// the two falls, the wheel and the meadow. Usage: node scratch/plive.mjs <tag> [deviceScaleFactor=1]
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
const tag = process.argv[2] || 'live', dsf = Number(process.argv[3] || 1);
const distDir = path.resolve('dist');
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };
const exe = [process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => fs.existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'] });
try {
  const page = await (await browser.newContext({ viewport: { width: 1376, height: 768 }, deviceScaleFactor: dsf })).newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.route('http://scene.local/**', async (route) => {
    const pn = new URL(route.request().url()).pathname;
    const fp = path.join(distDir, pn === '/' ? '/index.html' : pn);
    if (fs.existsSync(fp) && fs.statSync(fp).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(fp)] || 'application/octet-stream', body: fs.readFileSync(fp) });
    else await route.fulfill({ status: 404, body: '' });
  });
  await page.goto('http://scene.local/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 15000 });
  await page.waitForTimeout(2500);
  const png = await page.screenshot({ type: 'png' });
  fs.writeFileSync(`scratch/plive_${tag}.png`, png);
  const crops = { lower: [590, 440, 200, 150], upper: [760, 220, 160, 120], wheel: [590, 280, 140, 110], meadow: [860, 420, 200, 150] };
  const tiles = [];
  for (const [x, y, w, h] of Object.values(crops)) tiles.push(await sharp(png).extract({ left: x * dsf, top: y * dsf, width: w * dsf, height: h * dsf }).resize(600, 450, { kernel: 'nearest', fit: 'fill' }).png().toBuffer());
  await sharp({ create: { width: 1200, height: 900, channels: 3, background: '#000' } }).composite(tiles.map((t, i) => ({ input: t, left: (i % 2) * 600, top: Math.floor(i / 2) * 450 }))).png().toFile(`scratch/plive_${tag}_crops.png`);
  console.log('errors:', JSON.stringify(errors));
} finally { await browser.close(); }
