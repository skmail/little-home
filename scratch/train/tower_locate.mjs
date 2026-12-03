// Re-creates the stop shot's walker pose (on the line ~25.7 arc units round) and lists the
// watchtowers and lattice towers in view: distance, bearing off the view axis, and the nearest
// track point to each (how far the tower stands from the line, and the deck height there).
// Use: node scratch/train/tower_locate.mjs <distDir> <s> <outPng>
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const [distDir, sArg, outPng] = [path.resolve(process.argv[2]), +process.argv[3], process.argv[4]];
const server = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const f = path.join(distDir, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'content-type': f.endsWith('.js') ? 'application/javascript' : f.endsWith('.html') ? 'text/html' : 'application/octet-stream' }); res.end(fs.readFileSync(f)); } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const exe = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist', '--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
await page.goto(`http://localhost:${server.address().port}/?probe=1&scene=train&control=first`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true && window.__FP__, null, { timeout: 180000 });
const out = await page.evaluate((s0) => {
  window.requestAnimationFrame = () => 0;
  const fp = window.__FP__, S = window.__SCENE__, drive = S.getObjectByName('steamTrain').userData.drive, L = drive.line, n = L.x.length;
  const at = (s) => { const k = ((Math.round(s / L.step) % n) + n) % n; return [L.x[k], L.y[k], L.z[k]]; };
  const p = at(s0), q = at(s0 - 1.2);
  fp.setPose(p[0], p[1], p[2], Math.atan2(-(q[0] - p[0]), -(q[2] - p[2])), -0.03);
  for (let i = 0; i < 20; i++) fp.stepInput(1 / 60, {});
  const st = fp.getState();
  const fwd = [-Math.sin(st.yaw), -Math.cos(st.yaw)];
  const near = (x, z) => { let b = Infinity, bk = 0; for (let k = 0; k < n; k++) { const d = Math.hypot(L.x[k] - x, L.z[k] - z); if (d < b) { b = d; bk = k; } } return { off: +b.toFixed(2), deckY: +L.y[bk].toFixed(2), s: +(bk * L.step).toFixed(1) }; };
  const list = [];
  const cam = window.__CAMERA__;
  cam.updateMatrixWorld(true);
  // Every lattice-tower and trestle-bent instance and stone footing: cluster by 0.4 units, project.
  const V = cam.position.constructor, M = cam.matrixWorld.constructor;
  const m = new M(), v = new V();
  const clusters = [];
  S.traverse((o) => {
    if (!o.isInstancedMesh || !/railwayIronLatticeTowers|railwayTimberTrestles|Footing|footing|Pier|pier/i.test(o.name)) return;
    for (let i = 0; i < o.count; i++) {
      o.getMatrixAt(i, m); m.premultiply(o.matrixWorld); v.setFromMatrixPosition(m);
      let c = clusters.find((c) => c.name === o.name && Math.hypot(c.x - v.x, c.z - v.z) < 0.45);
      if (!c) clusters.push((c = { name: o.name, x: v.x, z: v.z, yMin: v.y, yMax: v.y, n: 0 }));
      c.n++; c.yMin = Math.min(c.yMin, v.y); c.yMax = Math.max(c.yMax, v.y);
    }
  });
  for (const c of clusters) {
    const dx = c.x - st.x, dz = c.z - st.z, d = Math.hypot(dx, dz);
    if (d > 4) continue;
    v.set(c.x, (c.yMin + c.yMax) / 2, c.z).project(cam);
    if (Math.abs(v.x) > 1 || Math.abs(v.y) > 1 || v.z > 1) continue;
    list.push({ name: c.name, x: +c.x.toFixed(2), z: +c.z.toFixed(2), y: [+c.yMin.toFixed(2), +c.yMax.toFixed(2)], n: c.n, dist: +d.toFixed(2), px: [Math.round((v.x + 1) * 480), Math.round((1 - v.y) * 300)], ...near(c.x, c.z) });
  }
  // Clearance from each tower leg cluster to the other (lower) line: nearest point of the line more
  // than 5 arc units from the tower's own section, horizontal distance and height difference.
  for (const r of list) {
    if (!/Lattice/.test(r.name)) continue;
    let b = Infinity, bk = 0;
    for (let k = 0; k < n; k++) {
      if (Math.abs(k * L.step - r.s) < 5 && Math.abs(k * L.step - r.s) < L.length - 5) continue;
      const d = Math.hypot(L.x[k] - r.x, L.z[k] - r.z);
      if (d < b) { b = d; bk = k; }
    }
    r.otherLine = { dist: +b.toFixed(2), s: +(bk * L.step).toFixed(1), deckY: +L.y[bk].toFixed(2) };
  }
  window.__RENDER_FRAME__();
  return { walker: st, list };
}, sArg);
console.log(JSON.stringify(out.walker));
for (const r of out.list) console.log(JSON.stringify(r));
await page.screenshot({ path: outPng });
await browser.close(); server.close();
