// Focus flicker probe: orbit-drag the live app (autofocus on, not capture mode) and track
// image sharpness (mean |Laplacian|) frame to frame. A focus jump shows as a sharpness swing
// that the camera motion alone does not explain; compare before/after on the same path.
// usage: node scratch/focus_orbit_flicker.mjs [url] [preset-key] [out-dir]
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { mkdirSync, writeFileSync } from 'node:fs';

const URL = process.argv[2] ?? 'http://localhost:5174/';
const PRESET = process.argv[3] ?? '3';
const OUT = process.argv[4] ?? 'scratch/focus_orbit';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  executablePath: process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  args: ['--use-angle=metal'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
// three.js reports shader compile failures on the console, not as page errors.
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
await page.goto(URL, { waitUntil: 'load' });
// Debug handles exist only in capture mode, which snaps focus; wait for the scene UI instead.
await page.waitForSelector('.scene-bar', { timeout: 90000 });
await page.waitForTimeout(4000);
await page.keyboard.press(PRESET);
await page.waitForTimeout(4500);

async function sharpness(buf) {
  const { data, info } = await sharp(buf).greyscale().raw().toBuffer({ resolveWithObject: true });
  const w = info.width, h = info.height;
  let sum = 0, n = 0;
  for (let y = 1; y < h - 1; y += 2) {
    for (let x = 1; x < w - 1; x += 2) {
      const i = y * w + x;
      sum += Math.abs(4 * data[i] - data[i - 1] - data[i + 1] - data[i - w] - data[i + w]);
      n++;
    }
  }
  return sum / n;
}

const frames = [];
const grab = async (phase) => {
  const t = Date.now();
  const buf = await page.screenshot({ type: 'jpeg', quality: 92 });
  frames.push({ t, phase, s: await sharpness(buf) });
  if (frames.length % 6 === 0) writeFileSync(`${OUT}/f${String(frames.length).padStart(3, '0')}_${phase}.jpg`, buf);
};

for (let i = 0; i < 6; i++) await grab('rest');
const cx = 640, cy = 400;
await page.mouse.move(cx, cy);
await page.mouse.down();
// Slow, steady orbit drag: 360 px over ~3 s.
for (let i = 1; i <= 24; i++) {
  await page.mouse.move(cx + i * 15, cy + Math.sin(i / 5) * 6);
  await grab('drag');
}
await page.mouse.up();
for (let i = 0; i < 20; i++) await grab('settle');

const t0 = frames[0].t;
const mean = frames.reduce((a, f) => a + f.s, 0) / frames.length;
const deltas = frames.slice(1).map((f, i) => ({ phase: f.phase, d: Math.abs(f.s - frames[i].s) / mean }));
const stat = (phase) => {
  const ds = deltas.filter((x) => x.phase === phase).map((x) => x.d).sort((a, b) => a - b);
  return { max: +(ds.at(-1) * 100).toFixed(1), p90: +(ds[Math.floor(ds.length * 0.9)] * 100).toFixed(1), n: ds.length };
};
const summary = { meanSharpness: +mean.toFixed(2), rest: stat('rest'), drag: stat('drag'), settle: stat('settle'), errors };
writeFileSync(`${OUT}/trace.json`, JSON.stringify({ summary, frames: frames.map((f) => ({ t: f.t - t0, phase: f.phase, s: +f.s.toFixed(2) })) }, null, 1));
console.log('sharpness trace:', frames.map((f) => f.s.toFixed(1)).join(' '));
console.log('frame-to-frame sharpness change, % of mean:', JSON.stringify(summary));
await browser.close();
