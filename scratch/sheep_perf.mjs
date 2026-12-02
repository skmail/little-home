// Sheep cost probe: frame time and renderer.info with one sheep filling the view (worst case for
// the fleece shader), interleaved A/B over the given builds, best of 3 rounds.
// Use: node scratch/sheep_perf.mjs <distA> <distB> ...
// Rung: serial render + gl.finish() on the real GPU, headless (no vsync floor); not a device test.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };
const exe = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));
const dists = process.argv.slice(2).map((d) => path.resolve(d));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'] });
const best = {};
try {
  for (let round = 0; round < 3; round++) {
    for (const distDir of dists) {
      const page = await (await browser.newContext({ viewport: { width: 2560, height: 1288 }, deviceScaleFactor: 1 })).newPage();
      await page.route('http://scene.local/**', async (route) => {
        const pn = new URL(route.request().url()).pathname;
        const fp = path.join(distDir, pn === '/' ? '/index.html' : pn);
        if (fs.existsSync(fp) && fs.statSync(fp).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(fp)] || 'application/octet-stream', body: fs.readFileSync(fp) });
        else await route.fulfill({ status: 404, body: '' });
      });
      await page.goto('http://scene.local/?capture=1&scene=modern&control=first', { waitUntil: 'load' });
      await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 60000 });
      const r = await page.evaluate(() => {
        const inst = window.__SCENE__.getObjectByName('sculptedSheepFlock');
        const m = inst.matrixWorld.clone(), l = m.clone();
        inst.getMatrixAt(1, l);
        m.multiply(l);
        const e = m.elements;
        const len = Math.hypot(e[0], e[2]);
        const fx = e[0] / len, fz = e[2] / len;
        // 0.3 units in front of the face, looking at the chest: the fleece fills most of the frame.
        window.__SET_CAMERA__(e[12] + fx * 0.42, e[13] + 0.24, e[14] + fz * 0.42, e[12], e[13] + 0.18, e[14], 62);
        const gl = window.__RENDERER__.getContext();
        for (let i = 0; i < 20; i++) { window.__RENDER_FRAME__(); gl.finish(); }
        const t = [];
        for (let i = 0; i < 120; i++) { const t0 = performance.now(); window.__RENDER_FRAME__(); gl.finish(); t.push(performance.now() - t0); }
        t.sort((a, b) => a - b);
        const info = window.__RENDERER__.info.render;
        return { p50: t[60], p95: t[114], calls: info.calls, tris: info.triangles };
      });
      const k = path.basename(distDir);
      if (!best[k] || r.p50 < best[k].p50) best[k] = r;
      await page.close();
    }
  }
} finally {
  await browser.close();
}
for (const [k, r] of Object.entries(best)) console.log(`${k}: frame p50 ${r.p50.toFixed(2)} ms  p95 ${r.p95.toFixed(2)} ms  calls ${r.calls}  triangles ${r.tris}`);
