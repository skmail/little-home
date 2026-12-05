// Walk the first-person walker straight at a spruce trunk from 8 directions; report where it stops and
// how far the eye is from the boughs: along the view (as the debug note does) and the nearest on screen.
// TRACE=1 prints the radial speed of the first approach.
// Usage: node scratch/foliage/spruce_walk_in.mjs [x,z near the tree] [shot.png] [url]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
const [nearS = '-3.807,-0.908', shotPath = '', base = 'http://localhost:5173/'] = process.argv.slice(2);
const near = nearS.split(',').map(Number);
const executablePath = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 644 } });
let navs = 0;
page.on('framenavigated', (f) => { if (f === page.mainFrame()) navs++; });
page.on('pageerror', (e) => console.log('pageerror', e.message));
await page.goto(`${base}?scene=train&effect=granite&control=first&probe`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__FP__ && window.__CAMERA__ && window.__SCENE__, null, { timeout: 120000 });
await page.waitForTimeout(3000);
if (shotPath) await page.exposeFunction('__SHOT__', async (k) => { await page.screenshot({ path: shotPath.replace(/\.png$/, `_${k}.png`) }); });
const res = await page.evaluate(async ({ near, trace }) => {
  const THREE = await import('/node_modules/.vite/deps/three.js').catch(() => null) || window.__THREE__;
  const fp = window.__FP__, camera = window.__CAMERA__, scene = window.__SCENE__;
  const pine = scene.getObjectByName('pineBoughs');
  const m = new pine.matrixWorld.constructor();
  const v = camera.position.clone();
  // The trunk: the tier nearest the given point, then all tiers of that tree (same trunk within 0.12).
  let best = null;
  for (let i = 0; i < pine.count; i++) {
    pine.getMatrixAt(i, m); v.setFromMatrixPosition(m.premultiply(pine.matrixWorld));
    const d = Math.hypot(v.x - near[0], v.z - near[1]);
    if (!best || d < best.d) best = { d, x: v.x, z: v.z };
  }
  const tx = best.x, tz = best.z;
  const ray = new camera.position.constructor();
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  const out = [];
  const speeds = [];
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    const sx = tx + Math.cos(a) * 2.5, sz = tz + Math.sin(a) * 2.5;
    const yaw = Math.atan2(-(tx - sx), -(tz - sz));
    fp.setPose(sx, 2.2, sz, yaw, 0);
    for (let i = 0; i < 150; i++) fp.stepInput(1 / 60, {});
    if (!fp.getState().grounded) { out.push({ dir: k, note: "not grounded" }); continue; }
    let minD = Infinity;
    let prevD = null;
    for (let i = 0; i < 240; i++) {
      fp.stepInput(1 / 60, { forward: 1 });
      const st = fp.getState();
      const dNow = Math.hypot(st.x - tx, st.z - tz);
      minD = Math.min(minD, dNow);
      // TRACE: the radial speed toward the trunk each frame, to see the stop ease in (no jerk).
      if (trace && k === 0) speeds.push(+(((prevD ?? dNow) - dNow) * 60).toFixed(3));
      prevD = dNow;
    }
    await frame(); await frame();
    if (window.__SHOT__) await window.__SHOT__(k);
    const st = fp.getState();
    const rc = new (await import('/node_modules/.vite/deps/three.js')).Raycaster();
    const dir = new camera.position.constructor(); camera.getWorldDirection(dir);
    rc.set(camera.position, dir); rc.far = 3;
    const hit = rc.intersectObject(pine, false)[0];
    // Nearest bough on screen: a 24 x 12 grid of rays through the camera frustum. The CPU raycast does
    // not see the shader push, so boughs swung aside still count (worst case).
    let nearest = Infinity;
    rc.far = 1.5;
    for (let j = 0; j < 288; j++) {
      rc.setFromCamera({ x: ((j % 24) + 0.5) / 12 - 1, y: (Math.floor(j / 24) + 0.5) / 6 - 1 }, camera);
      const h = rc.intersectObject(pine, false)[0];
      if (h) nearest = Math.min(nearest, h.distance);
    }
    out.push({ dir: k, stop: +Math.hypot(st.x - tx, st.z - tz).toFixed(2), closest: +minD.toFixed(2), alongView: hit ? +hit.distance.toFixed(2) : null, nearestOnScreen: nearest === Infinity ? null : +nearest.toFixed(2) }); if (0) out.push({ dir: k, stopFromTrunk: +Math.hypot(st.x - tx, st.z - tz).toFixed(2), closest: +minD.toFixed(2), alongView: hit ? +hit.distance.toFixed(2) : null, nearestBough: nearest === Infinity ? null : +nearest.toFixed(2) });
  }
  return { trunk: [+tx.toFixed(2), +tz.toFixed(2)], out, speeds };
}, { near, trace: !!process.env.TRACE });
console.log('trunk', res.trunk);
if (res.speeds.length) {
  const sp = res.speeds;
  let maxJump = 0;
  for (let i = 42; i < sp.length; i++) maxJump = Math.max(maxJump, Math.abs(sp[i] - 2 * sp[i - 1] + sp[i - 2]));
  console.log('radial speed (u/s), every 10th frame of dir 0:', sp.filter((_, i) => i % 10 === 0).join(' '));
  console.log('max |second difference| of speed after cruise (frame 42+, u/s per frame):', maxJump.toFixed(3));
}
for (const o of res.out) console.log(JSON.stringify(o));
if (navs > 1) console.log('WARNING: page reloaded mid-probe');
await browser.close();
