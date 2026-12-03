// Finds the densest dry straight walk (+x, 2.5 units) through ground foliage, using the app's
// own foliage sensor and walker physics. Use: node scratch/push/find_path.mjs <distDir>
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const distDir = path.resolve(process.argv[2]);
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const f = path.join(distDir, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f)); } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const exe = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist', '--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
await page.goto(`http://localhost:${server.address().port}/?probe=1&scene=${process.argv[3] || "modern"}&control=first`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true && window.__FP__, null, { timeout: 120000 });
await page.waitForFunction(() => window.__FP__.getState().foliageIndexed > 0, null, { timeout: 60000 });
await page.waitForTimeout(1500);
const best = await page.evaluate(() => {
  window.requestAnimationFrame = () => 0;
  const fp = window.__FP__, S = 0.25, cells = new Map(), R = window.__RENDERER__;
  // Plant roots: every pushable instance (ground plants + low shrubs), binned on a 0.25 grid.
  const bins = new Map(), m = new window.__CAMERA__.matrix.constructor();
  window.__SCENE__.traverse((o) => {
    const u = o.isInstancedMesh && R.properties.get(o.material)?.uniforms;
    if (!u || !u.uPushScale || u.uPushScale.value < 0.9) return;
    for (let i = 0; i < o.count; i++) {
      o.getMatrixAt(i, m);
      const k = `${Math.round(m.elements[12] / S)},${Math.round(m.elements[14] / S)}`;
      bins.set(k, (bins.get(k) || 0) + 1);
    }
  });
  const near = (x, z) => { let n = 0; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) n += bins.get(`${Math.round(x / S) + a},${Math.round(z / S) + b}`) || 0; return n; };
  for (let x = -6.5; x <= 6.5; x += S) for (let z = -6.5; z <= 6.5; z += S) {
    if (Math.hypot(x, z) > 6.6) continue;
    fp.setPose(x, 2.2, z, Math.PI * 1.5, 0);
    for (let i = 0; i < 70; i++) fp.stepInput(1 / 60, {});
    const s = fp.getState();
    cells.set(`${x.toFixed(2)},${z.toFixed(2)}`, { y: s.y, x: s.x, z: s.z, d: near(x, z) });
  }
  let best = null;
  for (const [k, c0] of cells) {
    const [x, z] = k.split(',').map(Number);
    let sum = 0, ok = true, ys = [];
    for (let i = 0; i <= 10; i++) {
      const c = cells.get(`${(x + i * S).toFixed(2)},${z.toFixed(2)}`);
      // Walker must land where it was put (not pushed out by a collider) and stay grounded on dry land.
      if (!c || c.d < 3 || Math.abs(c.x - (x + i * S)) > 0.12 || Math.abs(c.z - z) > 0.12) { ok = false; break; }
      sum += c.d; ys.push(c.y);
    }
    if (!ok || Math.max(...ys) - Math.min(...ys) > 0.35) continue;
    if (!best || sum > best.sum) best = { x, z, sum, ys };
  }
  const all = [...cells.values()];
  return { best, n: all.length, dense: all.filter((c) => c.d > 0.15).length, maxD: Math.max(...all.map((c) => c.d)), moved: all.filter((c) => c.d > 0.15 && Math.hypot(c.x, c.z) > 0).slice(0, 3) };
});
console.log(JSON.stringify(best));
await browser.close(); server.close();
