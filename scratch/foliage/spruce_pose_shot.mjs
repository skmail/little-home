// Shoot the train scene from a first-person camera pose (from a game debug note).
// Usage: node scratch/foliage/spruce_pose_shot.mjs <out.png> <effects> cx,cy,cz lx,ly,lz [url]
// NOPUSH=1 pins the walker's foliage push off (uPlayerActive = 0), to split push from the plant itself.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
const [outPath, effects, camS, lookS, base = 'http://localhost:5173/'] = process.argv.slice(2);
const cam = camS.split(',').map(Number);
const look = lookS.split(',').map(Number);
const executablePath = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 644 } });
let navs = 0;
page.on('framenavigated', (f) => { if (f === page.mainFrame()) navs++; });
await page.goto(`${base}?scene=train&effect=${effects}&control=first&probe`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__FP__ && window.__CAMERA__, null, { timeout: 120000 });
await page.waitForTimeout(4000);
const err = await page.evaluate(async ({ cam, look, noPush }) => {
  if (noPush) {
    const { WIND_UNIFORMS } = await import('/src/scene/wind.ts');
    Object.defineProperty(WIND_UNIFORMS.uPlayerActive, 'value', { get: () => 0, set() {} });
  }
  const fp = window.__FP__, camera = window.__CAMERA__;
  const d = [look[0] - cam[0], look[1] - cam[1], look[2] - cam[2]];
  const n = Math.hypot(...d); d[0] /= n; d[1] /= n; d[2] /= n;
  const yaw = Math.atan2(-d[0], -d[2]), pitch = Math.asin(d[1]);
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  fp.setPose(cam[0], cam[1], cam[2], yaw, pitch); await frame();
  const eye = camera.position.y - fp.getState().y;
  fp.setPose(cam[0], cam[1] - eye, cam[2], yaw, pitch);
  for (let i = 0; i < 30; i++) await frame();
  const p = camera.position;
  return Math.hypot(p.x - cam[0], p.y - cam[1], p.z - cam[2]);
}, { cam, look, noPush: !!process.env.NOPUSH });
await page.screenshot({ path: outPath });
console.log(outPath, 'camera off by', err.toFixed(3), 'm', navs > 1 ? '| WARNING: page reloaded mid-probe' : '');
await browser.close();
