// Push-away video: the real first-person walker (real physics + real uniform updates) walks
// straight through a plant patch. Every frame is rendered twice from the same state:
// left = push off (uPlayerActive 0), right = push on. Two clips:
//   third - camera follows beside/behind the walker, raw render (no DoF), walker drawn as a capsule
//   first - the player's own eye, full post stack
// Use: node scratch/push/push_video.mjs <distDir> <outDir> <startX> <startZ> <seconds>
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const distDir = path.resolve(process.argv[2]);
const outDir = path.resolve(process.argv[3]);
const sx = +process.argv[4], sz = +process.argv[5], secs = +(process.argv[6] || 3);
const FPS = 30, W = 800, H = 500;
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const f = path.join(distDir, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f)); } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const exe = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist', '--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: W, height: H } });
await page.goto(`http://localhost:${server.address().port}/?probe=1&scene=modern&control=first`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true && window.__FP__, null, { timeout: 120000 });
await page.waitForTimeout(1500);

await page.evaluate(([sx, sz]) => {
  window.requestAnimationFrame = () => 0;
  const R = window.__RENDERER__;
  let U = null;
  window.__SCENE__.traverse((o) => { const u = o.material && R.properties.get(o.material)?.uniforms; if (!U && u && u.uPlayerActive) U = u; });
  window.__U__ = U;
  // Freeze the clock-driven wind so the only motion is the push.
  Object.defineProperty(U.uWindStrength, 'value', { get: () => 0.35, set: () => {}, configurable: true });
  // yaw 3pi/2 faces +x (measured by fp_walk.mjs).
  window.__FP__.setPose(sx, 2.2, sz, Math.PI * 1.5, -0.32);
  for (let i = 0; i < 70; i++) window.__FP__.stepInput(1 / 60, {});
  // Hide the HUD so only the scene is in the clip.
  for (const el of document.body.children) if (el.tagName !== 'CANVAS' && el.tagName !== 'SCRIPT' && !el.querySelector('canvas')) el.style.visibility = 'hidden';
  const cv = document.createElement('canvas'); cv.id = '__mk'; cv.width = innerWidth; cv.height = innerHeight;
  cv.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:99'; document.body.appendChild(cv);
  const label = document.createElement('div'); label.id = '__lb';
  label.style.cssText = 'position:fixed;left:14px;top:12px;z-index:100;font:600 22px system-ui;color:#fff;text-shadow:0 1px 3px #000';
  document.body.appendChild(label);
}, [sx, sz]);

// One frame: render the current walker state with push off/on, for the given view.
const shoot = async (view, push, file) => {
  await page.evaluate(([view, push]) => {
    const fp = window.__FP__, cam = window.__CAMERA__, R = window.__RENDERER__, U = window.__U__;
    const s = fp.getState();
    const saved = U.uPlayerActive.value;
    U.uPlayerActive.value = push ? 1 : 0;
    const g = document.getElementById('__mk').getContext('2d');
    g.clearRect(0, 0, innerWidth, innerHeight);
    document.getElementById('__lb').textContent = push ? 'push ON' : 'push OFF';
    if (view === 'third') {
      const eye = cam.position.clone(), q = cam.quaternion.clone();
      cam.position.set(s.x - 0.75, s.y + 0.62, s.z - 0.55);
      cam.lookAt(s.x + 0.25, s.y + 0.12, s.z);
      cam.updateMatrixWorld(true);
      R.setRenderTarget(null); R.render(window.__SCENE__, cam);
      // Walker body: a capsule from feet to head (radius 0.14) drawn on top.
      const P = (y) => { const v = cam.position.clone().set(s.x, y, s.z).project(cam); return [(v.x * 0.5 + 0.5) * innerWidth, (-v.y * 0.5 + 0.5) * innerHeight]; };
      const a = P(s.y + 0.02), b = P(s.y + 0.52);
      const r = 16;
      g.strokeStyle = 'rgba(255,60,40,0.85)'; g.lineWidth = r; g.lineCap = 'round';
      g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke();
      cam.position.copy(eye); cam.quaternion.copy(q); cam.updateMatrixWorld(true);
    } else {
      window.__RENDER_FRAME__();
    }
    U.uPlayerActive.value = saved;
  }, [view, push]);
  await page.screenshot({ path: file });
};

const n = Math.round(secs * FPS);
for (let f = 0; f < n; f++) {
  // Real walker physics at walk speed; this also updates the push uniforms exactly as in play.
  await page.evaluate(() => { for (let i = 0; i < 2; i++) window.__FP__.stepInput(1 / 60, { forward: 1 }); });
  const id = String(f).padStart(4, '0');
  for (const view of ['third', 'first']) {
    await shoot(view, false, path.join(outDir, `${view}_off_${id}.png`));
    await shoot(view, true, path.join(outDir, `${view}_on_${id}.png`));
  }
}
await browser.close(); server.close();

for (const view of ['third', 'first']) {
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(outDir, `${view}_off_%04d.png`),
    '-framerate', String(FPS), '-i', path.join(outDir, `${view}_on_%04d.png`),
    '-filter_complex', '[0][1]hstack=inputs=2,pad=iw+0:ih:0:0', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18',
    path.join(outDir, `${view}.mp4`)]);
}
// Both clips in one file: third-person, then first-person.
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', path.join(outDir, 'third.mp4'), '-i', path.join(outDir, 'first.mp4'),
  '-filter_complex', '[0][1]concat=n=2:v=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', path.join(outDir, 'push_off_vs_on.mp4')]);
console.log(path.join(outDir, 'push_off_vs_on.mp4'));
