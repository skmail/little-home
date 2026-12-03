// Lists every instanced / large mesh in a scene and whether its material has the walker push.
// Use: node scratch/push/mesh_audit.mjs <distDir> <scene>
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const distDir = path.resolve(process.argv[2]);
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const f = path.join(distDir, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f)); } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const exe = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist', '--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
await page.goto(`http://localhost:${server.address().port}/?probe=1&scene=${process.argv[3]}&control=first`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, null, { timeout: 120000 });
await page.waitForTimeout(1000);
const rows = await page.evaluate(() => {
  const R = window.__RENDERER__; window.__RENDER_FRAME__();
  const out = [];
  window.__SCENE__.traverse((o) => {
    if (!o.isMesh) return;
    const verts = o.geometry?.attributes?.position?.count || 0;
    const n = o.isInstancedMesh ? o.count : 1;
    if (!o.isInstancedMesh && verts < 3000) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const u = R.properties.get(mats[0])?.uniforms;
    const map = mats[0]?.map?.image?.width ? `${mats[0].map.image.width}px` : '';
    out.push({ name: o.name || o.parent?.name || '', inst: n, verts, push: u?.uPushScale ? +u.uPushScale.value.toFixed(2) : null, canopy: u?.uWindCanopy?.value ?? null, wind: Boolean(u?.uWindTime), alphaTest: mats[0].alphaTest, side: mats[0].side, map, vis: o.visible });
  });
  return out;
});
for (const r of rows) console.log(JSON.stringify(r));
await browser.close(); server.close();
