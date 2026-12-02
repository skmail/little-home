// Cost of the aged-concrete shader on the modern building: build A (before) against build B (after).
// Use: node scratch/building_age_perf.mjs <distA> <distB>
// Serial GPU-synced frame time (1px readPixels after each frame, best of 6 rounds x 40 frames),
// rounds interleaved A/B so machine load hits both builds alike. Also renderer.info and scene build time.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const dists = { A: path.resolve(process.argv[2]), B: path.resolve(process.argv[3]) };
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const executablePath = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));

// The walker's reported view, and a close view where concrete fills most of the frame (worst case).
const views = {
  reported: { pos: [1.98, 2.02, 2.35], target: [-3.095, 2.399, 1.004], fov: 62 },
  closeWall: { pos: [-0.6, 1.5, 0.2], target: [-2.6, 1.3, -1.4], fov: 50 },
};

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'],
});
try {
  const pages = {};
  const out = {};
  for (const k of ['A', 'B']) {
    const page = await (await browser.newContext({ viewport: { width: 2560, height: 1288 }, deviceScaleFactor: 1 })).newPage();
    page.on('pageerror', (e) => console.log('PAGEERROR', k, e.message));
    await page.route('http://scene.local/**', async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      const filePath = path.join(dists[k], pathname === '/' ? '/index.html' : pathname);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        await route.fulfill({ status: 200, contentType: mime[path.extname(filePath)] || 'application/octet-stream', body: fs.readFileSync(filePath) });
      } else await route.fulfill({ status: 404, body: 'Not found' });
    });
    pages[k] = page;
  }
  // Build time: one page at a time. A page that loads while another page holds the GPU takes
  // about 3x longer (measured 2026-12-02: 12 s against 4.3 s, whichever build went second).
  for (const k of ['A', 'B']) {
    await pages[k].goto('http://scene.local/?capture=1&scene=modern&control=first', { waitUntil: 'load' });
    await pages[k].waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 90000 });
    out[k] = { genMs: await pages[k].evaluate(() => window.__GEN_TIME_MS__) };
    await pages[k].goto('about:blank');
  }
  for (const k of ['A', 'B']) {
    await pages[k].goto('http://scene.local/?capture=1&scene=modern&control=first', { waitUntil: 'load' });
    await pages[k].waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 90000 });
  }
  const round = (page, v) => page.evaluate((v) => {
    const renderer = window.__RENDERER__;
    const gl = renderer.getContext();
    const px = new Uint8Array(4);
    window.__SET_NIGHT__(0);
    window.__SET_CAMERA__(v.pos[0], v.pos[1], v.pos[2], v.target[0], v.target[1], v.target[2], v.fov);
    for (let i = 0; i < 4; i++) window.__RENDER_FRAME__();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const t0 = performance.now();
    for (let i = 0; i < 40; i++) { window.__RENDER_FRAME__(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
    const ms = (performance.now() - t0) / 40;
    return { ms, calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, programs: renderer.info.programs.length, textures: renderer.info.memory.textures };
  }, v);
  for (const [name, v] of Object.entries(views)) {
    const best = { A: Infinity, B: Infinity };
    const all = { A: [], B: [] };
    let last = {};
    for (let r = 0; r < 6; r++) {
      for (const k of r % 2 ? ['B', 'A'] : ['A', 'B']) {
        const res = await round(pages[k], v);
        best[k] = Math.min(best[k], res.ms);
        all[k].push(+res.ms.toFixed(2));
        last[k] = res;
      }
    }
    for (const k of ['A', 'B']) {
      out[k][name] = { bestMs: +best[k].toFixed(3), rounds: all[k], calls: last[k].calls, triangles: last[k].triangles, programs: last[k].programs, textures: last[k].textures };
    }
  }
  console.log(JSON.stringify(out, null, 1));
} finally {
  await browser.close();
}
