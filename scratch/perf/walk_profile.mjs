// CPU profile of walking: W held for `ms` (default 600: the start of a walk), self time per function.
// Needs an unminified build. Use: node scratch/perf/walk_profile.mjs <dist> [case=classic-walk] [ms=600] [top=25]
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { CASES, VIEW } from './lib.mjs';
const [distArg, name = 'classic-walk', msArg = '600', topArg = '25'] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const dist = path.resolve(distArg);
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };
const executablePath = [process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox', '--disable-frame-rate-limit', '--disable-gpu-vsync'] });
try {
  const ctx = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.route('http://scene.local/**', async (route) => {
    const p = new URL(route.request().url()).pathname;
    const f = path.join(dist, p === '/' ? '/index.html' : p);
    if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
    else await route.fulfill({ status: 404, body: '' });
  });
  await page.goto(`http://scene.local/?probe=1${CASES[name].q}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 180000 });
  await page.waitForTimeout(1500);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 100 });
  await cdp.send('Profiler.start');
  if (name.includes('walk')) await page.keyboard.down('KeyW');
  // --toggle-night: profile a day<->night shift ('t').
  if (process.argv.includes('--toggle-night')) await page.keyboard.press('t');
  await page.waitForTimeout(+msArg);
  const { profile } = await cdp.send('Profiler.stop');
  const self = new Map();
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  for (let i = 0; i < profile.samples.length; i++) {
    const n = byId.get(profile.samples[i]);
    const k = `${n.callFrame.functionName || '(anon)'}:${n.callFrame.lineNumber + 1}`;
    self.set(k, (self.get(k) ?? 0) + (profile.timeDeltas[i] || 0) / 1000);
  }
  const total = [...self.values()].reduce((a, b) => a + b, 0);
  console.log(`${name}: ${msArg} ms walking, ${total.toFixed(0)} ms sampled; self time:`);
  [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, +topArg).forEach(([k, v]) => console.log(`  ${v.toFixed(1).padStart(7)} ms  ${k}`));
} finally { await browser.close(); }
