import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const distDir = path.resolve('dist');
const mimeTypes = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };
const candidates = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];
const executablePath = candidates.find(p => fs.existsSync(p));

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
});

const errors = [];
try {
  const page = await (await browser.newContext({ viewport: { width: 1024, height: 571 } })).newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console.error: ${m.text()}`); });

  await page.route('http://scene.local/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const filePath = path.join(distDir, pathname === '/' ? '/index.html' : pathname);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      await route.fulfill({ status: 200, contentType: mimeTypes[path.extname(filePath)] || 'application/octet-stream', body: fs.readFileSync(filePath) });
    } else await route.fulfill({ status: 404, body: 'Not found' });
  });

  await page.goto('http://scene.local/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 15000 });

  const initialLabel = await page.locator('button').textContent();
  await page.locator('button').click();
  await page.waitForTimeout(350);
  const afterStartLabel = await page.locator('button').textContent();

  // Fly through cinema presets (Watermill -> Bridge -> Castle) while audio runs & updates 3D listener + distance clarity
  for (const key of ['2', '3', '4']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(450);
  }
  // Toggle mute with M hotkey and back on
  await page.keyboard.press('m');
  await page.waitForTimeout(150);
  const afterMuteLabel = await page.locator('button').textContent();
  await page.keyboard.press('m');
  await page.waitForTimeout(150);
  const afterUnmuteLabel = await page.locator('button').textContent();

  console.log(JSON.stringify({ initialLabel, afterStartLabel, afterMuteLabel, afterUnmuteLabel, errors }, null, 2));
  if (errors.length > 0 || !afterStartLabel?.includes('On') || !afterMuteLabel?.includes('Off') || !afterUnmuteLabel?.includes('On')) {
    process.exitCode = 1;
  }
} finally {
  await browser.close();
}
