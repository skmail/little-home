// Experiment: which GL calls take the time in the frames after an architecture switch (classic).
// Use: node scratch/dev/gl_time.mjs [port=5292]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, launch } from '../perf/lib.mjs';
const port = Number(process.argv[2] ?? 5292);
const FILE = path.join(ROOT, 'src/scene/architecture.ts');
const original = fs.readFileSync(FILE, 'utf8');
const { browser } = await launch();
const server = spawn('npx', ['vite', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((ok) => server.stdout.on('data', (d) => d.toString().includes('Local:') && ok()));
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  const logs = [];
  page.on('console', (m) => m.text().startsWith('[section]') && logs.push(m.text()));
  await page.goto(`http://localhost:${port}/?probe=1${process.argv[3] ?? ''}`);
  await page.waitForFunction(() => window.__SCENE_READY__ === true, null, { timeout: 240000 });
  await page.evaluate(() => window.__SET_NIGHT__(1));
  await page.waitForTimeout(3000);
  await page.evaluate(() => {
    const gl = window.__RENDERER__.getContext();
    const T = (window.__GLT__ = { on: false, by: {}, frames: [], cur: {}, worst: [0, null] });
    for (const k of Object.keys(WebGL2RenderingContext.prototype)) {
      const f = gl[k];
      if (typeof f !== 'function') continue;
      gl[k] = function (...a) {
        if (!T.on) return f.apply(gl, a);
        const t0 = performance.now();
        try { return f.apply(gl, a); } finally {
          const d = performance.now() - t0;
          const e = (T.by[k] ??= [0, 0, 0]); e[0] += d; e[1]++; e[2] = Math.max(e[2], d);
          const c = (T.cur[k] ??= [0, 0]); c[0] += d; c[1]++;
        }
      };
    }
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => raf((now) => {
      T.cur = {};
      const t0 = performance.now();
      try { cb(now); } finally {
        const d = performance.now() - t0;
        if (T.on && d > T.worst[0]) T.worst = [d, Object.entries(T.cur).sort((a, b) => b[1][0] - a[1][0]).slice(0, 8).map(([k, [t, n]]) => `${k} ${t.toFixed(1)}ms n${n}`), new Error().stack];
      }
    });
    const loop = () => raf((now) => { if (T.on) T.frames.push(performance.now()); loop(); });
    loop();
  });
  await page.evaluate(() => (window.__GLT__.on = true));
  fs.writeFileSync(FILE, original.replace('const deckBase = 0.22;', 'const deckBase = 0.22; // x'));
  for (const t0 = Date.now(); !logs.some((l) => l.includes('walk grid')); ) { if (Date.now() - t0 > 60000) throw new Error('no log'); await page.waitForTimeout(50); }
  await page.waitForTimeout(500);
  const r = await page.evaluate(() => { const T = window.__GLT__; T.on = false; const g = T.frames.slice(1).map((t, i) => t - T.frames[i]); return { by: Object.entries(T.by).sort((a, b) => b[1][0] - a[1][0]).slice(0, 12).map(([k, [t, n, m]]) => `${k} ${t.toFixed(1)}ms n${n} max${m.toFixed(1)}`), maxGap: Math.max(...g).toFixed(1), worst: [T.worst[0].toFixed(1), T.worst[1]] }; });
  console.log(logs.join(' | '));
  console.log(JSON.stringify(r, null, 1));
} finally {
  fs.writeFileSync(FILE, original);
  await browser.close();
  server.kill();
}
