// Farmyard animals + walk grid probe (drives the real app on the live dev server).
//  1. load errors / shader errors, generation time
//  2. walk grid as a top-down image with every animal marked (scratch/farmyard/grid*.png)
//  3. 120 s of fixed-dt animal time: worst clearance to scenery and to other animals, distance walked
//  4. close-ups of the hens and the rabbit, day and night pose (scratch/farmyard/*.png)
// Usage: node scratch/farmyard_probe.mjs   (URL=http://localhost:5174 by default)
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { chromium } from 'playwright-core';

const candidates = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
];
const executablePath = candidates.find((p) => fs.existsSync(p));
const base = process.env.URL || 'http://localhost:5174';
const outDir = path.resolve('scratch/farmyard');
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text().slice(0, 300)}`); });
await page.goto(`${base}/?capture`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 90000 });
await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const genMs = await page.evaluate(() => window.__GEN_TIME_MS__);
console.log(`gen time ${genMs} ms`);

// ---- 2. grid image ----
const N = 720, HALF = 9;
const grid = await page.evaluate(({ N, HALF }) => {
  const g = window.__ANIMALS__.walkGrid;
  const out = new Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x = -HALF + ((i + 0.5) / N) * HALF * 2;
    const z = -HALF + ((j + 0.5) / N) * HALF * 2;
    out[j * N + i] = g.clearance(x, z);
  }
  return out;
}, { N, HALF });

function readAnimals() {
  return page.evaluate(() => {
    const { scene } = window.__ANIMALS__;
    const out = [];
    const m = new scene.matrixWorld.constructor();
    scene.traverse((o) => {
      if (o.name === 'sculptedSheepFlock') {
        for (let i = 0; i < o.count; i++) {
          o.getMatrixAt(i, m);
          const e = m.elements;
          const s = Math.hypot(e[0], e[1], e[2]);
          out.push({ name: `sheep${i}`, x: e[12], z: e[14], r: 0.19 * s });
        }
      } else if (o.name.startsWith('hen_')) out.push({ name: o.name, x: o.position.x, z: o.position.z, r: 0.075 });
      else if (o.name === 'wildRabbit') out.push({ name: o.name, x: o.position.x, z: o.position.z, r: 0.07 });
    });
    return out;
  });
}
const animals0 = await readAnimals();

async function gridPng(file, x0, x1, z0, z1, animals, trails) {
  const W = 720;
  const H = Math.round((W * (z1 - z0)) / (x1 - x0));
  const px = Buffer.alloc(W * H * 3);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const x = x0 + ((i + 0.5) / W) * (x1 - x0);
    const z = z0 + ((j + 0.5) / H) * (z1 - z0);
    const gi = Math.floor(((x + HALF) / (HALF * 2)) * N);
    const gj = Math.floor(((z + HALF) / (HALF * 2)) * N);
    const c = gi >= 0 && gj >= 0 && gi < N && gj < N ? grid[gj * N + gi] : 0;
    const o = (j * W + i) * 3;
    if (c <= 0) { px[o] = 200; px[o + 1] = 40; px[o + 2] = 40; }
    else { const v = Math.round(60 + 195 * Math.min(1, c)); px[o] = v; px[o + 1] = v; px[o + 2] = v; }
  }
  const dot = (x, z, r, col) => {
    const ci = ((x - x0) / (x1 - x0)) * W, cj = ((z - z0) / (z1 - z0)) * H;
    const rp = Math.max(1.5, (r / (x1 - x0)) * W);
    for (let j = Math.floor(cj - rp); j <= cj + rp; j++) for (let i = Math.floor(ci - rp); i <= ci + rp; i++) {
      if (i < 0 || j < 0 || i >= W || j >= H) continue;
      const d = Math.hypot(i - ci, j - cj);
      if (d <= rp && d >= rp - 1.6) { const o = (j * W + i) * 3; px[o] = col[0]; px[o + 1] = col[1]; px[o + 2] = col[2]; }
    }
  };
  for (const t of trails || []) for (const p of t) {
    const i = Math.round(((p[0] - x0) / (x1 - x0)) * W), j = Math.round(((p[1] - z0) / (z1 - z0)) * H);
    if (i >= 0 && j >= 0 && i < W && j < H) { const o = (j * W + i) * 3; px[o] = 30; px[o + 1] = 90; px[o + 2] = 230; }
  }
  for (const a of animals) dot(a.x, a.z, a.r, a.name.startsWith('sheep') ? [20, 160, 60] : [240, 170, 0]);
  await sharp(px, { raw: { width: W, height: H, channels: 3 } }).png().toFile(path.join(outDir, file));
}
await gridPng('grid_full.png', -9, 9, -9, 9, animals0);

// ---- 3. fixed-dt motion soak ----
const STEPS = 3600, DT = 1 / 30;
const soak = await page.evaluate(({ STEPS, DT }) => {
  const { scene, walkGrid, step } = window.__ANIMALS__;
  const m = new scene.matrixWorld.constructor();
  let sheep = null; const others = [];
  scene.traverse((o) => {
    if (o.name === 'sculptedSheepFlock') sheep = o;
    if (o.name.startsWith('hen_') || o.name === 'wildRabbit') others.push(o);
  });
  const stats = new Map();
  const trails = new Map();
  const read = () => {
    const out = [];
    for (let i = 0; i < sheep.count; i++) {
      sheep.getMatrixAt(i, m);
      const e = m.elements;
      out.push({ name: `sheep${i}`, x: e[12], z: e[14], r: 0.19 * Math.hypot(e[0], e[1], e[2]) });
    }
    for (const o of others) out.push({ name: o.name, x: o.position.x, z: o.position.z, r: o.name === 'wildRabbit' ? 0.07 : 0.075 });
    return out;
  };
  // One warm-up step applies the one-time home relocations, so maxStep measures play only.
  let t = 1000;
  step(t, DT);
  let prev = read();
  for (let s = 0; s < STEPS; s++) {
    t += DT;
    step(t, DT);
    const cur = read();
    for (let k = 0; k < cur.length; k++) {
      const a = cur[k];
      const st = stats.get(a.name) || { minMargin: Infinity, walked: 0, minPair: Infinity, worstAt: null, maxStep: 0 };
      const margin = walkGrid.clearance(a.x, a.z) - a.r;
      if (margin < st.minMargin) { st.minMargin = margin; st.worstAt = [+a.x.toFixed(3), +a.z.toFixed(3)]; }
      const d = Math.hypot(a.x - prev[k].x, a.z - prev[k].z);
      st.walked += d;
      st.maxStep = Math.max(st.maxStep, d);
      for (let q = 0; q < cur.length; q++) if (q !== k) st.minPair = Math.min(st.minPair, Math.hypot(a.x - cur[q].x, a.z - cur[q].z) - a.r - cur[q].r);
      stats.set(a.name, st);
      if (s % 3 === 0) { const tr = trails.get(a.name) || []; tr.push([a.x, a.z]); trails.set(a.name, tr); }
    }
    prev = cur;
  }
  return { stats: [...stats.entries()], trails: [...trails.values()], final: prev };
}, { STEPS, DT });

console.log(`soak ${STEPS} steps @ ${DT.toFixed(4)} s`);
let fail = false;
for (const [name, s] of soak.stats) {
  const bad = s.minMargin < -0.036 || s.minPair < -0.01; // one grid cell of slack (0.035)
  if (bad) fail = true;
  console.log(`${bad ? 'FAIL' : 'ok  '} ${name.padEnd(11)} minClearanceMargin=${s.minMargin.toFixed(3)} at ${JSON.stringify(s.worstAt)} minGapToOtherAnimal=${s.minPair.toFixed(3)} walked=${s.walked.toFixed(2)} maxStep=${s.maxStep.toFixed(4)}`);
}
await gridPng('grid_yard.png', -3.3, 0.2, -1.0, 2.4, soak.final, soak.trails);
await gridPng('grid_sheep_castle.png', 4.6, 7.6, 1.2, 3.8, soak.final, soak.trails);
await gridPng('grid_sheep_upper.png', -1.4, 1.6, -6.6, -2.6, soak.final, soak.trails);
await gridPng('grid_sheep_front.png', 2.6, 4.8, 4.2, 6.4, soak.final, soak.trails);

// ---- 4. close-ups ----
await page.evaluate(() => { if (window.__LENS__?.uDofStrength) window.__LENS__.uDofStrength.value = 0; });
const final = Object.fromEntries(soak.final.map((a) => [a.name, a]));
const shoot = async (name, target, offset, fov) => {
  await page.evaluate(({ target, offset, fov }) => {
    const cam = window.__CAMERA__;
    const y = target[1];
    cam.position.set(target[0] + offset[0], y + offset[1], target[2] + offset[2]);
    cam.lookAt(target[0], y, target[2]);
    cam.fov = fov; cam.updateProjectionMatrix();
    window.__RENDER_FRAME__();
  }, { target, offset, fov });
  await page.screenshot({ path: path.join(outDir, `${name}.png`) });
};
const yOf = (a, dy) => page.evaluate(({ x, z, dy }) => {
  const s = window.__ANIMALS__.scene; let y = 0;
  s.traverse((o) => { if ((o.name.startsWith('hen_') || o.name === 'wildRabbit') && Math.abs(o.position.x - x) < 1e-6) y = o.position.y; });
  return y + dy;
}, { x: a.x, z: a.z, dy });
// Contact sheet per animal: four sides at 18 deg elevation, centre crops tiled 2x2.
async function sheet(file, names) {
  const tiles = [];
  const live = Object.fromEntries((await readAnimals()).map((a) => [a.name, a]));
  for (const n of names) {
    const a = live[n];
    const y = await yOf(a, 0.06);
    for (const az of [0, 1.5708, 3.1416, 4.7124]) {
      const d = 1.5;
      await page.evaluate(({ a, y, az, d }) => {
        const cam = window.__CAMERA__;
        cam.up.set(0, 1, 0);
        cam.position.set(a.x + Math.cos(az) * d * 0.95, y + d * 0.31, a.z + Math.sin(az) * d * 0.95);
        cam.lookAt(a.x, y, a.z);
        cam.fov = 12; cam.updateProjectionMatrix();
        window.__RENDER_FRAME__();
      }, { a, y, az, d });
      const png = await page.screenshot();
      tiles.push(await sharp(png).extract({ left: 440, top: 160, width: 400, height: 400 }).toBuffer());
    }
  }
  const comps = tiles.map((t, i) => ({ input: t, left: (i % 4) * 400, top: Math.floor(i / 4) * 400 }));
  await sharp({ create: { width: 1600, height: 400 * Math.ceil(tiles.length / 4), channels: 3, background: '#000' } }).composite(comps).png().toFile(path.join(outDir, file));
}
await sheet('sheet_hens_day.png', ['hen_russet', 'hen_cream']);
await sheet('sheet_rabbit_day.png', ['wildRabbit']);
// Night pose (lighting stays day in capture mode; this checks the settled pose only).
await page.evaluate(() => { const A = window.__ANIMALS__; A.setNight(1); let t = 5000; for (let i = 0; i < 300; i++) { t += 1 / 30; A.step(t, 1 / 30); } });
await sheet('sheet_all_nightpose.png', ['hen_russet', 'hen_cream']);
// Whole yard from the default-ish camera height to judge how they read at play distance.
const yard = final.hen_russet;
await shoot('yard_context', [yard.x + 0.3, 1.1, yard.z], [2.6, 2.0, 3.2], 35);

if (errors.length) { console.log('CONSOLE:'); for (const e of errors.slice(0, 12)) console.log('  ' + e); }
console.log(fail ? 'RESULT: FAIL' : 'RESULT: PASS');
await browser.close();
process.exit(fail ? 1 : 0);
