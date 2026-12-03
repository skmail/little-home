// Real app, real time: the walker stands still beside the track at a given distance (units, 1 unit
// ~3.2 m) at a ground-level stretch ahead of the loco; records the master for 14 s while the train
// passes. Logs the loco's distance every 100 ms. Writes master.wav and run.json.
// Use: node scratch/train/listen.mjs <distDir> <offsetUnits> <outDir> [aheadSec]
// ORBIT=1: orbit camera instead of the walker, `offset` units beside the rails and 0.5 up, looking at them (zoomed in).
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const distDir = path.resolve(process.argv[2]);
const offset = +process.argv[3];
const outDir = path.resolve(process.argv[4]);
const aheadSec = +(process.argv[5] ?? 5);
fs.mkdirSync(outDir, { recursive: true });
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const f = path.join(distDir, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f)); } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const exe = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist', '--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 640, height: 400 } });
await page.addInitScript(() => {
  const rec = (window.__REC__ = { L: [], R: [], t0: 0, sr: 0, on: false, ctx: null });
  const taps = new WeakMap();
  const orig = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (dest, ...rest) {
    const r = orig.call(this, dest, ...rest);
    if (dest instanceof AudioDestinationNode && !(this instanceof ScriptProcessorNode)) {
      const ctx = this.context;
      let sp = taps.get(ctx);
      if (!sp) {
        sp = ctx.createScriptProcessor(2048, 2, 2);
        sp.onaudioprocess = (e) => { if (!rec.on) return; rec.L.push(new Float32Array(e.inputBuffer.getChannelData(0))); rec.R.push(new Float32Array(e.inputBuffer.getChannelData(1))); };
        orig.call(sp, ctx.destination);
        taps.set(ctx, sp);
        rec.sr = ctx.sampleRate; rec.ctx = ctx;
      }
      orig.call(this, sp);
    }
    return r;
  };
});
const orbit = !!process.env.ORBIT;
await page.goto(`http://localhost:${server.address().port}/?probe=1&scene=train${orbit ? '' : '&control=first'}`, { waitUntil: 'load' });
await page.waitForFunction((orbit) => window.__SCENE_READY__ === true && (orbit || window.__FP__), orbit, { timeout: 180000 });
await page.keyboard.press('n');
await page.keyboard.press('x');
await page.waitForTimeout(3000);
// Pick a ground-level stretch ahead of the loco: sleepers are laid in track order (u = i / count).
const pick = await page.evaluate(([offset, aheadSec, orbit]) => {
  const sc = window.__SCENE__;
  const sl = sc.getObjectByName('railwaySleepers');
  const loco = sc.getObjectByName('steamLocomotive');
  const m = sl.instanceMatrix.array, n = sl.count;
  const P = []; for (let i = 0; i < n; i++) P.push([m[i * 16 + 12], m[i * 16 + 13], m[i * 16 + 14]]);
  const lp = loco.matrixWorld.elements; const L = [lp[12], lp[13], lp[14]];
  let i0 = 0, best = 1e9; P.forEach((p, i) => { const d = Math.hypot(p[0] - L[0], p[2] - L[2], p[1] - L[1]); if (d < best) { best = d; i0 = i; } });
  let len = 0; for (let i = 0; i < n; i++) { const a = P[i], b = P[(i + 1) % n]; len += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]); }
  const sp = len / n;
  const fp = window.__FP__;
  const tries = [];
  if (orbit) {
    const i = (i0 + Math.round((aheadSec * 1.45) / sp)) % n;
    const p = P[i], q = P[(i + 1) % n];
    const tx = q[0] - p[0], tz = q[2] - p[2], tl = Math.hypot(tx, tz);
    const nx = -tz / tl, nz = tx / tl;
    return { ok: true, orbit: true, s: aheadSec, i, x: p[0] + nx * offset, y: p[1] + 0.5, z: p[2] + nz * offset, nx, nz, track: p, i0 };
  }
  for (let s = aheadSec; s < aheadSec + 60; s += 0.5) {
    const i = (i0 + Math.round((s * 1.45) / sp)) % n;
    // Tunnel bore is u ~0.43-0.50 (trainTrack.ts): skip it and its portals.
    if (i / n > 0.42 && i / n < 0.51) continue;
    const p = P[i], q = P[(i + 1) % n];
    const tx = q[0] - p[0], tz = q[2] - p[2], tl = Math.hypot(tx, tz);
    for (const side of [1, -1]) {
      const nx = (-tz / tl) * side, nz = (tx / tl) * side;
      const x = p[0] + nx * offset, z = p[2] + nz * offset;
      fp.setPose(x, p[1] + 1.5, z, Math.atan2(-nx, -nz), -0.05);
      for (let k = 0; k < 90; k++) fp.stepInput(1 / 60, {});
      const st = fp.getState();
      const dy = st.y + 0.5 - p[1];
      let nr = 1e9; for (const r of P) nr = Math.min(nr, Math.hypot(r[0] - st.x, r[2] - st.z)); tries.push({ s, side, dy: +dy.toFixed(2), nr: +nr.toFixed(2), g: st.grounded, slip: +Math.hypot(st.x - x, st.z - z).toFixed(2) });
      let nearest = 1e9; for (const r of P) nearest = Math.min(nearest, Math.hypot(r[0] - st.x, r[2] - st.z));
      if (st.grounded && Math.abs(dy) < Math.max(0.45, offset * 0.25) && Math.hypot(st.x - x, st.z - z) < 0.1 && nearest > offset * 0.9) return { ok: true, s, side, i, x: st.x, y: st.y, z: st.z, nx, nz, track: p, i0 };
    }
  }
  return { ok: false, tries: tries.sort((a, b) => b.nr - a.nr).slice(0, 8) };
}, [offset, aheadSec, orbit]);
console.log('pick', JSON.stringify(pick));
if (!pick.ok) { await browser.close(); server.close(); process.exit(1); }
if (pick.orbit) await page.evaluate((pk) => window.__SET_CAMERA__(pk.x, pk.y, pk.z, pk.track[0], pk.track[1], pk.track[2]), pick);
else await page.evaluate((pk) => window.__FP__.setPose(pk.x, pk.y, pk.z, Math.atan2(-pk.nx, -pk.nz), -0.05), pick);
await page.evaluate(() => { const r = window.__REC__; r.on = true; r.t0 = r.ctx.currentTime; });
const track = [];
const recSec = pick.s + 9;
for (let k = 0; k < recSec * 10; k++) {
  track.push(await page.evaluate(() => {
    const r = window.__REC__, e = window.__SCENE__.getObjectByName('steamLocomotive').matrixWorld.elements;
    const c = window.__CAMERA__.position;
    return [r.ctx.currentTime - r.t0, Math.hypot(e[12] - c.x, e[13] - c.y, e[14] - c.z)];
  }));
  await page.waitForTimeout(100);
}
const data = await page.evaluate(() => {
  const r = window.__REC__; r.on = false;
  const cat = (arr) => { const n = arr.reduce((a, b) => a + b.length, 0); const o = new Float32Array(n); let k = 0; for (const b of arr) { o.set(b, k); k += b.length; } return Array.from(o); };
  return { sr: r.sr, L: cat(r.L), R: cat(r.R) };
});
await browser.close(); server.close();
const sr = data.sr, n = data.L.length;
const b = Buffer.alloc(44 + n * 4);
b.write('RIFF', 0); b.writeUInt32LE(36 + n * 4, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22);
b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 4, 40);
for (let i = 0; i < n; i++) { b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(data.L[i] * 32767))), 44 + i * 4); b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(data.R[i] * 32767))), 46 + i * 4); }
fs.writeFileSync(path.join(outDir, 'master.wav'), b);
fs.writeFileSync(path.join(outDir, 'run.json'), JSON.stringify({ pick, track }, null, 1));
const near = Math.min(...track.map((t) => t[1]));
console.log(`recorded ${(n / sr).toFixed(1)} s; loco closest ${near.toFixed(2)} units`);
