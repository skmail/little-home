// Frames right after load (0.1 / 0.5 / 1.0 / 2.0 s after ready) of a URL, tiled 2x2: catches the
// first-frame streak bug (negative dt). Usage: node scratch/load_streak_shots.mjs <url> <out.png>
import fs from 'node:fs';
import sharp from 'sharp';
import { chromium } from 'playwright-core';
const [url, out] = process.argv.slice(2);
const exe = [process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', process.env.HOME + '/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1376, height: 768 } });
await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 120000 });
const tiles = [];
let last = 0;
for (const t of [100, 500, 1000, 2000]) {
  await page.waitForTimeout(t - last); last = t;
  tiles.push(await sharp(await page.screenshot()).resize(688, 384).toBuffer());
}
await sharp({ create: { width: 1376, height: 768, channels: 3, background: '#000' } })
  .composite(tiles.map((b, i) => ({ input: b, left: (i % 2) * 688, top: Math.floor(i / 2) * 384 }))).png().toFile(out);
await browser.close();
