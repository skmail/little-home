import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const candidates = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
];
const executablePath = candidates.find((p) => fs.existsSync(p));
const distDir = path.resolve('dist');
const outDir = path.resolve('scratch/dof_live');
fs.mkdirSync(outDir, { recursive: true });
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  const filePath = path.join(distDir, urlPath === '/' ? 'index.html' : urlPath);
  if (!fs.existsSync(filePath)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': mime[path.extname(filePath)] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const { port } = server.address();
const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-gl=angle', '--enable-webgl'] });
const page = await browser.newPage({ viewport: { width: 1024, height: 576 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 25000 });
await page.waitForTimeout(300);
await page.mouse.move(512, 288);

// Fire 10 aggressive fast zoom-in wheel bursts and shoot IMMEDIATELY mid-zoom!
for (let i = 0; i < 10; i++) {
  await page.mouse.wheel(0, -180);
  await page.waitForTimeout(20);
}
await page.waitForTimeout(40);
await page.screenshot({ path: path.join(outDir, 'dof_mid_fast_zoom.png') });

console.log(JSON.stringify({ ok: true, errors }, null, 2));
await browser.close();
server.close();
process.exit(errors.length ? 1 : 0);
