// CPU profile of the main thread between two loader labels: self time by function (and by native
// bucket: GC, program, idle). Marker functions run when each label appears and anchor the window.
// Use: node scratch/perf/window_profile.mjs <dist> <query> <fromLabelPrefix> [<toLabelPrefix>=Ready] [--top=20] [--tasks=3]
//   <toLabelPrefix> END: to the end of the profile; --post=MS: profile MS ms after ready (default 1500).
//   --cpu=N: main-thread CPU throttle rate.
//   --gaps=MS: each frame gap over MS ms in the window (rAF log), with inclusive time by function.
//   --tasks=N: also the N longest tasks (runs of samples between idle), each with inclusive time by function.
//   Needs an unminified build for names (vite build --minify false --outDir scratch/perf/dist_nomin).
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { VIEW } from './lib.mjs';
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const [distArg, query, fromL, toL = 'Ready'] = args;
const top = +((process.argv.find((a) => a.startsWith('--top=')) || '--top=20').slice(6));
const dist = path.resolve(distArg);
const executablePath = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--no-sandbox'] });
try {
  const page = await (await browser.newContext({ viewport: VIEW, deviceScaleFactor: 2 })).newPage();
  const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
  await page.route('http://scene.local/**', async (route) => {
    const p = new URL(route.request().url()).pathname;
    const f = path.join(dist, p === '/' ? '/index.html' : p);
    if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
    else await route.fulfill({ status: 404, body: '' });
  });
  await page.addInitScript(([fromL, toL]) => {
    window.__FR__ = [];
    const fr = (t) => { window.__FR__.push(performance.now()); requestAnimationFrame(fr); };
    requestAnimationFrame(fr);
    window.__MARK_A__ = function __MARK_A__() { window.__MA__ = performance.now(); const t = performance.now(); while (performance.now() - t < 2); };
    window.__MARK_B__ = function __MARK_B__() { const t = performance.now(); while (performance.now() - t < 2); };
    let a = false, b = false;
    const check = () => {
      const l = document.getElementById('loader-status')?.textContent || '';
      if (!a && l.startsWith(fromL)) { a = true; window.__MARK_A__(); }
      if (a && !b && l.startsWith(toL)) { b = true; window.__MARK_B__(); }
    };
    new MutationObserver(check).observe(document, { subtree: true, childList: true, characterData: true });
  }, [fromL, toL]);
  const cdp = await page.context().newCDPSession(page);
  // --cpu=N: main-thread CPU throttle (the phone probe uses 4).
  const cpu = +((process.argv.find((a) => a.startsWith('--cpu=')) || '--cpu=1').slice(6));
  if (cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
  await cdp.send('Profiler.start');
  await page.goto(`http://scene.local/?probe=1${query}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 180000 });
  // --post=MS: how long to keep profiling after ready (default 1500).
  await page.waitForTimeout(+((process.argv.find((a) => a.startsWith('--post=')) || '--post=1500').slice(7)));
  const { profile } = await cdp.send('Profiler.stop');
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  let t = profile.startTime;
  const times = profile.timeDeltas.map((d) => (t += d));
  const name = (n) => n.callFrame.functionName || `(${n.callFrame.url.split('/').pop() || 'native'})`;
  let ta = Infinity, tb = Infinity;
  profile.samples.forEach((id, i) => {
    const nm = name(byId.get(id));
    if (nm === '__MARK_A__') ta = Math.min(ta, times[i]);
    if (nm === '__MARK_B__') tb = Math.min(tb, times[i]);
  });
  // toLabel END: the window runs to the end of the profile.
  if (toL === 'END') tb = times[times.length - 1];
  if (!isFinite(ta) || !isFinite(tb)) { console.log('markers not found', ta, tb); process.exit(1); }
  const self = new Map();
  let total = 0;
  profile.samples.forEach((id, i) => {
    if (times[i] < ta || times[i] >= tb || i + 1 >= times.length) return;
    const dt = (times[i + 1] - times[i]) / 1000;
    const n = byId.get(id);
    const key = `${name(n)}${n.callFrame.lineNumber >= 0 ? ':' + (n.callFrame.lineNumber + 1) : ''}`;
    self.set(key, (self.get(key) ?? 0) + dt);
    total += dt;
  });
  console.log(`window "${fromL}" -> "${toL}": ${((tb - ta) / 1000).toFixed(0)} ms, sampled ${total.toFixed(0)} ms`);
  for (const [k, v] of [...self].sort((x, y) => y[1] - x[1]).slice(0, top)) console.log(`  ${v.toFixed(1).padStart(7)} ms  ${k}`);
  const gapMs = +((process.argv.find((a) => a.startsWith('--gaps=')) || '--gaps=0').slice(7));
  if (gapMs > 0) {
    const { fr, ma } = await page.evaluate(() => ({ fr: window.__FR__, ma: window.__MA__ }));
    const off = ta - ma * 1000; // profile µs = performance.now() ms * 1000 + off
    const parent = new Map();
    for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
    for (let k = 1; k < fr.length; k++) {
      const g0 = fr[k - 1] * 1000 + off, g1 = fr[k] * 1000 + off;
      if (g1 < ta || g0 >= tb || fr[k] - fr[k - 1] < gapMs) continue;
      const incl = new Map();
      profile.samples.forEach((id, i) => {
        if (times[i] < g0 || times[i] >= g1 || i + 1 >= times.length) return;
        const dt = (times[i + 1] - times[i]) / 1000;
        const seen = new Set();
        for (let nid = id; nid !== undefined; nid = parent.get(nid)) {
          const nm = name(byId.get(nid));
          if (seen.has(nm)) continue;
          seen.add(nm);
          incl.set(nm, (incl.get(nm) ?? 0) + dt);
        }
      });
      console.log(`gap ${(fr[k] - fr[k - 1]).toFixed(0)} ms at +${((g0 - ta) / 1000).toFixed(0)} ms:`);
      for (const [kk, v] of [...incl].sort((x, y) => y[1] - x[1]).slice(0, top)) console.log(`  ${v.toFixed(1).padStart(7)} ms  ${kk}`);
    }
  }
  const nTasks = +((process.argv.find((a) => a.startsWith('--tasks=')) || '--tasks=0').slice(8));
  if (nTasks > 0) {
    const parent = new Map();
    for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
    const tasks = [];
    let cur = null;
    profile.samples.forEach((id, i) => {
      if (times[i] < ta || times[i] >= tb || i + 1 >= times.length) return;
      const idle = name(byId.get(id)) === '(idle)';
      if (idle) { if (cur) tasks.push(cur), (cur = null); return; }
      if (!cur) cur = { t0: times[i], t1: times[i], incl: new Map() };
      const dt = (times[i + 1] - times[i]) / 1000;
      cur.t1 = times[i + 1];
      const seen = new Set();
      for (let nid = id; nid !== undefined; nid = parent.get(nid)) {
        const nm = name(byId.get(nid));
        if (seen.has(nm)) continue;
        seen.add(nm);
        cur.incl.set(nm, (cur.incl.get(nm) ?? 0) + dt);
      }
    });
    if (cur) tasks.push(cur);
    for (const tk of tasks.sort((x, y) => (y.t1 - y.t0) - (x.t1 - x.t0)).slice(0, nTasks)) {
      console.log(`task ${((tk.t1 - tk.t0) / 1000).toFixed(0)} ms at +${((tk.t0 - ta) / 1000).toFixed(0)} ms:`);
      for (const [k, v] of [...tk.incl].sort((x, y) => y[1] - x[1]).slice(0, top)) console.log(`  ${v.toFixed(1).padStart(7)} ms  ${k}`);
    }
  }
} finally { await browser.close(); }
