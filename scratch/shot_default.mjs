// Screenshot of the default (hero) camera view from the live dev server.
// Usage: node scratch/shot_default.mjs <tag> [deviceScaleFactor=1] [url=http://localhost:5174/]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
const tag = process.argv[2] || 'default', dsf = Number(process.argv[3] || 1), url = process.argv[4] || 'http://localhost:5174/';
const exe = [process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => fs.existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'] });
try {
  const page = await (await browser.newContext({ viewport: { width: 1376, height: 768 }, deviceScaleFactor: dsf })).newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 60000 });
  await page.waitForTimeout(3000);
  fs.mkdirSync('scratch/shots', { recursive: true });
  const out = `scratch/shots/${tag}.png`;
  fs.writeFileSync(out, await page.screenshot({ type: 'png' }));
  console.log(out, 'errors:', JSON.stringify(errors));
} finally { await browser.close(); }
