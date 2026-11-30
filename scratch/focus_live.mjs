// Live-mode check of the eased focus pull: loads the app WITHOUT ?capture, lets it run, and saves a shot.
// Usage: node scratch/focus_live.mjs <out.png>
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
const distDir = path.resolve('dist');
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };
const exe = [process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'] });
try {
  const page = await (await browser.newContext({ viewport: { width: 900, height: 650 }, deviceScaleFactor: 2 })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text()); });
  await page.route('http://scene.local/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const file = path.join(distDir, pathname === '/' ? '/index.html' : pathname);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
    else await route.fulfill({ status: 404, body: 'Not found' });
  });
  await page.goto('http://scene.local/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 20000 });
  await page.waitForTimeout(1500);
  await page.keyboard.press('3'); // cinema view 3: a fly-to, so the focus must follow
  await page.waitForTimeout(3000);
  await page.screenshot({ path: process.argv[2], type: 'png' });
  console.log('errors:', errors.length ? errors.slice(0, 5) : 'none');
} finally { await browser.close(); }
