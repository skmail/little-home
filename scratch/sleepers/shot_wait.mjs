// Shoots the view of a pasted debug report (the ` key in the app).
// Use: node scratch/debug_view_shot.mjs <distDir> <report.txt> <out.png> [night]
// Also takes extra views: EXTRA="name:px,py,pz:tx,ty,tz:fov;..." saved next to <out.png>.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const distDir = path.resolve(process.argv[2]);
const report = Object.fromEntries(fs.readFileSync(process.argv[3], 'utf8').split('\n').filter((l) => l.includes(': ')).map((l) => { const i = l.indexOf(': '); return [l.slice(0, i), l.slice(i + 2).trim()]; }));
const out = process.argv[4];
const night = process.argv[5] !== undefined ? Number(process.argv[5]) : Number(report.night || 0);
const vec = (s) => s.split(',').map(Number);
const [vw, vh, dpr] = report.view.match(/(\d+)x(\d+) @([\d.]+)x/).slice(1).map(Number);
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const executablePath = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));

const views = [{ file: out, pos: vec(report.camera), target: vec(report['looking at']), fov: Number(report.fov) }];
for (const e of (process.env.EXTRA || '').split(';').filter(Boolean)) {
  const [name, p, t, fov] = e.split(':');
  views.push({ file: path.join(path.dirname(out), `${name}.png`), pos: vec(p), target: vec(t), fov: Number(fov || report.fov) });
}

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'],
});
try {
  const page = await (await browser.newContext({ viewport: { width: vw, height: vh }, deviceScaleFactor: dpr })).newPage();
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('CONSOLE', (m.text().includes('Shader Error') ? m.text().split('\n').filter((l) => /ERROR|Error/.test(l)).join(' | ') : m.text().slice(0, 200))); });
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  await page.route('http://scene.local/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const filePath = path.join(distDir, pathname === '/' ? '/index.html' : pathname);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      await route.fulfill({ status: 200, contentType: mime[path.extname(filePath)] || 'application/octet-stream', body: fs.readFileSync(filePath) });
    } else await route.fulfill({ status: 404, body: 'Not found' });
  });
  await page.goto(`http://scene.local/?capture=1&scene=${report.scene}&control=${report.control}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 25000 });
  await page.waitForTimeout(Number(process.env.WAIT || 0));
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  for (const v of views) {
    await page.evaluate(({ pos, target, fov, night }) => {
      window.__SET_NIGHT__(night);
      window.__SET_CAMERA__(pos[0], pos[1], pos[2], target[0], target[1], target[2], fov);
      window.__RENDER_FRAME__();
    }, { ...v, night });
    await page.screenshot({ path: v.file, type: 'png' });
    console.log('shot', v.file);
  }
} finally {
  await browser.close();
}
