// Walk hitch probe: rAF gaps next to the app's own CPU time per frame (main.ts __CPU_FRAME_MS__),
// so a long gap reads as a CPU spike (script) or not (GPU, compositor, GC outside frame()).
// Use: node scratch/perf/walk_hitch.mjs <dist> [case=classic-walk] [secs=10] [--toggle-night] [--keys=2,3,4]
//   orbit cases record without input; --toggle-night presses 't' (day<->night) as recording starts
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { CASES, VIEW } from './lib.mjs';
const dist = path.resolve(process.argv.slice(2).filter((a) => !a.startsWith('--'))[0]);
const pos = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const name = pos[1] || 'classic-walk';
const secs = +(pos[2] || 10);
const walk = name.includes('walk') && !process.argv.includes('--idle');
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };
const executablePath = [process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox', ...(process.argv.includes('--vsync') ? [] : ['--disable-frame-rate-limit', '--disable-gpu-vsync'])] });
// --vsync: keep the browser's frame clock (headless: 60 Hz) instead of running uncapped.
try {
  const page = await (await browser.newContext({ viewport: VIEW, deviceScaleFactor: 2 })).newPage();
  await page.route('http://scene.local/**', async (route) => {
    const p = new URL(route.request().url()).pathname;
    const f = path.join(dist, p === '/' ? '/index.html' : p);
    if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
    else await route.fulfill({ status: 404, body: '' });
  });
  await page.goto(`http://scene.local/?probe=1${CASES[name].q}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 180000 });
  // --audio-first: start audio with a neutral key (Shift) 2 s before recording.
  if (process.argv.includes('--audio-first')) { await page.keyboard.press('Shift'); await page.waitForTimeout(2000); }
  // --draw-all: two live frames with frustum culling off (every object drawn once), then restore.
  if (process.argv.includes('--draw-all')) {
    await page.evaluate(() => { window.__FC__ = []; window.__SCENE__.traverse((o) => { if (o.frustumCulled) { o.frustumCulled = false; window.__FC__.push(o); } }); });
    await page.waitForTimeout(300);
    await page.evaluate(() => { for (const o of window.__FC__) o.frustumCulled = true; });
  }
  await page.waitForTimeout(1500);
  // --gc-first: full GC through CDP right before recording.
  if (process.argv.includes('--gc-first')) { const cdp = await page.context().newCDPSession(page); await cdp.send('HeapProfiler.collectGarbage'); await page.waitForTimeout(100); }
  await page.evaluate(() => {
    window.__LOG__ = [];
    let last = performance.now();
    // Time the shadow update and the composer inside each app frame.
    let sh = 0, comp = 0;
    const wrap = (obj, key, add) => { const f = obj[key].bind(obj); obj[key] = (...a) => { const t0 = performance.now(); const r = f(...a); add(performance.now() - t0); return r; }; };
    wrap(window.__HYBRID_SHADOWS__, 'update', (d) => { sh += d; });
    wrap(window.__COMPOSER__, 'render', (d) => { comp += d; });
    // Static shadow re-renders per frame.
    const hs = window.__HYBRID_SHADOWS__;
    window.__STATIC_RENDERS__ = 0;
    const rcs = hs.renderCasterSet.bind(hs);
    hs.renderCasterSet = (r, rt, set) => { if (set === hs.staticCasters) window.__STATIC_RENDERS__++; return rcs(r, rt, set); };
    // GL upload bytes per frame (bufferData + bufferSubData), and calls over 64 KB.
    const gl = window.__RENDERER__.getContext();
    window.__UPB__ = 0; window.__UPBIG__ = [];
    for (const name of ['bufferData', 'bufferSubData']) {
      const o = gl[name].bind(gl);
      gl[name] = (...a) => {
        const d = name === 'bufferData' ? a[1] : a[2];
        let s = typeof d === 'number' ? d : d?.byteLength ?? 0;
        if (name === 'bufferSubData' && a[4]) s = a[4] * d.BYTES_PER_ELEMENT;
        window.__UPB__ += s;
        if (s > 1024) window.__UPBIG__.push(`${name === 'bufferData' ? 'D' : 'S'}${(s / 1024) | 0}k`);
        return o(...a);
      };
    }
    // CPU ms per composer pass per frame; the log shows the slowest pass.
    window.__PASS__ = {};
    for (const pass of window.__COMPOSER__.passes) {
      const nm = pass.constructor.name || 'pass';
      const o = pass.render.bind(pass);
      pass.render = (...a) => { const t0 = performance.now(); const r = o(...a); window.__PASS__[nm] = (window.__PASS__[nm] ?? 0) + performance.now() - t0; return r; };
    }
    // Sync points and texture uploads per frame (readback, fences, texture data), by call name.
    window.__SYNC__ = {};
    for (const name of ['readPixels', 'getBufferSubData', 'clientWaitSync', 'fenceSync', 'finish', 'texSubImage2D', 'texImage2D', 'texSubImage3D', 'generateMipmap', 'copyTexSubImage2D', 'blitFramebuffer']) {
      if (!gl[name]) continue;
      const o = gl[name].bind(gl);
      gl[name] = (...a) => { const t0 = performance.now(); const r = o(...a); const k = name; const e = (window.__SYNC__[k] ??= [0, 0]); e[0]++; e[1] += performance.now() - t0; return r; };
    }
    // Our tick runs right after the app's frame in the same rAF turn; it reads the app's CPU time.
    const tick = (t) => {
      const cpu = window.__CPU_FRAME_MS__;
      const sync = Object.entries(window.__SYNC__).map(([k, v]) => `${k}x${v[0]}:${v[1].toFixed(1)}`).join(',');
      window.__SYNC__ = {};
      const slow = Object.entries(window.__PASS__).sort((x, y) => y[1] - x[1])[0];
      window.__PASS__ = {};
      const passTxt = slow ? ` ${slow[0]}:${slow[1].toFixed(1)}` : '';
      window.__LOG__.push([t - last, cpu.length ? cpu[cpu.length - 1] : -1, sh, comp, window.__UPB__ / 1024, 'calls ' + window.__RENDERER__.info.render.calls + ' static ' + window.__STATIC_RENDERS__ + passTxt + (sync ? ' ' + sync : '')]);
      window.__STATIC_RENDERS__ = 0;
      window.__UPB__ = 0; window.__UPBIG__ = [];
      sh = 0; comp = 0;
      cpu.length = 0;
      last = t;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  if (process.argv.includes('--toggle-night')) await page.keyboard.press('t');
  // --exp=<js>: evaluated in the page before recording (bisect: switch a part off).
  const exp = (process.argv.find((a) => a.startsWith('--exp=')) || '').slice(6);
  if (exp) await page.evaluate(exp);
  // --noop-key: press a key the app ignores (input-path control).
  if (process.argv.includes('--noop-key')) await page.keyboard.press('KeyZ');
  // --keys=2,3,4: press each key 1.5 s apart while recording (orbit preset flights).
  const keys = (process.argv.find((a) => a.startsWith('--keys=')) || '').slice(7).split(',').filter(Boolean);
  const keyTimer = keys.length && (async () => { for (const k of keys) { await page.keyboard.press(k); await page.waitForTimeout(1500); } })();
  if (walk) await page.keyboard.down('KeyW');
  const side = walk && setInterval(() => { page.keyboard.press(Math.random() < 0.5 ? 'KeyA' : 'KeyD', { delay: 300 }).catch(() => {}); }, 900);
  await page.waitForTimeout(secs * 1000);
  if (side) clearInterval(side);
  if (walk) await page.keyboard.up('KeyW');
  const log = await page.evaluate(() => window.__LOG__);
  const cpus = log.map((r) => r[1]).filter((c) => c >= 0).sort((a, b) => a - b);
  console.log(`${name}: ${log.length} frames, app CPU p50 ${cpus[cpus.length >> 1].toFixed(2)} p95 ${cpus[Math.floor(cpus.length * 0.95)].toFixed(2)} max ${cpus.at(-1).toFixed(2)} ms`);
  const idx = log.map((r, i) => [r[0], i]).sort((a, b) => b[0] - a[0]).slice(0, 8);
  for (const [, i] of idx) {
    const around = log.slice(Math.max(0, i - 2), i + 2).map((r) => `${r[0].toFixed(1)}/${r[1].toFixed(1)}/${r[2].toFixed(1)}/${r[3].toFixed(1)}/${r[4].toFixed(0)}k${r[5] ? '(' + r[5] + ')' : ''}`).join('  ');
    console.log(`  gap ${log[i][0].toFixed(1)} ms at frame ${i}: [gap/cpu/shadow/composer/upload] ${around}`);
  }
} finally { await browser.close(); }
