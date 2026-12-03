// Lists every InstancedMesh with a wind push in a scene: name, count, push params.
// Use: node scratch/foley/mesh_list.mjs <distDir> <scene>
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const [distDir, scene] = [path.resolve(process.argv[2]), process.argv[3]];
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
const out = await page.evaluate(() => { window.requestAnimationFrame = () => 0; const fp = window.__FP__; const res = []; for (let round = 0; round < 5; round++) { fp.setPose(2.25, 2.2, 4.25, Math.PI * 1.5, -0.32); for (let i = 0; i < 60; i++) fp.stepInput(1/60, {}); const t0 = performance.now(); for (let i = 0; i < 300; i++) fp.stepInput(1/60, { forward: 1 }); res.push((performance.now() - t0) / 300); } return ["ms per walker step, 5 rounds: " + res.map(v => v.toFixed(3)).join(" ")];
  const rows = [];
  window.__SCENE__.traverse((o) => {
    if (!o.isInstancedMesh) return;
    const w = o.material?.userData?.windPush;
    rows.push(`${o.name || '(none)'} n=${o.count} ${w ? `push=${w.pushScale} pivot=${w.crownPivot} canopy=${w.canopy} radial=${w.radial}` : '-'}`);
  });
  return rows;
});
console.log(out.join('\n'));
await browser.close(); server.close();
