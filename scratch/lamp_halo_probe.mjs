// Lamp halo probe: shoots each emissive lamp close-up (first-person distance) at day and night.
// Use: node scratch/lamp_halo_probe.mjs <distDir> <outDir> [scene=modern|classic]
// Prints, per shot, the bloom footprint around the lamp: pixels outside the lamp surface
// that are brighter than the same shot's background (a halo makes this number large).
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const distDir = path.resolve(process.argv[2] || 'dist');
const outDir = process.argv[3] || 'scratch/lamp_halo';
const sceneName = process.argv[4] || 'modern';
fs.mkdirSync(outDir, { recursive: true });
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const executablePath = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'],
});
try {
  const [vw, vh] = (process.env.VIEW || '1280x800').split('x').map(Number);
  const dpr = Number(process.env.DPR || 1);
  const page = await (await browser.newContext({ viewport: { width: vw, height: vh }, deviceScaleFactor: dpr })).newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  await page.route('http://scene.local/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const filePath = path.join(distDir, pathname === '/' ? '/index.html' : pathname);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      await route.fulfill({ status: 200, contentType: mime[path.extname(filePath)] || 'application/octet-stream', body: fs.readFileSync(filePath) });
    } else await route.fulfill({ status: 404, body: 'Not found' });
  });
  await page.goto(`http://scene.local/?capture=1&scene=${sceneName}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 60000 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.evaluate(() => { window.__LENS__.uDofStrength.value = 0; });

  // Lamps = small vertex clusters inside meshes with a strong emissive material
  // (the builders merge all lamps of one material into one mesh).
  const lamps = await page.evaluate(() => {
    const out = [];
    const v = new window.__SCENE__.position.constructor();
    window.__SCENE__.updateMatrixWorld(true);
    window.__SCENE__.traverse((o) => {
      const m = o.material;
      if (!o.isMesh || !m || !m.emissive || !(m.emissiveIntensity >= 1) || m.emissive.getHex() === 0) return;
      const pos = o.geometry.attributes.position;
      const clusters = [];
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
        let c = clusters.find((k) => Math.hypot(k.x / k.n - v.x, k.y / k.n - v.y, k.z / k.n - v.z) < 0.12);
        if (!c) clusters.push((c = { x: 0, y: 0, z: 0, n: 0, min: [1e9, 1e9, 1e9], max: [-1e9, -1e9, -1e9] }));
        c.x += v.x; c.y += v.y; c.z += v.z; c.n++;
        [v.x, v.y, v.z].forEach((q, a) => { c.min[a] = Math.min(c.min[a], q); c.max[a] = Math.max(c.max[a], q); });
      }
      for (const c of clusters) {
        const size = Math.hypot(c.max[0] - c.min[0], c.max[1] - c.min[1], c.max[2] - c.min[2]);
        out.push({ name: m.emissive.getHexString(), pos: [c.x / c.n, c.y / c.n, c.z / c.n], r: size / 2, e: m.emissiveIntensity, n: c.n });
      }
    });
    return out.filter((l) => l.r < 0.2).sort((a, b) => b.e - a.e);
  });
  console.log(`${lamps.length} emissive lamp meshes`);
  for (const l of lamps) console.log(' ', l.name, l.pos.map((v) => v.toFixed(2)).join(','), 'r', l.r.toFixed(3), 'e', l.e.toFixed(2), 'verts', l.n);

  // HERO=1 also shoots the default camera at day and night (whole-scene before/after compare).
  if (process.env.HERO) {
    for (const night of [0, 1]) {
      await page.evaluate((n) => { window.__SET_NIGHT__(n); window.__RENDER_FRAME__(); }, night);
      await page.screenshot({ path: path.join(outDir, `${sceneName}_hero_night${night}.png`), type: 'png' });
    }
  }

  const only = process.env.ONLY ? process.env.ONLY.split(',').map(Number) : lamps.map((_, i) => i).slice(0, 6);
  for (const i of only) {
    const l = lamps[i];
    if (!l) continue;
    for (const night of [0, 1]) {
      // Eye below and to the side of the lamp, at a walking distance.
      const d = Number(process.env.DIST || 0.55);
      // UP=<factor> puts the eye above (+) or below (-) the lamp; ceiling lamps need -, garden lamps +.
      const eye = [l.pos[0] + d * 0.55, l.pos[1] + d * Number(process.env.UP || -0.62), l.pos[2] + d * 0.55];
      await page.evaluate(({ eye, pos, night }) => {
        window.__SET_NIGHT__(night);
        window.__SET_CAMERA__(eye[0], eye[1], eye[2], pos[0], pos[1], pos[2], 60);
        window.__RENDER_FRAME__();
      }, { eye, pos: l.pos, night });
      const file = path.join(outDir, `${sceneName}_lamp${i}_night${night}.png`);
      await page.screenshot({ path: file, type: 'png' });
      console.log('shot', file);
    }
  }
} finally {
  await browser.close();
}
