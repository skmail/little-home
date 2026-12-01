// Feeds odd dt sequences (negative first frames, zero, max clamp, jitter) into the animal update and
// reports the largest sheep head-deform values (aSheepAnim) and farmyard pose uniforms, plus non-finite.
import fs from 'node:fs';
import { chromium } from 'playwright-core';
const exe = [process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', process.env.HOME + '/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-angle=metal'] });
const page = await browser.newPage();
await page.goto('http://localhost:5174/?capture', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 90000 });
const out = await page.evaluate(() => {
  const { scene, step } = window.__ANIMALS__;
  let sheep = null; const farm = [];
  scene.traverse((o) => { if (o.name === 'sculptedSheepFlock') sheep = o; if (o.name.startsWith('hen_') || o.name === 'wildRabbit') farm.push(o); });
  const anim = sheep.geometry.getAttribute('aSheepAnim');
  const cases = {
    negFirst: [-0.004, -0.02, -0.05, 0.016, 0.016],
    negLong: Array(30).fill(-0.05),
    zero: Array(30).fill(0),
    clampMax: Array(200).fill(0.05),
    jitter: Array(400).fill(0).map((_, i) => (i % 7 === 0 ? -0.01 : i % 5 === 0 ? 0.05 : 0.016)),
  };
  const res = {};
  let t = 50;
  for (const [name, seq] of Object.entries(cases)) {
    let maxDip = 0, maxTurn = 0, nonFinite = 0, maxPose = 0;
    for (const dt of seq) {
      t += Math.max(dt, 0) + 1e-3; step(t, dt);
      for (let i = 0; i < anim.count; i++) {
        const x = anim.getX(i), y = anim.getY(i), w = anim.getW(i);
        if (![x, y, w].every(Number.isFinite)) nonFinite++;
        maxDip = Math.max(maxDip, Math.abs(x)); maxTurn = Math.max(maxTurn, Math.abs(y));
      }
      for (const o of farm) {
        const u = o.material.userData; // uniforms are closed over; read pose via mesh transform instead
        if (![o.position.x, o.position.y, o.position.z, o.rotation.y].every(Number.isFinite)) nonFinite++;
      }
    }
    res[name] = { maxDip: +maxDip.toFixed(3), maxTurn: +maxTurn.toFixed(3), nonFinite };
  }
  return res;
});
console.log(JSON.stringify(out, null, 1));
await browser.close();
