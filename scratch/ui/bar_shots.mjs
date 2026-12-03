// Shots of the bottom-left control bar: desktop @2x (plain, hovering a scene picture), phone @3x,
// night. Also checks each scene picture's link. Usage: node scratch/ui/bar_shots.mjs <dist> <outDir>
import fs from 'node:fs';
import path from 'node:path';
import { launch } from '../perf/lib.mjs';
const dist = path.resolve(process.argv[2]);
const outDir = path.resolve(process.argv[3]);
fs.mkdirSync(outDir, { recursive: true });
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.jpg': 'image/jpeg', '.png': 'image/png' };
const { browser } = await launch();
const route = async (page) => page.route('http://scene.local/**', async (r) => {
  const p = new URL(r.request().url()).pathname; const f = path.join(dist, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) await r.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
  else await r.fulfill({ status: 404, body: '' });
});
const open = async (ctxOpts, q) => {
  const page = await (await browser.newContext(ctxOpts)).newPage();
  page.on('pageerror', (e) => console.error('PAGEERROR', e.message));
  await route(page);
  await page.goto(`http://scene.local/${q}`);
  await page.waitForFunction(() => window.__SCENE_READY__ === true && !document.getElementById('loader'), { timeout: 300000, polling: 200 });
  await page.waitForTimeout(600);
  return page;
};
const barClip = async (page, pad = 14) => {
  const b = await page.locator('.scene-bar').boundingBox();
  return { x: Math.max(0, b.x - pad), y: Math.max(0, b.y - pad), width: b.width + pad * 2, height: b.height + pad * 2 };
};
let page = await open({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 }, '?scene=train&control=orbit');
console.log('select', await page.$eval('.scene-select select', (s) => s.value));
await page.mouse.move(640, 300);
await page.screenshot({ path: path.join(outDir, 'desktop.png'), clip: await barClip(page) });
await page.hover('.scene-select select');
await page.waitForTimeout(300);
await page.screenshot({ path: path.join(outDir, 'desktop-hover.png'), clip: await barClip(page) });
await page.mouse.move(640, 300);
await page.keyboard.press('t');
await page.waitForTimeout(4000);
await page.screenshot({ path: path.join(outDir, 'desktop-night.png'), clip: await barClip(page) });
await page.screenshot({ path: path.join(outDir, 'desktop-full.png') });
page = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }, '?scene=modern&control=orbit');
await page.screenshot({ path: path.join(outDir, 'phone.png'), clip: await barClip(page) });
await page.screenshot({ path: path.join(outDir, 'phone-full.png') });
// Picking a scene navigates with ?scene= and keeps the other parameters.
const nav = page.waitForRequest((r) => r.isNavigationRequest());
await page.selectOption('.scene-select select', 'train');
console.log('navigates to', new URL((await nav).url()).search);
await browser.close();
