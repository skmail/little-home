// Lens A/B: live app (?probe), each preset view shot with the lens on and off.
// Usage: node scratch/lens/ab.mjs <outDir> [url]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
const out = process.argv[2]; fs.mkdirSync(out, { recursive: true });
const url = process.argv[3] || 'http://localhost:5173/?probe';
const exe = [process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'] });
let navs = 0;
try {
  const page = await (await browser.newContext({ viewport: { width: +(process.env.W || 1200), height: +(process.env.H || 750) }, deviceScaleFactor: +(process.env.DSF || 1) })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) navs++; });
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 60000 });
  await page.waitForTimeout(2500);
  const shoot = async (name) => {
    await page.waitForTimeout(2500); // the focus band settles
    await page.screenshot({ path: `${out}/${name}_on.png` });
    const band = await page.evaluate(() => window.__LENS_BAND__());
    await page.evaluate(() => { window.__lensKeep = window.__LENS__.uDofStrength.value; window.__LENS__.uDofStrength.value = 0; });
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${out}/${name}_off.png` });
    await page.evaluate(() => { window.__LENS__.uDofStrength.value = window.__lensKeep; });
    console.log(name, 'band', band.map((v) => v.toFixed(2)).join('..'));
  };
  await shoot('hero');
  for (const k of (process.env.KEYS || '12345').split('')) {
    await page.keyboard.press(k);
    await page.waitForTimeout(1600);
    await shoot('p' + k);
  }
  console.log('errors:', errors.length ? errors.slice(0, 5) : 'none', 'navs', navs);
} finally { await browser.close(); }
