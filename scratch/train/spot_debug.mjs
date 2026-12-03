// Lists, along the line ahead of the train, where a walker set down beside the track settles.
// Use: node scratch/train/spot_debug.mjs <distDir>
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const distDir = path.resolve(process.argv[2]);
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
const rows = await page.evaluate(() => {
  window.requestAnimationFrame = () => 0;
  const fp = window.__FP__, drive = window.__SCENE__.getObjectByName('steamTrain').userData.drive;
  const L = drive.line, n = L.x.length, out = [];
  for (let k = 0; k < n; k += 20) {
    const k2 = (k + 2) % n, k0 = (k - 2 + n) % n;
    const tx = L.x[k2] - L.x[k0], tz = L.z[k2] - L.z[k0], tl = Math.hypot(tx, tz);
    const row = { s: +(k * L.step).toFixed(1), railY: +L.y[k].toFixed(3) };
    for (const side of [1, -1]) {
      const sx = L.x[k] + side * tz / tl * 0.8, sz = L.z[k] - side * tx / tl * 0.8;
      fp.setPose(sx, L.y[k] + 0.3, sz);
      for (let i = 0; i < 40; i++) fp.stepInput(1 / 60, {});
      const st = fp.getState();
      row[side > 0 ? 'R' : 'L'] = [+(st.y - L.y[k]).toFixed(3), st.grounded, +Math.hypot(st.x - sx, st.z - sz).toFixed(3)];
    }
    fp.setPose(L.x[k], L.y[k] + 0.2, L.z[k]);
    for (let i = 0; i < 40; i++) fp.stepInput(1 / 60, {});
    row.C = +(fp.getState().y - L.y[k]).toFixed(3);
    out.push(row);
  }
  return { sNose: drive.sNose, len: L.length, rows: out };
});
console.log('sNose', rows.sNose, 'len', rows.len);
for (const r of rows.rows) console.log(JSON.stringify(r));
await browser.close(); server.close();
