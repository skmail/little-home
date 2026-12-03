// Logs every linkProgram and every blocking status query >5 ms, with the call chain (needs an
// unminified build), to see which code links programs and which waits on them.
// Usage: node scratch/perf/link_trace.mjs <dist> [cpuRate] [query]
import fs from 'node:fs';
import path from 'node:path';
import { launch } from './lib.mjs';
const dist = path.resolve(process.argv[2]); const cpuRate = +(process.argv[3] ?? 4); const q = process.argv[4] ?? '';
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const { browser } = await launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
await page.route('http://scene.local/**', async (route) => {
  const p = new URL(route.request().url()).pathname; const f = path.join(dist, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
  else await route.fulfill({ status: 404, body: '' });
});
await page.addInitScript(() => {
  Error.stackTraceLimit = 60;
  const T = (window.__TRACE__ = []);
  const chain = () => new Error().stack.split('\n').slice(2).map((l) => (l.match(/at (?:async )?([\w$.<>]+)/) || [])[1]).filter((n) => n && !/^(Object|Array|Function|Promise)\./.test(n)).reverse().join('>');
  const P = WebGL2RenderingContext.prototype;
  const link = P.linkProgram;
  P.linkProgram = function (p) { T.push({ t: performance.now(), k: 'link', c: chain() }); return link.call(this, p); };
  for (const n of ['getProgramParameter', 'getShaderParameter', 'getProgramInfoLog', 'getShaderInfoLog']) {
    const o = P[n];
    P[n] = function (...a) { const s = performance.now(); const r = o.apply(this, a); const d = performance.now() - s; if (d > 5) T.push({ t: s, k: 'wait', ms: +d.toFixed(0), c: chain() }); return r; };
  }
});
const cdp = await ctx.newCDPSession(page);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
await page.goto(`http://scene.local/?probe=1${q}`);
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 600000, polling: 200 });
await page.waitForTimeout(3000);
const T = await page.evaluate(() => window.__TRACE__);
await browser.close();
// Group by the caller chain trimmed to the frames that tell the story.
if (process.env.RAW) for (const e of T.filter((e) => e.k === "link").slice(0, +process.env.RAW)) console.log(e.t.toFixed(0), e.c);
const key = (c) => c.split('>').filter((n) => /boot|warm|compile|render|update|assemble|build|frame|animate|getUniforms|onFirstUse|getProgram|setProgram|isReady|calib|medianFrameMs/i.test(n)).slice(0, 8).join('>');
const g = {};
for (const e of T) { const k = `${e.k} ${key(e.c)}`; g[k] ??= { n: 0, ms: 0 }; g[k].n++; g[k].ms += e.ms ?? 0; }
for (const [k, v] of Object.entries(g).sort((a, b) => b[1].ms - a[1].ms || b[1].n - a[1].n)) console.log(`${String(v.n).padStart(4)}  ${String(v.ms).padStart(6)} ms  ${k}`);
if (process.env.ROOTS) {
  const roots = {};
  for (const e of T) { const r = `${e.k} ${e.c.split('>').slice(0, 5).join('>')}`; roots[r] ??= { n: 0, ms: 0, t0: e.t, t1: e.t }; const x = roots[r]; x.n++; x.ms += e.ms ?? 0; x.t1 = e.t; }
  for (const [k, v] of Object.entries(roots)) console.log(`${String(v.n).padStart(4)} ${String(v.ms).padStart(6)} ms  t ${v.t0.toFixed(0)}-${v.t1.toFixed(0)}  ${k}`);
}
