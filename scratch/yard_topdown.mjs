// Top-down (near-orthographic) shot of a region, with a 0.5-unit world grid drawn over it, to place props.
// Usage: node scratch/yard_topdown.mjs cx cz halfSize out.png
import fs from 'node:fs';
import sharp from 'sharp';
import { chromium } from 'playwright-core';
const [cx, cz, half, out] = [Number(process.argv[2]), Number(process.argv[3]), Number(process.argv[4]), process.argv[5]];
const exe = [process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',process.env.HOME + '/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-angle=metal'] });
const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
await page.goto('http://localhost:5174/?capture', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 90000 });
await page.evaluate(({ cx, cz, half }) => {
  if (window.__LENS__?.uDofStrength) window.__LENS__.uDofStrength.value = 0;
  const cam = window.__CAMERA__;
  const h = 60;
  cam.position.set(cx, h, cz); cam.up.set(0, 0, -1); cam.lookAt(cx, 0, cz);
  cam.aspect = 1; cam.fov = (2 * Math.atan(half / (h - 1.0)) * 180) / Math.PI; cam.updateProjectionMatrix();
  window.__RENDER_FRAME__();
}, { cx, cz, half });
const shot = await page.screenshot();
await browser.close();
// grid lines every 0.5 units, labels skipped: x increases right, z increases down
const W = 900; const svg = [];
for (let v = Math.ceil((cx - half) * 2) / 2; v <= cx + half; v += 0.5) { const p = ((v - (cx - half)) / (2 * half)) * W; svg.push(`<line x1="${p}" y1="0" x2="${p}" y2="${W}" stroke="${Number.isInteger(v) ? '#f0f' : '#0ff'}" stroke-width="1"/><text x="${p + 2}" y="12" fill="#fff" font-size="11">${v}</text>`); }
for (let v = Math.ceil((cz - half) * 2) / 2; v <= cz + half; v += 0.5) { const p = ((v - (cz - half)) / (2 * half)) * W; svg.push(`<line x1="0" y1="${p}" x2="${W}" y2="${p}" stroke="${Number.isInteger(v) ? '#f0f' : '#0ff'}" stroke-width="1"/><text x="2" y="${p - 2}" fill="#fff" font-size="11">${v}</text>`); }
await sharp(shot).composite([{ input: Buffer.from(`<svg width="${W}" height="${W}" xmlns="http://www.w3.org/2000/svg">${svg.join('')}</svg>`) }]).toFile(out);
