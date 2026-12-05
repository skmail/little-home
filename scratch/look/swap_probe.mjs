// Live effect switch cost (docs/plan.md step 12): for each effect in src/look/effects/, in each scene,
// switch it on and off again in the running dev page (setEffects, the path of the effect dropdown and
// of ctx.useEffects) and record what the main thread does.
//   block  = the longest main-thread block in the switch window: max of long tasks (>= 50 ms, observer),
//            each rAF callback, and the synchronous watcher run (endLookSwap).
//   >33    = rAF gaps over 33 ms in the window (frames the player sees freeze), and the quiet floor
//            (the same count in a window before the switch).
//   phases = watcher run (by id group), GL calls by kind (program compile/link/uniform lookup, texture
//            upload, buffer upload) inside the watchers and inside the frames after the switch, and the
//            number of new programs.
// Timing hooks live only here: the page's layer.ts is rewritten in flight (page.route) to time each watcher.
// Use: node scratch/look/swap_probe.mjs [effect,effect] [--scenes=a,b] [--port=5296] [--out=name]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { ROOT, SCENES, VIEW, launch } from '../perf/lib.mjs';

const args = process.argv.slice(2);
const flag = (k, d) => {
  const a = args.find((x) => x.startsWith(`--${k}=`));
  return a === undefined ? d : a.slice(k.length + 3);
};
const allEffects = fs.readdirSync(`${ROOT}/src/look/effects`).filter((f) => f.endsWith('.ts')).map((f) => f.slice(0, -3));
const effects = (args.find((a) => !a.startsWith('--')) ?? allEffects.join(',')).split(',');
const scenes = flag('scenes', SCENES.join(',')).split(',');
const port = Number(flag('port', 5296));
const out = flag('out', 'swap_probe');
const WINDOW_MS = 3000;

// Runs in the page before its scripts: rAF callback times, long tasks.
const initScript = () => {
  const P = (window.__SWAP_PROBE__ = { cbs: [], longs: [], gl: { prog: 0, tex: 0, buf: 0 }, watchers: [], swaps: [], commits: [] });
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) =>
    raf((now) => {
      const t0 = performance.now();
      try {
        cb(now);
      } finally {
        P.cbs.push([t0, performance.now() - t0]);
      }
    });
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) P.longs.push([e.startTime, e.duration]);
  }).observe({ type: 'longtask', buffered: true });
  // Long animation frames name the script that held the thread (a block's cause).
  P.loafs = [];
  new PerformanceObserver((l) => {
    for (const e of l.getEntries())
      P.loafs.push([e.startTime, e.duration, e.scripts.map((x) => `${x.invoker}|${x.sourceFunctionName}@${x.sourceURL.split('/').pop()}:${x.sourceCharPosition} ${Math.round(x.duration)}ms`)]);
  }).observe({ type: 'long-animation-frame', buffered: true });
};

// Wraps the renderer's GL calls into three buckets (cumulative ms), and times the longest single
// renderer.compile, renderer.render and PMREM bake call.
const wrapGl = () => {
  const P = window.__SWAP_PROBE__;
  P.calls = [];
  const r = window.__RENDERER__;
  const timed = (obj, n, label) => {
    const f = obj[n];
    obj[n] = function (...a) {
      const t0 = performance.now();
      const g0 = P.gl.prog;
      try {
        return f.apply(this, a);
      } finally {
        const d = performance.now() - t0;
        if (d > 15) P.calls.push([t0, d, label, P.gl.prog - g0]);
      }
    };
  };
  // Screen draws (the composer's last pass renders with no target): the longest time between two is
  // how long the picture stands still.
  P.draws = [];
  const render = r.render;
  r.render = function (...a) {
    if (r.getRenderTarget() === null) P.draws.push(performance.now());
    return render.apply(this, a);
  };
  timed(r, 'compile', 'compile');
  timed(r, 'render', 'render');
  timed(window.__THREE__.PMREMGenerator.prototype, 'fromScene', 'pmrem');
  const gl = window.__RENDERER__.getContext();
  const kinds = {
    prog: ['compileShader', 'linkProgram', 'getProgramParameter', 'getShaderParameter', 'getProgramInfoLog', 'getShaderInfoLog', 'getUniformLocation', 'getActiveUniform', 'getActiveAttrib', 'getAttribLocation', 'shaderSource', 'attachShader', 'createProgram', 'createShader', 'deleteProgram', 'deleteShader'],
    tex: ['texImage2D', 'texSubImage2D', 'texImage3D', 'texSubImage3D', 'texStorage2D', 'generateMipmap', 'compressedTexImage2D'],
    buf: ['bufferData', 'bufferSubData'],
  };
  for (const [k, names] of Object.entries(kinds))
    for (const n of names) {
      const f = gl[n].bind(gl);
      gl[n] = (...a) => {
        const t0 = performance.now();
        try {
          return f(...a);
        } finally {
          const d = performance.now() - t0;
          P.gl[k] += d;
          if (d > 10) P.calls.push([t0, d, `gl.${n} [${new Error().stack.split('\n').slice(3, 9).map((l) => l.trim().replace(/^at /, '').replace(/https?:\/\/[^/]+/, '').replace(/\?[^:]*/, '')).join(' < ')}]`, 0]);
        }
      };
    }
};

// The watcher timing hook, put into layer.ts as Vite serves it: the watcher loop before step 12
// (read and apply in one loop) and after (prepare first, then the applies in one task).
const hookLoop = (head, apply, w) => `{ const __P = globalThis.__SWAP_PROBE__; const __s0 = performance.now();
  ${head} { const t0 = performance.now(); const g0 = { ...__P.gl }; ${apply};
    __P.watchers.push({ ids: [...${w}.ids].join(','), ms: performance.now() - t0, prog: __P.gl.prog - g0.prog, tex: __P.gl.tex - g0.tex, buf: __P.gl.buf - g0.buf }); }
  __P.swaps.push([__s0, performance.now() - __s0, changed.length, hit.length]); }`;
const HOOKS = [
  // Step 12b: each apply also records the value now on screen.
  [
    /for \(let i = 0; i < hit\.length; i\+\+\) \{\s*hit\[i\]\.apply\(values\[i\], prepared\[i\]\);\s*hit\[i\]\.value = values\[i\];\s*\}/,
    hookLoop('for (let i = 0; i < hit.length; i++)', 'hit[i].apply(values[i], prepared[i]); hit[i].value = values[i]', 'hit[i]'),
  ],
  ['for (const w of hit) w.apply(track(w));', hookLoop('for (const w of hit)', 'w.apply(track(w))', 'w')],
  ['for (let i = 0; i < hit.length; i++) hit[i].apply(values[i], prepared[i]);', hookLoop('for (let i = 0; i < hit.length; i++)', 'hit[i].apply(values[i], prepared[i])', 'hit[i]')],
];

const group = (ids) => {
  const first = ids.split(',')[0] ?? '';
  if (/^(pbr|texture)\./.test(first)) return 'textures';
  if (/^foliage\./.test(first)) return 'foliage';
  return first.split('.').slice(0, 2).join('.');
};

const { browser } = await launch();
const server = spawn('npx', ['vite', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((ok, fail) => {
  server.stdout.on('data', (d) => d.toString().includes('Local:') && ok());
  server.on('exit', (c) => fail(new Error(`vite exited ${c}`)));
});
const rows = [];
try {
  for (const scene of scenes)
    for (const name of effects) {
      const page = await (await browser.newContext({ viewport: VIEW, deviceScaleFactor: 2 })).newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => m.text().includes('compiled after the swap') && errors.push(m.text()));
      let hooked = false;
      await page.route(/\/src\/look\/layer\.ts(\?.*)?$/, async (route) => {
        const res = await route.fetch();
        const body = await res.text();
        const hook = HOOKS.find(([from]) => (from instanceof RegExp ? from.test(body) : body.includes(from)));
        hooked = !!hook;
        // After step 12 the commit holds the frame from its start: the probe notes when it starts.
        const held = /await commit\(\(\) => \{|await commit\(\{/;
        const out = (hook ? body.replace(...hook) : body).replace(held, (m) => `globalThis.__SWAP_PROBE__.commits.push(performance.now()); ${m}`);
        await route.fulfill({ response: res, body: out });
      });
      await page.addInitScript(initScript);
      await page.goto(`http://localhost:${port}/?probe=1&scene=${scene}${flag('query', '') ? `&${flag('query', '')}` : ''}`, { waitUntil: 'load' });
      await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 180000 });
      if (!hooked) throw new Error('layer.ts hook did not apply: the watcher loop text changed');
      await page.waitForTimeout(4000);
      await page.evaluate(wrapGl);
      for (const dir of ['on', 'off']) {
        const r = await page.evaluate(
          async ({ names, ms }) => {
            const P = window.__SWAP_PROBE__;
            const programs = () => Math.max(0, ...window.__RENDERER__.info.programs.map((p) => p.id)); // new ids, so a replaced program counts
            const { setEffects } = await import('/src/look/layer.ts');
            const window_ = async (fn) => {
              const t0 = performance.now();
              const n0 = { cbs: P.cbs.length, longs: P.longs.length, watchers: P.watchers.length, swaps: P.swaps.length };
              const gl0 = { ...P.gl };
              const p0 = programs();
              const res = await fn();
              const shownAt = performance.now();
              await new Promise((ok) => setTimeout(ok, ms));
              const cbs = P.cbs.slice(Math.max(0, n0.cbs - 1)); // from the last frame before the window
              const gaps = [];
              for (let i = 1; i < cbs.length; i++) gaps.push(cbs[i][0] - cbs[i - 1][0]);
              const t1 = performance.now();
              return {
                res,
                t0,
                shownAt,
                cbs,
                gaps,
                longs: P.longs.filter(([s]) => s >= t0 && s <= t1),
                calls: P.calls.filter(([s]) => s >= t0 && s <= t1),
                loafs: P.loafs.filter(([s, d]) => s >= t0 && s <= t1 && d > 33),
                watchers: P.watchers.slice(n0.watchers),
                swaps: P.swaps.slice(n0.swaps),
                commits: P.commits.filter((t) => t >= t0),
                draws: P.draws.filter((t) => t >= t0 - 100 && t <= shownAt + 300),
                gl: { prog: P.gl.prog - gl0.prog, tex: P.gl.tex - gl0.tex, buf: P.gl.buf - gl0.buf },
                programs: programs() - p0,
              };
            };
            const quiet = await window_(async () => null);
            const sw = await window_(() => setEffects(names));
            return { quiet, sw };
          },
          { names: dir === 'on' ? [name] : [], ms: WINDOW_MS }
        );
        const { quiet, sw } = r;
        const swapMs = Math.max(0, ...sw.swaps.map((s) => s[1]));
        const swapStart = sw.swaps[0]?.[0] ?? Infinity;
        // The frames after the swap is done: before step 12 the first one compiles the new programs.
        const after = sw.cbs.filter(([s]) => s > Math.max(swapStart, sw.shownAt));
        const cbMax = Math.max(0, ...sw.cbs.map((c) => c[1]));
        const longMax = Math.max(0, ...sw.longs.map((l) => l[1]));
        const watcherGl = sw.watchers.reduce((a, w) => ({ prog: a.prog + w.prog, tex: a.tex + w.tex, buf: a.buf + w.buf }), { prog: 0, tex: 0, buf: 0 });
        const groups = {};
        for (const w of sw.watchers) groups[group(w.ids)] = (groups[group(w.ids)] ?? 0) + w.ms;
        const row = {
          scene,
          effect: name,
          dir,
          block: Math.max(swapMs, cbMax, longMax),
          longMax,
          cbMax,
          swapMs,
          maxGap: Math.max(0, ...sw.gaps),
          over33: sw.gaps.filter((g) => g > 33).map((g) => Math.round(g)),
          quietOver33: quiet.gaps.filter((g) => g > 33).length,
          quietMaxGap: Math.max(0, ...quiet.gaps),
          firstFrames: after.slice(0, 4).map((c) => Math.round(c[1])),
          programs: sw.programs,
          glProg: sw.gl.prog,
          glTex: sw.gl.tex,
          glBuf: sw.gl.buf,
          watcherGl,
          watcherCount: sw.watchers.length,
          groups,
          changed: sw.swaps[0]?.[2] ?? 0,
          unwatched: sw.res?.unwatched ?? [],
          near: sw.cbs.filter(([t]) => t > swapStart - 120 && t < swapStart + 400).map(([t, d]) => [Math.round(t - swapStart), Math.round(d)]),
          swapAt: swapStart,
          // From the applies to the promise's end: the old picture is held on screen meanwhile (after step 12).
          heldMs: sw.swaps.length ? sw.shownAt - Math.min(swapStart, ...sw.commits) : 0,
          // The longest time with no new screen frame, from the switch to 300 ms after the new look is on.
          stillMs: Math.max(0, ...sw.draws.slice(1).map((t, i) => t - sw.draws[i])),
          // From the switch to the new look on screen (effect import, prepare work, the held frames).
          shownMs: sw.shownAt - sw.t0,
        };
        row.loafs = sw.loafs.map(([, d, scripts]) => `${Math.round(d)}ms: ${scripts.join('; ')}`);
        rows.push(row);
        for (const l of row.loafs) console.log(`    long frame ${l}`);
        row.calls = sw.calls.map(([, d, label, prog]) => `${label} ${Math.round(d)}ms (GL prog ${Math.round(prog)})`);
        if (row.calls.length) console.log(`    calls over 15 ms: ${row.calls.join(', ')}`);
        const f = (x) => Math.round(x);
        const top = Object.entries(groups).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k} ${f(v)}`).join(', ');
        console.log(
          `${scene.padEnd(8)} ${name.padEnd(14)} ${dir.padEnd(3)} block ${String(f(row.block)).padStart(4)} ms (swap ${f(swapMs)}, frame ${f(cbMax)}, long ${f(longMax)}) ` +
            `>33: [${row.over33.join(' ')}] quiet ${row.quietOver33} | still ${f(row.stillMs)}, held ${f(row.heldMs)}, shown after ${f(row.shownMs)} | programs ${row.programs}, GL prog ${f(row.glProg)} tex ${f(row.glTex)} buf ${f(row.glBuf)} ` +
            `(in watchers ${f(watcherGl.prog)}/${f(watcherGl.tex)}/${f(watcherGl.buf)}) | first frames ${row.firstFrames.join(' ')} | watchers ${row.watcherCount}: ${top}` +
            `${row.unwatched.length ? ` | UNWATCHED ${row.unwatched.join(',')}` : ''}${errors.length ? ` | ERRORS ${errors.join(' | ')}` : ''}`
        );
      }
      const lookT = await page.evaluate(() => window.__LOOK_T__ ?? []);
      if (lookT.length) console.log(`    commit timing: ${JSON.stringify(lookT.map((t) => Object.fromEntries(Object.entries(t).filter(([k]) => k !== 't0').map(([k, v]) => [k, Math.round(v)]))))}`);
      await page.context().close();
    }
} finally {
  await browser.close();
  server.kill();
}
fs.writeFileSync(`${ROOT}/scratch/look/${out}.json`, JSON.stringify(rows, null, 1));
const worst = {};
for (const r of rows) {
  const w = (worst[r.scene] ??= { block: 0, gap: 0, quiet: 0 });
  w.block = Math.max(w.block, r.block);
  w.gap = Math.max(w.gap, r.maxGap);
  w.still = Math.max(w.still ?? 0, r.stillMs);
  w.quiet = Math.max(w.quiet, r.quietMaxGap);
}
console.log('worst per scene (ms): ' + Object.entries(worst).map(([s, v]) => `${s} block ${Math.round(v.block)}, still ${Math.round(v.still)}, frame gap ${Math.round(v.gap)} (quiet ${Math.round(v.quiet)})`).join('; '));
