// Live pacing probe: the page's own rAF loop, uncapped (no vsync, no 60 Hz limit), at the Retina size.
// Use: node scratch/perf/live.mjs <dist> [--only=case,case] [--secs=8] [--json=file] [--freezes] [--toggle-night]
// Per case:
//   load   time to __SCENE_READY__, the longest rAF gap while the loader shows, gaps > 50 ms, long tasks
//   live   rAF intervals for `secs` after ready (orbit: auto-orbit; walk: W held, A/D alternating):
//          fps p50, interval p95 / p99 / max, frames over 16.7 / 33 ms, programs compiled after ready
// Interval = throughput with CPU and GPU pipelined, so it is the frame rate a fast display would get.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { CASES, VIEW, quantile } from './lib.mjs';

const args = process.argv.slice(2);
const flag = (n, d = '') => (args.find((a) => a.startsWith(`--${n}=`)) || `--${n}=${d}`).slice(n.length + 3);
const dist = path.resolve(args.find((a) => !a.startsWith('--')));
const only = flag('only').split(',').filter(Boolean);
const secs = +flag('secs', '8');
const caseNames = only.length ? only : ['classic-orbit', 'modern-orbit', 'train-orbit', 'classic-walk', 'modern-walk', 'train-walk'];
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.json': 'application/json' };
const executablePath = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox', '--disable-frame-rate-limit', '--disable-gpu-vsync'],
});
const out = {};
try {
  for (const name of caseNames) {
    const ctx = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', name, e.message));
    await page.route('http://scene.local/**', async (route) => {
      const p = new URL(route.request().url()).pathname;
      const f = path.join(dist, p === '/' ? '/index.html' : p);
      if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
      else await route.fulfill({ status: 404, body: 'Not found' });
    });
    // Our own rAF ticker from the first script on: it measures what the loader animation can do.
    await page.addInitScript(() => {
      window.__TICKS__ = [];
      window.__LONG__ = [];
      window.__LABELS__ = [];
      const tick = (t) => { window.__TICKS__.push(t); window.__LABELS__.push(document.getElementById('loader-status')?.textContent || ''); requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
      try {
        new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__LONG__.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true });
      } catch {}
    });
    const t0 = Date.now();
    await page.goto(`http://scene.local/?probe=1${CASES[name].q}`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 180000 });
    const loadMs = Date.now() - t0;
    const pre = await page.evaluate(() => ({ labels: window.__LABELS__.slice(), ticks: window.__TICKS__.slice(), long: window.__LONG__.slice(), programs: window.__RENDERER__.info.programs.length, readyAt: performance.now() }));
    if (CASES[name].night) await page.evaluate((e) => window.__SET_NIGHT__(e), CASES[name].night);
    // The loader fades over ~0.6 s; settle 1.5 s, then record.
    await page.waitForTimeout(1500);
    const walk = name.includes('walk');
    if (walk) await page.keyboard.down('KeyW');
    const startTick = await page.evaluate(() => window.__TICKS__.length);
    // --toggle-night: the day<->night shift runs inside the recording (shadows re-render while it moves).
    if (args.includes('--toggle-night')) await page.keyboard.press('t');
    const side = walk ? setInterval(() => { page.keyboard.press(Math.random() < 0.5 ? 'KeyA' : 'KeyD', { delay: 300 }).catch(() => {}); }, 900) : null;
    await page.waitForTimeout(secs * 1000);
    if (side) clearInterval(side);
    if (walk) await page.keyboard.up('KeyW');
    const live = await page.evaluate((s) => ({ ticks: window.__TICKS__.slice(s), programs: window.__RENDERER__.info.programs.length, dpr: window.__RENDERER__.getPixelRatio() }), startTick);

    const gaps = (t) => t.slice(1).map((v, i) => v - t[i]);
    const loadGaps = gaps(pre.ticks);
    const liveGaps = gaps(live.ticks);
    const row = {
      loadMs,
      loadMaxGap: +Math.max(...loadGaps).toFixed(0),
      loadGapsOver50: loadGaps.filter((g) => g > 50).length,
      loadGapSumOver50: +loadGaps.filter((g) => g > 50).reduce((a, b) => a + b, 0).toFixed(0),
      longTasks: pre.long.length,
      fpsP50: +(1000 / quantile(liveGaps, 0.5)).toFixed(1),
      p95: +quantile(liveGaps, 0.95).toFixed(2),
      p99: +quantile(liveGaps, 0.99).toFixed(2),
      max: +Math.max(...liveGaps).toFixed(1),
      over16: liveGaps.filter((g) => g > 1000 / 60).length,
      over33: liveGaps.filter((g) => g > 1000 / 30).length,
      frames: liveGaps.length,
      newPrograms: live.programs - pre.programs,
      dpr: live.dpr,
    };
    // The three longest loader freezes, with the label shown before and after each.
    row.loadFreezes = loadGaps.map((g, i) => [g, i]).sort((a, b) => b[0] - a[0]).slice(0, 3)
      .map(([g, i]) => `${g.toFixed(0)} ms @${pre.ticks[i].toFixed(0)} "${pre.labels[i]}" -> "${pre.labels[i + 1]}"`);
    out[name] = row;
    console.log(`${name.padEnd(20)} load ${row.loadMs} ms (max gap ${row.loadMaxGap}, ${row.loadGapsOver50} gaps>50 = ${row.loadGapSumOver50} ms)  live ${row.fpsP50} fps  p95 ${row.p95}  p99 ${row.p99}  max ${row.max}  >16.7: ${row.over16}/${row.frames}  >33: ${row.over33}  new programs ${row.newPrograms}  dpr ${row.dpr}`);
    if (args.includes('--freezes')) for (const f of row.loadFreezes) console.log(`    freeze ${f}`);
    await ctx.close();
  }
} finally {
  await browser.close();
}
if (flag('json')) fs.writeFileSync(path.resolve(flag('json')), JSON.stringify(out, null, 1));
