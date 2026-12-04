// Checks that the 't' key starts a day->night shift in a live page (night blend over time).
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { VIEW } from './lib.mjs';
const dist = path.resolve(process.argv[2]);
const executablePath = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--no-sandbox'] });
const page = await (await browser.newContext({ viewport: VIEW, deviceScaleFactor: 2 })).newPage();
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };
await page.route('http://scene.local/**', async (route) => {
  const p = new URL(route.request().url()).pathname;
  const f = path.join(dist, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
  else await route.fulfill({ status: 404, body: '' });
});
await page.goto('http://scene.local/?probe=1', { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 180000 });
await page.waitForTimeout(1500);
const night = () => page.evaluate(() => window.__COMPOSER__.passes.at(-1).material.uniforms.uNight.value.toFixed(3));
await page.keyboard.press('t');
const out = [];
for (let i = 0; i < 8; i++) { out.push(await night()); await page.waitForTimeout(500); }
console.log('night blend every 0.5 s after t:', out.join(' '));
await browser.close();
