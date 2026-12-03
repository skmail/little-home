// CPU profile of the boot continuation after buildSceneAsync (the "Warming optics" block).
// Needs an unminified build: vite build --minify false --outDir scratch/perf/dist_load_nomin
// Usage: node scratch/perf/load_profile.mjs <dist> [cpuRate] [query]
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, launch } from './lib.mjs';
const dist = path.resolve(process.argv[2]);
const cpuRate = +(process.argv[3] ?? 4);
const query = process.argv[4] ?? '';
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.json': 'application/json' };
const { browser } = await launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
await page.route('http://scene.local/**', async (route) => {
  const p = new URL(route.request().url()).pathname;
  const f = path.join(dist, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
  else await route.fulfill({ status: 404, body: '' });
});
const cdp = await ctx.newCDPSession(page);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
await cdp.send('Profiler.enable');
await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
await cdp.send('Profiler.start');
await page.goto(`http://scene.local/?probe=1${query}`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 600000, polling: 200 });
await page.waitForTimeout(+(process.env.AFTER_MS ?? 0));
const { profile } = await cdp.send('Profiler.stop');
await browser.close();
const byId = new Map(profile.nodes.map((n) => [n.id, n]));
const parent = new Map();
for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const name = (n) => `${n.callFrame.functionName || '(anon)'} ${path.basename(n.callFrame.url)}:${n.callFrame.lineNumber + 1}`;
const stackOf = (id) => { const s = []; for (let x = id; x !== undefined; x = parent.get(x)) s.push(byId.get(x)); return s; };
const child = {}, self = {}, phaseAll = { boot: 0, build: 0 };
const cache = new Map();
for (let i = 0; i < profile.samples.length; i++) {
  const id = profile.samples[i];
  const dt = (profile.timeDeltas[i + 1] ?? 0) / 1000;
  let info = cache.get(id);
  if (!info) {
    const s = stackOf(id);
    const bootIdx = s.findIndex((n) => n.callFrame.functionName === 'boot');
    const inBuild = s.some((n) => n.callFrame.functionName === 'buildSceneAsync');
    info = { bootIdx, inBuild, s };
    cache.set(id, info);
  }
  if (info.bootIdx < 0) continue;
  if (info.inBuild) { phaseAll.build += dt; continue; }
  phaseAll.boot += dt;
  const c = info.bootIdx > 0 ? name(info.s[info.bootIdx - 1]) : '(boot self)';
  child[c] = (child[c] ?? 0) + dt;
  const sname = name(info.s[0]);
  self[sname] = (self[sname] ?? 0) + dt;
}
// Longest busy runs: consecutive samples that are not (idle)/(program), with the heaviest boot-level callee.
const runs = [];
let run = null;
for (let i = 0; i < profile.samples.length; i++) {
  const n = byId.get(profile.samples[i]);
  const dt = (profile.timeDeltas[i + 1] ?? 0) / 1000;
  const idle = n.callFrame.functionName === '(idle)' || n.callFrame.functionName === '(program)' || n.callFrame.functionName === '(garbage collector)' && false;
  if (idle) { if (run) { runs.push(run); run = null; } continue; }
  run ??= { ms: 0, fns: {} };
  run.ms += dt;
  const s = stackOf(profile.samples[i]);
  const key = s.slice(-6).reverse().map((x) => x.callFrame.functionName || '(anon)').slice(1, 6).join(' > ');
  run.fns[key] = (run.fns[key] ?? 0) + dt;
}
if (run) runs.push(run);
runs.sort((a, b) => b.ms - a.ms);
const runText = runs.slice(0, 6).map((r) => `${r.ms.toFixed(0)} ms\n` + Object.entries(r.fns).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `    ${v.toFixed(0).padStart(5)}  ${k}`).join('\n')).join('\n');
const top = (o, k) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, k).map(([n, v]) => `${v.toFixed(0).padStart(6)} ms  ${n}`).join('\n');
const out = `cpuRate ${cpuRate} ${query}\nboot-after-build ${phaseAll.boot.toFixed(0)} ms, inside buildSceneAsync ${phaseAll.build.toFixed(0)} ms\n\n-- direct callees of boot (after build) --\n${top(child, 25)}\n\n-- self time (after build) --\n${top(self, 25)}\n\n-- longest busy runs --\n${runText}\n`;
fs.writeFileSync(path.join(ROOT, 'scratch/perf', `load_profile_${cpuRate}x${query.replace(/[^a-z]/gi, '_')}.txt`), out);
console.log(out);
