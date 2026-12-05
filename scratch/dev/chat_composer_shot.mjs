// Opens the in-game chat (Enter) and shoots the composer row (idle and hovered target button),
// then opens the marking toolbar and shoots it with each tool active.
// Usage: node scratch/dev/chat_composer_shot.mjs [url]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
const executablePath = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(p => fs.existsSync(p));
const url = process.argv[2] ?? 'http://localhost:5173/';
const out = 'scratch/out/dev';
const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
await page.goto(url);
await page.waitForSelector('canvas');
await page.waitForTimeout(3000);
await page.mouse.click(640, 400);
await page.keyboard.press('Enter');
const composer = page.locator('.cb-composer');
await composer.waitFor({ state: 'visible' });
const svg = await page.locator('.cb-at svg').count();
if (svg !== 1) throw new Error(`target button has ${svg} svg icons, want 1`);
await composer.screenshot({ path: `${out}/composer.png` });
await page.locator('.cb-at').hover();
await page.waitForTimeout(200);
await composer.screenshot({ path: `${out}/composer_hover.png` });
await page.locator('.cb-at').click();
const tools = page.locator('.pk-tools');
await tools.waitFor({ state: 'visible' });
const n = await page.locator('.pk-tool').count();
const icons = await page.locator('.pk-tool svg').count();
if (icons !== n) throw new Error(`${icons} of ${n} tool buttons have an svg icon`);
for (let i = 0; i < n; i++) {
  await page.locator('.pk-tool').nth(i).click();
  await page.mouse.move(5, 795);
  await page.waitForTimeout(150);
  await tools.screenshot({ path: `${out}/tools_${i}.png` });
}
console.log('ok', out);
await browser.close();
