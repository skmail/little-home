// Triangle and draw-call cost of named scene objects: renders one frame with all visible, then one with them hidden.
// Usage: node scratch/tri_probe.mjs name1,name2,...
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
const distDir = path.resolve('dist');
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };
const exe = [process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'] });
try {
  const page = await (await browser.newContext({ viewport: { width: 1024, height: 571 }, deviceScaleFactor: 1 })).newPage();
  await page.route('http://scene.local/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const file = path.join(distDir, pathname === '/' ? '/index.html' : pathname);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
    else await route.fulfill({ status: 404, body: 'Not found' });
  });
  await page.goto('http://scene.local/?capture=1', { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 20000 });
  const out = await page.evaluate((names) => {
    const read = () => { window.__RENDER_FRAME__(); const i = window.__RENDERER__.info.render; return { calls: i.calls, triangles: i.triangles }; };
    const all = read();
    const per = {};
    window.__SCENE__.traverse((o) => { if (names.includes(o.name)) { o.visible = false; const a = read(); o.visible = true; per[o.name] = { calls: all.calls - a.calls, triangles: all.triangles - a.triangles }; } });
    return { all, per };
  }, (process.argv[2] || '').split(','));
  console.log(JSON.stringify(out, null, 1));
} finally { await browser.close(); }
