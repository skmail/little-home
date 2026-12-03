// Audio mix probe: per-source and master loudness (RMS dBFS, not LUFS) at several camera
// poses, plus start / mute / day-night envelopes and the max sample-to-sample step (clicks).
// Taps are parallel AnalyserNodes, so the graph under test is unchanged.
// usage: node scratch/audio_mix_probe.mjs [url] [out.json]
import { chromium } from 'playwright-core';
import { writeFileSync, existsSync, statSync, readFileSync } from 'node:fs';
import path from 'node:path';

// Routed copy of scratch/audio_mix_probe.mjs: serves a built dist from disk (no server).
// usage: node scratch/audio/mix_probe_routed.mjs <dist> <out.json>
const DIST = path.resolve(process.argv[2]);
const URL = 'http://scene.local/' + (process.argv[4] ?? '');
const OUT = process.argv[3];
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png' };
const SOURCES = ['lowerFall', 'upperFall', 'brook', 'mill', 'groveFL', 'groveBL', 'groveBC', 'hearth', 'castleAir',
  'sheepCastle', 'sheepMeadow', 'sheepMill', 'birdSky', 'birdForest', 'birdCastle'];

const browser = await chromium.launch({
  executablePath: process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  args: ['--autoplay-policy=user-gesture-required', '--use-angle=metal'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.route('http://scene.local/**', async (route) => {
  const p = new globalThis.URL(route.request().url()).pathname;
  const f = path.join(DIST, p === '/' ? '/index.html' : p);
  if (existsSync(f) && statSync(f).isFile()) await route.fulfill({ status: 200, contentType: MIME[path.extname(f)] || 'application/octet-stream', body: readFileSync(f) });
  else await route.fulfill({ status: 404, body: '' });
});
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

await page.addInitScript((names) => {
  const taps = (window.__taps = {});
  const P = window.AudioContext.prototype;
  let pannerCount = 0;
  let masterCount = 0;
  const tap = (ctx, node, name) => {
    const a = ctx.createAnalyser();
    a.fftSize = 2048;
    node.connect(a);
    taps[name] = { a, buf: new Float32Array(2048), sumSq: 0, n: 0, peak: 0, step: 0, env: [] };
  };
  const createPanner = P.createPanner;
  P.createPanner = function (...args) {
    const p = createPanner.apply(this, args);
    const name = names[pannerCount++] ?? 'extra' + pannerCount;
    queueMicrotask(() => tap(this, p, name));
    return p;
  };
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (dest, ...rest) {
    const r = connect.call(this, dest, ...rest);
    if (dest instanceof AudioDestinationNode) tap(this.context, this, masterCount++ === 0 ? 'sfxMaster' : 'musicMaster');
    return r;
  };
  // Sample every tap every 20 ms; the 2048-sample window (~43 ms) overlaps, so nothing is skipped.
  window.__window = null;
  window.__bedEnv = [];
  const BEDS = ['lowerFall', 'upperFall', 'brook', 'groveFL', 'groveBL', 'groveBC'];
  setInterval(() => {
    let bedPow = 0;
    for (const [name, t] of Object.entries(taps)) {
      t.a.getFloatTimeDomainData(t.buf);
      let s = 0, pk = 0, st = 0;
      for (let i = 0; i < t.buf.length; i++) {
        const v = t.buf[i];
        s += v * v;
        if (Math.abs(v) > pk) pk = Math.abs(v);
        if (i && Math.abs(v - t.buf[i - 1]) > st) st = Math.abs(v - t.buf[i - 1]);
      }
      const ms = s / t.buf.length;
      if (window.__window) {
        const w = (window.__window[name] ??= { sumSq: 0, n: 0, peak: 0, step: 0 });
        w.sumSq += ms; w.n++; w.peak = Math.max(w.peak, pk); w.step = Math.max(w.step, st);
      }
      if (window.__envOn && (name === 'sfxMaster' || name === 'musicMaster')) t.env.push(+(10 * Math.log10(ms + 1e-12)).toFixed(1));
      if (BEDS.includes(name)) bedPow += ms;
    }
    // Beds are continuous loops, so a jump in their sum is a mix jump, not an event.
    if (window.__envOn) window.__bedEnv.push(+(10 * Math.log10(bedPow + 1e-12)).toFixed(2));
  }, 20);
}, SOURCES);

const sleep = (ms) => page.waitForTimeout(ms);
const measure = async (label, ms) => {
  await page.evaluate(() => { window.__window = {}; });
  await sleep(ms);
  const w = await page.evaluate(() => { const r = window.__window; window.__window = null; return r; });
  const db = (x) => +(10 * Math.log10(x + 1e-12)).toFixed(1);
  const row = {};
  for (const [k, v] of Object.entries(w)) row[k] = { rms: db(v.sumSq / v.n), peak: db(v.peak * v.peak), step: +v.step.toFixed(4) };
  return { label, row };
};
const envelope = async (label, action, ms) => {
  await page.evaluate(() => { for (const t of Object.values(window.__taps)) t.env = []; window.__bedEnv = []; window.__envOn = true; });
  await action();
  await sleep(ms);
  const env = await page.evaluate(() => {
    window.__envOn = false;
    return { sfx: window.__taps.sfxMaster?.env ?? [], music: window.__taps.musicMaster?.env ?? [], beds: window.__bedEnv };
  });
  return { label, env };
};
// 20 ms per envelope sample. Times are from the action.
const firstAt = (env, pred) => { const i = env.findIndex(pred); return i < 0 ? null : +(i * 0.02).toFixed(2); };
const summarize = (e) => {
  const s = e.env.sfx, m = e.env.music, b = e.env.beds;
  const tail = (a) => a.slice(-50).reduce((x, y) => x + y, 0) / Math.max(1, Math.min(50, a.length));
  const jumps = b.slice(1).map((v, i) => Math.abs(v - b[i])).sort((x, y) => x - y);
  return {
    sfxFinal: +tail(s).toFixed(1),
    sfxTo20: firstAt(s, (v) => v > tail(s) - 20), sfxTo3: firstAt(s, (v) => v > tail(s) - 3),
    sfxDown40: firstAt(s, (v) => v < s[0] - 40),
    musicTo3: firstAt(m, (v) => v > tail(m) - 3),
    bedJumpMax: jumps.length ? +jumps[jumps.length - 1].toFixed(2) : null,
    bedJumpP95: jumps.length ? +jumps[Math.floor(jumps.length * 0.95)].toFixed(2) : null,
  };
};

await page.goto(URL, { waitUntil: 'load' });
await page.waitForFunction(() => Object.keys(window.__taps).length >= 17, null, { timeout: 90000 });
await sleep(2000);
const canvas = await page.locator('canvas').first().boundingBox();
const cx = canvas.x + canvas.width / 2, cy = canvas.y + canvas.height / 2;

const report = { url: URL, poses: [], envelopes: [], errors };
report.envelopes.push(await envelope('start', () => page.mouse.click(cx, cy), 6000));
report.poses.push(await measure('default', 12000));
report.envelopes.push(await envelope('flyTo3', () => page.keyboard.press('3'), 4000));
report.envelopes.push(await envelope('flyTo1', () => page.keyboard.press('1'), 4000));
for (const key of ['2', '3', '4', '5']) {
  await page.keyboard.press(key);
  await sleep(3500);
  report.poses.push(await measure('preset' + key, 10000));
}
await page.keyboard.press('1');
await sleep(3500);
report.envelopes.push(await envelope('mute', () => page.keyboard.press('m'), 2000));
report.envelopes.push(await envelope('unmute', () => page.keyboard.press('m'), 3000));
report.envelopes.push(await envelope('toNight', () => page.keyboard.press('t'), 6000));
report.poses.push(await measure('night', 12000));
report.envelopes.push(await envelope('toDay', () => page.keyboard.press('t'), 6000));

writeFileSync(OUT, JSON.stringify(report, null, 1));
const fmt = (r, k) => (r[k] ? `${String(r[k].rms).padStart(6)}` : '     -');
console.log('RMS dBFS'.padEnd(12) + report.poses.map((p) => p.label.padStart(8)).join(''));
for (const k of ['sfxMaster', 'musicMaster', ...SOURCES]) console.log(k.padEnd(12) + report.poses.map((p) => '  ' + fmt(p.row, k)).join(''));
console.log('master peak / max step per pose:');
for (const p of report.poses) console.log(`  ${p.label.padEnd(9)} sfx pk ${p.row.sfxMaster?.peak} step ${p.row.sfxMaster?.step} | music pk ${p.row.musicMaster?.peak}`);
for (const e of report.envelopes) { e.summary = summarize(e); console.log(`env ${e.label.padEnd(8)} ${JSON.stringify(e.summary)}`); }
writeFileSync(OUT, JSON.stringify(report, null, 1));
console.log('errors:', errors.length ? errors : 'none');
await browser.close();
