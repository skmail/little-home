// Load-phase probe for the mobile "Warming optics" freeze.
// Phone emulation (390x844 @3x, touch, coarse pointer) + CDP CPU throttle, then logs:
//   - each loader label change (phase boundaries)
//   - every blocking shader status query (where a sync compile/link wait lands) with its duration
//   - long tasks (>50 ms) and rAF frame gaps for 6 s after the scene is ready
//   - programs count growth after ready (mid-session compiles)
// Usage: node scratch/perf/load_probe.mjs [dist_dir] [cpuRate] [query]
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, buildDist, launch } from './lib.mjs';

const dist = process.argv[2] ? path.resolve(process.argv[2]) : buildDist('dist_load');
const cpuRate = +(process.argv[3] ?? 4);
const query = process.argv[4] ?? '';
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png' };

const { browser } = await launch();
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
});
const page = await ctx.newPage();
page.on('pageerror', (e) => console.error('PAGEERROR', e.message));
await page.route('http://scene.local/**', async (route) => {
  const p = new URL(route.request().url()).pathname;
  const f = path.join(dist, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
  else await route.fulfill({ status: 404, body: '' });
});
await page.addInitScript(() => {
  const L = (window.__LOAD__ = { phases: [], waits: [], longtasks: [], frames: [], programs: [] });
  const t = () => performance.now();
  // Blocking status queries are where a sync compile/link stalls the main thread.
  for (const C of [WebGL2RenderingContext, WebGLRenderingContext]) {
    const P = C.prototype;
    for (const name of ['getProgramParameter', 'getShaderParameter', 'getProgramInfoLog', 'getShaderInfoLog']) {
      const orig = P[name];
      P[name] = function (...a) {
        const t0 = t();
        const r = orig.apply(this, a);
        const d = t() - t0;
        if (d > 0.5) L.waits.push({ at: +t0.toFixed(1), ms: +d.toFixed(1), fn: name, phase: L.phases.at(-1)?.label ?? 'pre' });
        return r;
      };
    }
  }
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) L.longtasks.push({ at: +e.startTime.toFixed(0), ms: +e.duration.toFixed(0), phase: L.phases.at(-1)?.label ?? 'pre' });
  }).observe({ type: 'longtask', buffered: true });
  document.addEventListener('DOMContentLoaded', () => {
    const el = document.getElementById('loader-status');
    if (!el) return;
    new MutationObserver(() => {
      const label = el.textContent;
      if (L.phases.at(-1)?.label !== label) L.phases.push({ at: +t().toFixed(0), label });
    }).observe(el, { childList: true, characterData: true, subtree: true });
  });
});

const cdp = await ctx.newCDPSession(page);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
const tNav = Date.now();
await page.goto(`http://scene.local/?probe=1${query}`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 600000, polling: 200 });
const readyWall = Date.now() - tNav;
// Watch the first 6 s of live frames and program growth.
const after = await page.evaluate(async () => {
  const L = window.__LOAD__;
  const r = window.__RENDERER__;
  const tReady = performance.now();
  const p0 = r.info.programs.length;
  await new Promise((res) => {
    let last = performance.now();
    const tick = (now) => {
      L.frames.push(+(now - last).toFixed(1));
      last = now;
      const n = r.info.programs.length;
      if (L.programs.length === 0 || L.programs.at(-1).n !== n) L.programs.push({ at: +(now - tReady).toFixed(0), n });
      if (now - tReady < 6000) requestAnimationFrame(tick);
      else res();
    };
    requestAnimationFrame(tick);
  });
  return { tReady: +tReady.toFixed(0), programsAtReady: p0, programsEnd: r.info.programs.length, buf: [r.getContext().drawingBufferWidth, r.getContext().drawingBufferHeight], genMs: window.__GEN_TIME_MS__ };
});
const L = await page.evaluate(() => window.__LOAD__);
await browser.close();

// Summaries.
const byPhase = {};
for (const w of L.waits) {
  const k = w.at > after.tReady ? 'AFTER READY' : w.phase;
  byPhase[k] ??= { n: 0, ms: 0, max: 0 };
  byPhase[k].n++; byPhase[k].ms += w.ms; byPhase[k].max = Math.max(byPhase[k].max, w.ms);
}
for (const v of Object.values(byPhase)) { v.ms = +v.ms.toFixed(0); v.max = +v.max.toFixed(0); }
const fr = L.frames.slice(1);
const sorted = fr.slice().sort((a, b) => a - b);
const out = {
  cpuRate, query, readyWall, ...after,
  phases: L.phases,
  shaderWaitsByPhase: byPhase,
  // A long task belongs to the phase it started in (the observer fires after it ends).
  longtasks: L.longtasks.filter((x) => x.ms >= 100).map((x) => ({ ...x, phase: L.phases.filter((p) => p.at <= x.at).at(-1)?.label ?? 'pre' })),
  maxLongtaskMs: Math.max(0, ...L.longtasks.map((x) => x.ms)),
  framesAfterReady: { n: fr.length, p50: sorted[Math.floor(fr.length * 0.5)], p95: sorted[Math.floor(fr.length * 0.95)], max: sorted.at(-1), over50: fr.filter((x) => x > 50).length, first20: fr.slice(0, 20) },
  programsTimeline: L.programs,
};
const tag = process.env.TAG ? `_${process.env.TAG}` : '';
const file = path.join(ROOT, 'scratch/perf', `load_${cpuRate}x${query.replace(/[^a-z]/gi, '_')}${tag}.json`);
fs.writeFileSync(file, JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
