// What stops a walker stepping onto the line from beside it: mesh vertices 0.36-0.62 out from the\n// centre line and up to 0.7 above the rail top, by mesh.
// Use: node scratch/train/side_block.mjs <distDir> <s...>
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const distDir = path.resolve(process.argv[2]);
const ss = process.argv.slice(3).map(Number);
const server = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const f = path.join(distDir, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'content-type': f.endsWith('.js') ? 'application/javascript' : f.endsWith('.html') ? 'text/html' : 'application/octet-stream' }); res.end(fs.readFileSync(f)); } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const exe = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist', '--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
await page.goto(`http://localhost:${server.address().port}/?probe=1&scene=train&control=first`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true && window.__FP__, null, { timeout: 180000 });
const out = await page.evaluate((ss) => {
  window.requestAnimationFrame = () => 0;
  const S = window.__SCENE__, drive = S.getObjectByName('steamTrain').userData.drive, L = drive.line, n = L.x.length;
  S.updateMatrixWorld(true);
  const res = [];
  for (const s of ss) {
    const k = ((Math.round(s / L.step) % n) + n) % n, k2 = (k + 2) % n, k0 = (k - 2 + n) % n;
    const tx = (L.x[k2] - L.x[k0]), tz = (L.z[k2] - L.z[k0]), tl = Math.hypot(tx, tz);
    const fx = tx / tl, fz = tz / tl;
    const hits = {};
    S.traverse((o) => {
      if (!o.isMesh || !o.geometry.attributes.position) return;
      const pos = o.geometry.attributes.position, e = o.matrixWorld.elements;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const wx = e[0] * x + e[4] * y + e[8] * z + e[12], wy = e[1] * x + e[5] * y + e[9] * z + e[13], wz = e[2] * x + e[6] * y + e[10] * z + e[14];
        const dx = wx - L.x[k], dz = wz - L.z[k];
        const along = dx * fx + dz * fz, lat = Math.abs(dx * fz - dz * fx), dy = wy - L.y[k];
        if (Math.abs(along) < 1.5 && lat > 0.3 && lat < 0.7 && dy > -0.3 && dy < 0.8) {
          const name = (o.name || '') + '<' + (o.parent?.name || '') + '<' + (o.parent?.parent?.name || '');
          const h = (hits[name] ??= { n: 0, latMin: 9, latMax: 0, yMin: 9, yMax: -9 });
          h.n++; h.latMin = Math.min(h.latMin, lat); h.latMax = Math.max(h.latMax, lat); h.yMin = Math.min(h.yMin, dy); h.yMax = Math.max(h.yMax, dy);
        }
      }
    });
    res.push({ s, hits });
  }
  return res;
}, ss);
for (const r of out) console.log(JSON.stringify(r));
await browser.close(); server.close();
