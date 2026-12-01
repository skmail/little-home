// Farmyard cost: renderer.info with animals shown vs hidden, serial GPU-synced frame time (best of 5 rounds
// x 60 frames, 1px readPixels sync), and CPU cost of one animal update step (sheep + hens + rabbit).
import fs from 'node:fs';
import { chromium } from 'playwright-core';
const exe = [process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',process.env.HOME + '/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-angle=metal'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.goto('http://localhost:5174/?capture', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 90000 });
const r = await page.evaluate(() => {
  const { scene, step } = window.__ANIMALS__;
  const renderer = window.__RENDERER__;
  const gl = renderer.getContext();
  const px = new Uint8Array(4);
  let farm = null;
  scene.traverse((o) => { if (o.name === 'farmyardAnimals') farm = o; });
  let tris = 0;
  farm.traverse((o) => { if (o.isMesh) tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; });
  const measure = () => {
    window.__RENDER_FRAME__();
    const info = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, programs: renderer.info.programs.length };
    let best = Infinity;
    for (let round = 0; round < 5; round++) {
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const t0 = performance.now();
      for (let i = 0; i < 60; i++) { window.__RENDER_FRAME__(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
      best = Math.min(best, (performance.now() - t0) / 60);
    }
    return { ...info, msPerFrame: +best.toFixed(3) };
  };
  // Aim at the yard so the animals are on screen and shaded.
  const cam = window.__CAMERA__;
  cam.position.set(0.4, 3.0, 4.2); cam.lookAt(-1.6, 1.0, 0.9); cam.fov = 30; cam.updateProjectionMatrix();
  // Interleaved A/B (shown, hidden) rounds: a busy machine drifts, alternating cancels the drift.
  const runs = { shown: [], hidden: [] };
  for (let k = 0; k < 8; k++) {
    farm.visible = true; runs.shown.push(measure());
    farm.visible = false; runs.hidden.push(measure());
  }
  farm.visible = true;
  const med = (a) => { const v = a.map((m) => m.msPerFrame).sort((x, y) => x - y); return v[Math.floor(v.length / 2)]; };
  const shown = { ...runs.shown[0], msPerFrame: med(runs.shown) };
  const hidden = { ...runs.hidden[0], msPerFrame: med(runs.hidden) };
  const pairDiffs = runs.shown.map((m, i) => +(m.msPerFrame - runs.hidden[i].msPerFrame).toFixed(3));
  // CPU: 600 update steps, best of 3 rounds.
  let bestStep = Infinity, t = 9000;
  for (let round = 0; round < 3; round++) {
    const t0 = performance.now();
    for (let i = 0; i < 600; i++) { t += 1 / 60; step(t, 1 / 60); }
    bestStep = Math.min(bestStep, ((performance.now() - t0) / 600) * 1000);
  }
  return { farmTriangles: tris, shown, hidden, pairDiffs, updateStepMicroseconds: +bestStep.toFixed(1) };
});
console.log(JSON.stringify(r, null, 1));
await browser.close();
