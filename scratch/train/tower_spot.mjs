// Candidate spots for the right-of-bridge signal tower, in the stone bridge's frame (along its span
// from the east end, across from its axis toward +z): ground height spread over the tower's footprint
// (the walker settled at the centre and 4 corners), and distance to the railway line.
// Use: node scratch/train/tower_spot.mjs <distDir> "along,across" ...
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const distDir = path.resolve(process.argv[2]);
const cands = process.argv.slice(3).map((a) => a.split(',').map(Number));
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
const rows = await page.evaluate((cands) => {
  window.requestAnimationFrame = () => 0;
  const fp = window.__FP__, L = window.__SCENE__.getObjectByName('steamTrain').userData.drive.line, n = L.x.length;
  // Stone bridge (LAYOUT.bridge, architecture.ts): centre (1.77, 2.3), rotY -0.22, span 3.74.
  const ry = -0.22, ax = [Math.cos(ry), -Math.sin(ry)], az = [Math.sin(ry), Math.cos(ry)];
  const end = [1.77 + ax[0] * 1.87, 2.3 + ax[1] * 1.87];
  const ground = (x, z) => { fp.setPose(x, 3.5, z); for (let i = 0; i < 90; i++) fp.stepInput(1 / 60, {}); return fp.getState().y; };
  const out = [{ name: 'now', x: 3.52, z: 3.15 }];
  for (const [al, ac] of cands) out.push({ name: `${al},${ac}`, x: end[0] + ax[0] * al + az[0] * ac, z: end[1] + ax[1] * al + az[1] * ac });
  for (const c of out) {
    const ys = [[0, 0], [0.3, 0.3], [-0.3, 0.3], [0.3, -0.3], [-0.3, -0.3]].map(([dx, dz]) => ground(c.x + dx, c.z + dz));
    c.y = +ys[0].toFixed(3); c.spread = +(Math.max(...ys) - Math.min(...ys)).toFixed(3);
    let b = Infinity; for (let k = 0; k < n; k++) b = Math.min(b, Math.hypot(L.x[k] - c.x, L.z[k] - c.z));
    c.line = +b.toFixed(2);
    const dx = c.x - end[0], dz = c.z - end[1];
    c.bridgeFrame = [+(dx * ax[0] + dz * ax[1]).toFixed(2), +(dx * az[0] + dz * az[1]).toFixed(2)];
    c.x = +c.x.toFixed(2); c.z = +c.z.toFixed(2);
  }
  return out;
}, cands);
for (const r of rows) console.log(JSON.stringify(r));
await browser.close(); server.close();
