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
await page.waitForTimeout(700);
await page.screenshot({ path: path.join(outDir, 'dof_live_hero.png') });

// Preset 2: Village & Watermill
await page.keyboard.press('2');
await page.waitForTimeout(1800);
await page.screenshot({ path: path.join(outDir, 'dof_live_village.png') });

// Preset 4: Castle
await page.keyboard.press('4');
await page.waitForTimeout(1800);
await page.screenshot({ path: path.join(outDir, 'dof_live_castle.png') });

// Preset 5: Macro Bridge
await page.keyboard.press('5');
await page.waitForTimeout(1800);
await page.screenshot({ path: path.join(outDir, 'dof_live_bridge.png') });

// Reset to hero, drag-orbit sideways, and zoom in close (the exact case that used to blur the center!)
await page.keyboard.press('r');
await page.waitForTimeout(1600);
await page.mouse.move(512, 300);
await page.mouse.down();
await page.mouse.move(280, 260, { steps: 14 });
await page.mouse.up();
await page.waitForTimeout(400);
for (let i = 0; i < 6; i++) {
  await page.mouse.wheel(0, -140);
  await page.waitForTimeout(60);
}
await page.waitForTimeout(900);
await page.screenshot({ path: path.join(outDir, 'dof_live_drag_zoom.png') });

console.log(JSON.stringify({ saved: 5, errors }, null, 2));
await browser.close();
server.close();
process.exit(errors.length ? 1 : 0);
