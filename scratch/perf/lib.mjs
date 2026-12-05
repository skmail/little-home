// Shared parts of the 120 fps probes (scratch/perf120.mjs, scratch/perf120_drill.mjs).
// Instrument: a headless Chrome on ANGLE metal (the real GPU) at the Retina size, one whole live
// frame stepped by hand. Two clocks per run:
//   gpu  = GPU time the probe's own GPU process used, from the IO registry (AGX "AppUsage"
//          accumulatedGPUTime). Other apps on the same GPU do not change it. This is the number to trust.
//   wall = time around each frame with a 1px readPixels sync. Valid only on a quiet GPU
//          (measured 2026-12-02: iTerm2 + WindowServer + Antigravity held 94 % and doubled it).
import { chromium } from 'playwright-core';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '../..');
// Built-in Liquid Retina XDR: 1512x982 pt at devicePixelRatio 2, 120 Hz.
// PROBE_SCALE=0.5 halves the viewport (fill-bound costs drop ~4x, vertex-bound ones stay).
const SCALE = +(process.env.PROBE_SCALE || 1);
export const VIEW = { width: Math.round(1512 * SCALE), height: Math.round(982 * SCALE) };
export const FRAME_BUDGET_MS = 1000 / 120;

// The scenes, read from src/scene/params.ts (SCENE_VARIANTS), so a new scene is in every probe.
export const SCENES = JSON.parse(
  /SCENE_VARIANTS = (\[[^\]]*\])/.exec(fs.readFileSync(path.join(ROOT, 'src/scene/params.ts'), 'utf8'))[1].replace(/'/g, '"')
);
// Per scene: <scene>-orbit, <scene>-orbit-night, <scene>-walk. The first scene is the default (no ?scene=).
export const CASES = Object.fromEntries(
  SCENES.flatMap((s, i) => {
    const q = i === 0 ? '' : `&scene=${s}`;
    return [[`${s}-orbit`, { q }], [`${s}-orbit-night`, { q, night: 1 }], [`${s}-walk`, { q: `${q}&control=first` }]];
  })
);

const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.json': 'application/json' };
const executablePath = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));

/** Builds the working tree into scratch/perf/<name> and returns the folder. */
export function buildDist(name = 'dist_now') {
  const out = path.join(ROOT, 'scratch/perf', name);
  execSync(`node_modules/.bin/vite build --outDir ${JSON.stringify(out)} --emptyOutDir --logLevel error`, { cwd: ROOT, stdio: 'inherit' });
  return out;
}

/** GPU time per process in ns, summed over its Metal clients. */
function gpuTimes() {
  const text = execSync('ioreg -r -c IOAccelerator -l -w 0', { maxBuffer: 1 << 26 }).toString();
  const acc = new Map();
  // One block per user client. Inside a block "AppUsage" comes before "IOUserClientCreator".
  for (const block of text.split('+-o ')) {
    const m = block.match(/"IOUserClientCreator" = "pid (\d+), ([^"]*)"/);
    if (!m) continue;
    let ns = 0;
    for (const t of block.matchAll(/"accumulatedGPUTime"=(\d+)/g)) ns += +t[1];
    const pid = +m[1];
    acc.set(pid, { name: m[2], ns: (acc.get(pid)?.ns ?? 0) + ns });
  }
  return acc;
}

/** Who holds the GPU now: share of wall time per process over `ms`. */
export async function gpuLoad(ms = 1500) {
  const a = gpuTimes();
  await new Promise((r) => setTimeout(r, ms));
  const b = gpuTimes();
  const rows = [];
  for (const [pid, v] of b) {
    const pct = ((v.ns - (a.get(pid)?.ns ?? 0)) / 1e6 / ms) * 100;
    if (pct >= 1) rows.push({ pid, name: v.name, pct: +pct.toFixed(1) });
  }
  rows.sort((x, y) => y.pct - x.pct);
  return { total: +rows.reduce((s, r) => s + r.pct, 0).toFixed(1), rows };
}

const gpuProcessPids = () =>
  execSync('ps -Ao pid=,command=').toString().split('\n')
    .filter((l) => l.includes('--type=gpu-process'))
    .map((l) => +l.trim().split(/\s+/)[0]);

/** Launches the browser and finds its GPU process, so its GPU time can be read. */
export async function launch() {
  const before = new Set(gpuProcessPids());
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'],
  });
  let gpuPid = null;
  for (let i = 0; i < 50 && gpuPid === null; i++) {
    gpuPid = gpuProcessPids().find((p) => !before.has(p)) ?? null;
    if (gpuPid === null) await new Promise((r) => setTimeout(r, 100));
  }
  if (gpuPid === null) throw new Error('GPU process of the probe browser not found');
  return { browser, gpuNs: () => gpuTimes().get(gpuPid)?.ns ?? 0 };
}

/**
 * Opens one live page (?probe=1) of a dist folder, waits for the scene, stops the page's own rAF
 * loop (so only stepped frames reach the GPU, and the live resolution scaling and auto-orbit stay
 * out of the measurement), and pins the mode's start camera.
 */
// opts.before(page): called before navigation (attach worker / console listeners).
export async function openCase(browser, dist, caseName, opts = {}) {
  const c = CASES[caseName];
  if (!c) throw new Error(`unknown case ${caseName}; one of ${Object.keys(CASES).join(', ')}`);
  const page = await (await browser.newContext({ viewport: VIEW, deviceScaleFactor: 2 })).newPage();
  page.on('pageerror', (e) => console.error('PAGEERROR', caseName, e.message));
  opts.before?.(page);
  await page.route('http://scene.local/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const filePath = path.join(dist, pathname === '/' ? '/index.html' : pathname);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      await route.fulfill({ status: 200, contentType: mime[path.extname(filePath)] || 'application/octet-stream', body: fs.readFileSync(filePath) });
    } else await route.fulfill({ status: 404, body: 'Not found' });
  });
  // opts.query appends parameters, e.g. '&effect=granite' (scratch/look/look.mjs).
  await page.goto(`http://scene.local/?probe=1${c.q}${opts.query ?? ''}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 120000 });
  await page.waitForTimeout(1200);
  const info = await page.evaluate((night) => {
    window.requestAnimationFrame = () => 0;
    if (night) window.__SET_NIGHT__(night);
    const c = window.__CAMERA__;
    const d = c.getWorldDirection(c.position.clone());
    window.__PROBE_CAM__ = [c.position.x, c.position.y, c.position.z, c.position.x + d.x * 20, c.position.y + d.y * 20, c.position.z + d.z * 20, c.fov];
    const gl = window.__RENDERER__.getContext();
    const px = new Uint8Array(4);
    let now = performance.now();
    // Steps n whole live frames on a fixed 120 Hz clock; sync waits for the GPU after each frame.
    window.__PROBE_STEP__ = (n, sync) => {
      window.__SET_CAMERA__(...window.__PROBE_CAM__);
      const times = new Array(n);
      for (let i = 0; i < n; i++) {
        const t0 = performance.now();
        now += 1000 / 120;
        window.__STEP_FRAME__(now);
        if (sync) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        times[i] = performance.now() - t0;
      }
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return times;
    };
    return { genMs: window.__GEN_TIME_MS__ };
  }, c.night || 0);
  await page.waitForTimeout(200);
  return { page, ...info };
}

/**
 * One measurement: `frames` stepped frames. Returns GPU ms per frame (load-immune), the wall
 * times per frame, and renderer.info for the last frame.
 */
export async function measure(page, gpuNs, frames = 60) {
  await page.evaluate(() => { window.__PROBE_STEP__(4, true); });
  const n0 = gpuNs();
  const res = await page.evaluate((frames) => {
    const times = window.__PROBE_STEP__(frames, true);
    const r = window.__RENDERER__;
    const gl = r.getContext();
    return {
      times,
      dpr: r.getPixelRatio(),
      buf: [gl.drawingBufferWidth, gl.drawingBufferHeight],
      calls: r.info.render.calls,
      triangles: r.info.render.triangles,
      programs: r.info.programs.length,
      textures: r.info.memory.textures,
      geometries: r.info.memory.geometries,
    };
  }, frames);
  // The registry counter lags the last command buffer by a moment.
  await new Promise((r) => setTimeout(r, 60));
  const gpu = (gpuNs() - n0) / 1e6 / frames;
  return { gpu, ...res };
}

export const quantile = (arr, p) => {
  const s = arr.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
};
