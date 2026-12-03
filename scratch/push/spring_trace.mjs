// Reads per-plant spring state (aPushTilt) while the walker walks straight through, stops 1 s,
// then walks away. Prints the tilt angle of the 3 most-pushed plants every 3 frames (30 fps steps)
// and the largest per-frame change of any plant's tilt (a snap shows as a large step).
// Use: node scratch/push/spring_trace.mjs <distDir> <scene> <x> <z>
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const [distDir, scene, sx, sz] = [path.resolve(process.argv[2]), process.argv[3], +process.argv[4], +process.argv[5]];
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
await page.waitForFunction(() => window.__SCENE_READY__ === true && window.__FP__, null, { timeout: 120000 });
await page.waitForTimeout(800);
const out = await page.evaluate(([sx, sz]) => {
  window.requestAnimationFrame = () => 0;
  const fp = window.__FP__;
  const attrs = [];
  window.__SCENE__.traverse((o) => { const a = o.isInstancedMesh && o.geometry.getAttribute('aPushTilt'); if (a) attrs.push({ name: o.name, a }); });
  fp.setPose(sx, 2.2, sz, Math.PI * 1.5, -0.32);
  for (let i = 0; i < 70; i++) fp.stepInput(1 / 60, {});
  const plan = []; // [frames, input]
  plan.push([36, { forward: 1 }], [30, {}], [60, { forward: 1 }], [45, {}]);
  const series = new Map(); let maxStep = 0, maxStepAt = '';
  const prev = attrs.map(({ a }) => Float32Array.from(a.array));
  let f = 0;
  for (const [n, input] of plan) for (let k = 0; k < n; k++, f++) {
    fp.stepInput(1 / 60, input); fp.stepInput(1 / 60, input);
    attrs.forEach(({ name, a }, mi) => {
      const arr = a.array, pv = prev[mi];
      for (let i = 0; i < a.count; i++) {
        const t = Math.hypot(arr[i * 3], arr[i * 3 + 1]);
        const d = Math.hypot(arr[i * 3] - pv[i * 3], arr[i * 3 + 1] - pv[i * 3 + 1]);
        if (d > maxStep) { maxStep = d; maxStepAt = `${name}#${i} frame ${f}`; }
        if (t > 0.05) { const key = `${name}#${i}`; if (!series.has(key)) series.set(key, []); }
        const s = series.get(`${name}#${i}`); if (s) s[f] = t;
      }
      pv.set(arr);
    });
  }
  const top = [...series.entries()].sort((x, y) => Math.max(...y[1].filter(Boolean)) - Math.max(...x[1].filter(Boolean))).slice(0, 3);
  return { maxStep: +maxStep.toFixed(3), maxStepAt, meshes: attrs.length, top: top.map(([k, s]) => k + ': ' + Array.from({ length: f }, (_, i) => i).filter((i) => i % 3 === 0).map((i) => (s[i] || 0).toFixed(2)).join(' ')) };
}, [sx, sz]);
console.log('meshes with springs', out.meshes, '| largest per-frame tilt step', out.maxStep, 'rad at', out.maxStepAt);
for (const t of out.top) console.log(t);
await browser.close(); server.close();
