// Walks the walker on a plan and logs every foliage swing event (window.__SWINGS__, probe build only).
// Use: node scratch/foley/trace_swings.mjs <distDir> <scene> <x> <z> [yaw] [plan]
//   plan: comma list of <steps>:<f|s> at 1/60 s (f = forward, s = stand). Default 180f,60s,120f,90s.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const [distDir, scene, sx, sz] = [path.resolve(process.argv[2]), process.argv[3], +process.argv[4], +process.argv[5]];
const yaw = process.argv[6] ? +process.argv[6] : Math.PI * 1.5;
const plan = (process.argv[7] ?? '180f,60s,120f,90s').split(',').map((p) => [parseInt(p), p.endsWith('f')]);
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const f = path.join(distDir, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f)); } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const exe = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist', '--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 320, height: 240 } });
await page.goto(`http://localhost:${server.address().port}/?probe=1&scene=${scene}&control=first`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true && window.__FP__ && window.__SWINGS__, null, { timeout: 120000 });
await page.waitForTimeout(800);
const out = await page.evaluate(([sx, sz, yaw, plan]) => {
  window.requestAnimationFrame = () => 0;
  const fp = window.__FP__, S = window.__SWINGS__;
  const drain = () => { const ev = []; for (const fam in S) for (const ph of ["push", "back"]) for (const s of S[fam][ph]) { if (s.n) ev.push({ fam, ph, n: s.n, max: s.max, e: s.e, x: s.x / s.e, z: s.z / s.e, dx: s.dx, dz: s.dz }); s.n = s.e = s.max = s.x = s.y = s.z = s.dx = s.dz = 0; } return ev; };
  fp.setPose(sx, 2.2, sz, yaw, -0.32);
  for (let i = 0; i < 70; i++) fp.stepInput(1 / 60, {});
  drain();
  const log = []; let f = 0;
  for (const [n, fwd] of plan) for (let k = 0; k < n; k++, f++) {
    fp.stepInput(1 / 60, fwd ? { forward: 1 } : {});
    const st = fp.getState();
    for (const e of drain()) log.push({ t: f / 60, px: st.x, pz: st.z, ...e });
  }
  return log;
}, [sx, sz, yaw, plan]);
const byFam = {};
for (const e of out) {
  const k = e.fam + ' ' + e.ph; byFam[k] ??= { frames: 0, plants: 0, max: 0, peaks: [] };
  byFam[k].frames++; byFam[k].plants += e.n; byFam[k].max = Math.max(byFam[k].max, e.max); byFam[k].peaks.push(e.max);
}
for (const [k, v] of Object.entries(byFam)) { v.peaks.sort((a, b) => a - b); console.log(`${k.padEnd(16)} frames with events ${v.frames}, plants ${v.plants}, peak max ${v.max.toFixed(2)}, median ${v.peaks[v.peaks.length >> 1].toFixed(2)} rad/s`); }
if (process.env.VERBOSE) for (const e of out) console.log(`${e.t.toFixed(2)} ${e.fam} ${e.ph} n=${e.n} max=${e.max.toFixed(2)} at (${e.x.toFixed(2)},${e.z.toFixed(2)}) dir (${(e.dx / Math.hypot(e.dx, e.dz)).toFixed(2)},${(e.dz / Math.hypot(e.dx, e.dz)).toFixed(2)}) walker (${e.px.toFixed(2)},${e.pz.toFixed(2)})`);
fs.writeFileSync(path.resolve('scratch/foley/trace.json'), JSON.stringify(out));
await browser.close(); server.close();
