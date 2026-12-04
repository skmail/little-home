// Steady-state allocation by function: CDP sampling heap profiler over `ms` of the live loop.
// Needs an unminified build. Use: node scratch/perf/alloc_profile.mjs <dist> [case=classic-orbit] [ms=4000] [top=25]
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { CASES, VIEW } from './lib.mjs';
const [distArg, name = 'classic-orbit', msArg = '4000', topArg = '25'] = process.argv.slice(2);
const dist = path.resolve(distArg);
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };
const executablePath = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'] });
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
  // Past the loader fade and the rustle bake.
  await page.waitForTimeout(4000);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('HeapProfiler.enable');
  if (name.includes('walk')) await page.keyboard.down('KeyW');
  const frames0 = await page.evaluate(() => new Promise((r) => { let n = 0; const t = () => { n++; window.__FR__ = n; requestAnimationFrame(t); }; requestAnimationFrame(t); r(0); }));
  await cdp.send('HeapProfiler.startSampling', { samplingInterval: 512, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
  await page.waitForTimeout(+msArg);
  const { profile } = await cdp.send('HeapProfiler.stopSampling');
  const frames = await page.evaluate(() => window.__FR__);
  const by = new Map();
  const walk = (n, stack) => {
    const k = `${n.callFrame.functionName || '(anon)'}:${n.callFrame.lineNumber + 1}`;
    if (n.selfSize) by.set(k, (by.get(k) ?? 0) + n.selfSize);
    for (const c of n.children) walk(c, stack);
  };
  walk(profile.head, []);
  const total = [...by.values()].reduce((a, b) => a + b, 0);
  console.log(`${name}: ${(total / 1e6).toFixed(2)} MB sampled over ${frames} frames = ${(total / frames / 1024).toFixed(1)} KB/frame`);
  [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, +topArg).forEach(([k, v]) => console.log(`  ${(v / frames / 1024).toFixed(2).padStart(8)} KB/frame  ${k}`));
} finally { await browser.close(); }
