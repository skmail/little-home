// Dumps every mesh in the live scene: name, instance count, typical per-instance footprint and height.
// Used to decide which meshes block animal movement (rocks, props) and which do not (grass, flowers).
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const candidates = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
];
const executablePath = candidates.find((p) => fs.existsSync(p));
const url = process.env.URL || 'http://localhost:5174/?capture';

const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-angle=metal', '--enable-webgl'] });
const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 60000 });

const rows = await page.evaluate(() => {
  const scene = window.__SCENE__;
  const out = [];
  scene.updateMatrixWorld(true);
  scene.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry;
    if (!g.boundingBox) g.computeBoundingBox();
    const bb = g.boundingBox;
    const chain = [];
    for (let p = o; p && p !== scene; p = p.parent) if (p.name) chain.push(p.name);
    const n = o.isInstancedMesh ? o.count : 1;
    const box = bb.clone();
    const m = o.matrixWorld.clone();
    const sizes = [];
    const tmp = m.clone();
    const inst = new o.matrixWorld.constructor();
    const step = Math.max(1, Math.floor(n / 200));
    let minY = Infinity, maxY = -Infinity, minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < n; i += step) {
      if (o.isInstancedMesh) { o.getMatrixAt(i, inst); tmp.multiplyMatrices(m, inst); } else tmp.copy(m);
      box.copy(bb).applyMatrix4(tmp);
      sizes.push([box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z]);
      minY = Math.min(minY, box.min.y); maxY = Math.max(maxY, box.max.y);
      minX = Math.min(minX, box.min.x); maxX = Math.max(maxX, box.max.x);
      minZ = Math.min(minZ, box.min.z); maxZ = Math.max(maxZ, box.max.z);
    }
    sizes.sort((a, b) => Math.max(a[0], a[2]) - Math.max(b[0], b[2]));
    const med = sizes[Math.floor(sizes.length / 2)];
    out.push({
      name: chain.join('<') || '(anon)',
      n,
      cast: o.castShadow,
      vis: o.visible,
      med: med.map((v) => +v.toFixed(3)),
      ext: [minX, maxX, minZ, maxZ, minY, maxY].map((v) => +v.toFixed(2)),
    });
  });
  return out;
});
for (const r of rows) console.log(`${r.cast ? 'C' : '-'}${r.vis ? 'V' : '-'} n=${String(r.n).padStart(6)} med=${JSON.stringify(r.med)} ext=${JSON.stringify(r.ext)} ${r.name}`);
if (errors.length) console.log('ERRORS', errors.slice(0, 5));
await browser.close();
