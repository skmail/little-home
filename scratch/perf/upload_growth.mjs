// Lazy GPU uploads: texture / geometry / program counts at ready, 1.5 s later, and after moving.
// Use: node scratch/perf/upload_growth.mjs <dist> <case> [<case>...]
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { CASES, VIEW } from './lib.mjs';
const dist = path.resolve(process.argv[2]);
const executablePath = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox', '--disable-frame-rate-limit', '--disable-gpu-vsync'] });
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };
for (const name of process.argv.slice(3)) {
  const page = await (await browser.newContext({ viewport: VIEW, deviceScaleFactor: 2 })).newPage();
  await page.route('http://scene.local/**', async (route) => {
    const p = new URL(route.request().url()).pathname;
    const f = path.join(dist, p === '/' ? '/index.html' : p);
    if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
    else await route.fulfill({ status: 404, body: '' });
  });
  await page.goto(`http://scene.local/?probe=1${CASES[name].q}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 180000 });
  const m = () => page.evaluate(() => { const i = window.__RENDERER__.info; return `tex ${i.memory.textures} geo ${i.memory.geometries} prog ${i.programs.length}`; });
  const a = await m();
  await page.waitForTimeout(1500);
  const b = await m();
  if (name.includes('walk')) { await page.keyboard.down('KeyW'); await page.waitForTimeout(400); await page.keyboard.press('KeyA', { delay: 600 }); await page.waitForTimeout(3000); }
  else await page.waitForTimeout(8000);
  console.log(name, '| ready:', a, '| +1.5s:', b, '| after moving:', await m());
  await page.context().close();
}
await browser.close();
