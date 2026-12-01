// Does the app's first frame get a negative dt? Records, for the first rAF callbacks, the frame timestamp
// minus performance.now() at the moment that callback was requested (negative => now - prev < 0).
// Usage: node scratch/raf_dt_check.mjs <url>
import fs from 'node:fs';
import { chromium } from 'playwright-core';
const exe = [process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', process.env.HOME + '/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1376, height: 768 } });
await page.addInitScript(() => {
  const orig = window.requestAnimationFrame.bind(window);
  window.__RAF_LOG__ = [];
  window.requestAnimationFrame = (cb) => {
    const requestedAt = performance.now();
    return orig((ts) => { if (window.__RAF_LOG__.length < 8) window.__RAF_LOG__.push(+(ts - requestedAt).toFixed(2)); cb(ts); });
  };
});
await page.goto(process.argv[2], { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 120000 });
await page.waitForTimeout(1500);
console.log('frame ts - requestedAt (ms), first callbacks:', JSON.stringify(await page.evaluate(() => window.__RAF_LOG__)));
await browser.close();
