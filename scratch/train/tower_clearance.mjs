// For each lattice tower target in trainTrack.ts: its spot on the line, and the horizontal distance
// to the nearest other stretch of line (beyond 5 arc units of its own) running lower than its
// deck (> 0.35 below). Under ~1.6 a tower
// stands right beside (in front of) a lower bridge. Use: node scratch/train/tower_clearance.mjs <distDir>
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const distDir = path.resolve(process.argv[2]);
const src = fs.readFileSync('src/scene/trainTrack.ts', 'utf8');
const block = src.slice(src.indexOf('const ironTowerTargets'), src.indexOf('\n  ];', src.indexOf('const ironTowerTargets')));
const targets = [...block.matchAll(/pt: \[\s*([-\d.]+),\s*([-\d.]+),\s*([-\d.]+)\]/g)].map((m) => m.slice(1, 4).map(Number));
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
await page.waitForFunction(() => window.__SCENE_READY__ === true, null, { timeout: 180000 });
const rows = await page.evaluate((targets) => {
  const L = window.__SCENE__.getObjectByName('steamTrain').userData.drive.line, n = L.x.length;
  return targets.map(([x, y, z]) => {
    let b = Infinity, bk = 0;
    for (let k = 0; k < n; k++) { const d = Math.hypot(L.x[k] - x, L.y[k] - y, L.z[k] - z); if (d < b) { b = d; bk = k; } }
    const tx = L.x[bk], ty = L.y[bk], tz = L.z[bk];
    let c = Infinity, ck = -1;
    for (let k = 0; k < n; k++) { const ds = Math.abs(k - bk) * L.step; if (ty - L.y[k] <= 0.35 || Math.min(ds, L.length - ds) < 5) continue; const d = Math.hypot(L.x[k] - tx, L.z[k] - tz); if (d < c) { c = d; ck = k; } }
    return { pt: [x, y, z], s: +(bk * L.step).toFixed(1), deckY: +ty.toFixed(2), lowerLine: +c.toFixed(2), lowerS: +(ck * L.step).toFixed(1), lowerY: ck >= 0 ? +L.y[ck].toFixed(2) : null };
  });
}, targets);
for (const r of rows) console.log(JSON.stringify(r));
await browser.close(); server.close();
