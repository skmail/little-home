import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const rawArgs = process.argv.slice(2);
const posArgs = [];
const flags = {};
for (const a of rawArgs) {
  if (a.startsWith('--')) {
    const eq = a.indexOf('=');
    if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
    else flags[a.slice(2)] = true;
  } else {
    posArgs.push(a);
  }
}

const OUT_PATH = posArgs[0] || 'renders/latest.png';
const MEASURE_FRAMES = Number(posArgs[1] || 45);
// Optional viewport, e.g. 2752x1536 to measure at the full reference resolution.
const [VW, VH] = (posArgs[2] || '1024x571').split('x').map(Number);
const EXTRA_QUERY = flags.query ? `&${flags.query}` : '';
const CAM_OVERRIDE = flags.cam ? flags.cam.split(',').map(Number) : null;
const NIGHT_VAL = flags.night !== undefined ? Number(flags.night) : null;
fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });

const distDir = path.resolve('dist');
const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.wasm': 'application/wasm',
};

const candidates = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];
const executablePath = candidates.find(p => fs.existsSync(p));

let browser;
try {
  browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [
      '--use-gl=angle',
      '--use-angle=metal',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--no-sandbox',
    ],
  });

  const context = await browser.newContext({
    viewport: { width: VW, height: VH },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();

  await page.route('http://local.app/**', async (route) => {
    const reqUrl = new URL(route.request().url());
    let pathname = reqUrl.pathname;
    if (pathname === '/' || pathname === '') pathname = '/index.html';
    const filePath = path.join(distDir, pathname);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      const ext = path.extname(filePath);
      await route.fulfill({
        status: 200,
        contentType: mimeTypes[ext] || 'application/octet-stream',
        body: fs.readFileSync(filePath),
      });
    } else {
      await route.fulfill({ status: 404, body: 'Not found' });
    }
  });

  const errors = [];
  page.on('pageerror', err => errors.push(String(err)));
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text());
  });

  await page.goto(`http://local.app/?capture=1${EXTRA_QUERY}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 15000 });
  if (NIGHT_VAL !== null && Number.isFinite(NIGHT_VAL)) {
    await page.evaluate((n) => window.__SET_NIGHT__?.(n), NIGHT_VAL);
  }
  if (CAM_OVERRIDE && CAM_OVERRIDE.length >= 6) {
    await page.evaluate((c) => window.__SET_CAMERA__?.(c[0], c[1], c[2], c[3], c[4], c[5], c[6]), CAM_OVERRIDE);
  }
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

  await page.screenshot({ path: OUT_PATH, type: 'png' });

  const perf = await page.evaluate(async (nFrames) => {
    const times = [];
    let last = performance.now();
    for (let i = 0; i < nFrames; i++) {
      await new Promise(r => requestAnimationFrame(r));
      const now = performance.now();
      times.push(now - last);
      last = now;
    }
    const sorted = [...times].sort((a, b) => a - b);
    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
    const cpuTimes = window.__CPU_FRAME_MS__ || [];
    const cpuAvg = cpuTimes.length ? cpuTimes.reduce((a, b) => a + b, 0) / cpuTimes.length : 0;
    // Serial probe: rAF is capped at the display rate, so it cannot show a frame cost below 16.7 ms.
    // Render back to back and force the GPU to finish each frame with a 1-pixel readback.
    const gl = window.__RENDERER__.getContext();
    const px = new Uint8Array(4);
    const one = () => { window.__RENDER_FRAME__(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
    for (let i = 0; i < 8; i++) one();
    const serial = [];
    for (let i = 0; i < 40; i++) { const s0 = performance.now(); one(); serial.push(performance.now() - s0); }
    serial.sort((a, b) => a - b);
    const info = window.__RENDERER__.info;
    return {
      serialFrameMs: +(serial.reduce((a, b) => a + b, 0) / serial.length).toFixed(2),
      serialP95Ms: +serial[Math.floor(serial.length * 0.95)].toFixed(2),
      drawCalls: info.render.calls,
      triangles: info.render.triangles,
      genTimeMs: window.__GEN_TIME_MS__ ?? null,
      avgFrameMs: +avg.toFixed(2),
      p95FrameMs: +p95.toFixed(2),
      cpuRenderMs: +cpuAvg.toFixed(2),
      rendererInfo: window.__RENDERER_INFO__ ?? null,
    };
  }, MEASURE_FRAMES);

  console.log(JSON.stringify({ outPath: OUT_PATH, perf, errors }, null, 2));
} finally {
  if (browser) await browser.close();
}
