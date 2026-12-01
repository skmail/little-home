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
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 25000 });

const bodyText = await page.evaluate(() => document.body.innerText.trim());
const hasRightHud = bodyText.includes('Drag: Orbit') || bodyText.includes('Cinema Views');

// Take two screenshots 900ms apart to confirm auto-rotation is actively rotating on load
await page.waitForTimeout(250);
const s1 = await page.screenshot();
await page.waitForTimeout(900);
const s2 = await page.screenshot();
const rotatedOnLoad = !s1.equals(s2);

// Simulate user pointer click/interaction on canvas to stop rotation
await page.mouse.click(512, 288);
await page.waitForTimeout(350);
const s3 = await page.screenshot();
await page.waitForTimeout(900);
const s4 = await page.screenshot();

// Compare only top-right castle skyline / plate rim area or byte diff magnitude?
// Better: check pixel diff between s1->s2 vs s3->s4 using raw PNG buffer size / comparison,
// and also verify Space & '2' keys produce no errors!
await page.keyboard.press('2');
await page.waitForTimeout(300);
await page.keyboard.press('r');
await page.waitForTimeout(300);
await page.keyboard.press('Space');
await page.waitForTimeout(300);

console.log(JSON.stringify({
  bodyText,
  hasRightHud,
  rotatedOnLoad,
  errors,
}, null, 2));

await browser.close();
server.close();
process.exit(errors.length > 0 || hasRightHud || !rotatedOnLoad ? 1 : 0);
