// Night (and day) water shots at fixed poses near the waterwheel, capture mode.
// usage: node scratch/night_water_shots.mjs <out-dir> [url]
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';

const OUT = process.argv[2] ?? 'scratch/night_water';
const URL = (process.argv[3] ?? 'http://localhost:5174/') + '?capture=1';
mkdirSync(OUT, { recursive: true });

// Top-down over the wheel, leat and millpond (the user's screenshot), and a low look across the pond.
const SHOTS = [
  { name: 'wheel_top', pos: [0.2, 4.6, 1.9], target: [-0.7, 0.55, -0.3], fov: 40 },
  { name: 'leat_oblique', pos: [1.9, 2.6, 0.9], target: [-0.6, 0.55, -0.4], fov: 42 },
];

const browser = await chromium.launch({
  executablePath: process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  args: ['--use-angle=metal'],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
await page.goto(URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, null, { timeout: 90000 });

const shoot = async (suffix) => {
  for (const s of SHOTS) {
    await page.evaluate(({ pos, target, fov }) => {
      const cam = window.__CAMERA__;
      cam.position.set(...pos);
      cam.lookAt(...target);
      cam.fov = fov;
      cam.updateProjectionMatrix();
      window.__RENDER_FRAME__();
    }, s);
    await page.screenshot({ path: `${OUT}/${s.name}_${suffix}.png` });
  }
};

await shoot('day');
// Capture mode freezes the frame loop, so jump straight to full night.
await page.evaluate(() => window.__SET_NIGHT__(1));
await shoot('night');
console.log('saved to', OUT, 'errors:', errors.length ? errors : 'none');
await browser.close();
