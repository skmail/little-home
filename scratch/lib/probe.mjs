// Shared headless probe kit for little-home. Written so a probe states what it measures, not how
// to start Chrome. Every rule here was paid for in scratch/sheep/gait.mjs.
// Use: const p = await launch({ dist, query: '?probe' }); try { ... } finally { await p.close(); }
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const MIME = {
  '.html': 'text/html', '.js': 'application/javascript', '.mjs': 'application/javascript', '.css': 'text/css',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.json': 'application/json',
  '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.ktx2': 'image/ktx2',
};

const CHROME_PATHS = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

/**
 * Start Chrome (metal GPU through ANGLE, the real GPU, not SwiftShader), open the scene and wait
 * until it is ready. Returns the probe handle. Always call `close()` in a finally block.
 *
 * Why `?probe` and a fake clock: `?capture` FREEZES the world (buildScene skips animation), so a
 * probe that must see motion runs the live loop under `page.clock` and steps it by hand. Pass
 * `clock: false` for a probe that only needs a still frame (then use `?capture`).
 *
 * @param {object} o
 * @param {string} [o.dist] built dist dir, served at http://scene.local/ (no dev server needed)
 * @param {string} [o.devUrl] a running dev server origin instead of `dist`, e.g. http://localhost:5173/
 * @param {string} [o.query] query string, default '?probe'
 * @param {{width:number,height:number}} [o.viewport] default 1000x700
 * @param {boolean} [o.clock] install and pause the fake clock after ready, default true
 * @param {number} [o.readyTimeout] ms to wait for window.__SCENE_READY__, default 90000
 */
export async function launch({ dist, devUrl, query = '?probe', viewport = { width: 1000, height: 700 }, clock = true, readyTimeout = 90000 } = {}) {
  if (!dist === !devUrl) throw new Error('launch: give exactly one of dist or devUrl');
  const executablePath = CHROME_PATHS.find((p) => fs.existsSync(p));
  if (!executablePath) throw new Error('launch: no Chrome found in ' + CHROME_PATHS.join(', '));
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'],
  });
  const state = { errors: [], navigations: 0, counting: false };
  const closeBrowser = async () => {
    try { await browser.close(); } catch { /* already gone */ }
    try { browser.process?.()?.kill('SIGKILL'); } catch { /* already gone */ }
  };
  try {
    const page = await (await browser.newContext({ viewport, deviceScaleFactor: 1 })).newPage();
    page.on('pageerror', (e) => state.errors.push({ kind: 'pageerror', text: e.message }));
    page.on('console', (m) => { if (m.type() === 'error') state.errors.push({ kind: 'console', text: m.text() }); });
    // A reload during a probe resets the world under it: count top-frame navigations after load.
    page.on('framenavigated', (f) => { if (state.counting && f === page.mainFrame()) state.navigations++; });

    let base;
    if (dist) {
      const root = path.resolve(dist);
      await page.route('http://scene.local/**', async (route) => {
        const pathname = decodeURIComponent(new URL(route.request().url()).pathname);
        const filePath = path.join(root, pathname === '/' ? '/index.html' : pathname);
        if (filePath.startsWith(root) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
          await route.fulfill({ status: 200, contentType: MIME[path.extname(filePath)] || 'application/octet-stream', body: fs.readFileSync(filePath) });
        } else await route.fulfill({ status: 404, body: 'Not found' });
      });
      base = 'http://scene.local/';
    } else base = devUrl;

    if (clock) await page.clock.install(); // before goto, or the page's timers are already real
    await page.goto(base + query, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: readyTimeout });
    if (clock) await page.clock.pauseAt(Date.now() + 3_600_000);
    state.counting = true;

    const probe = {
      page, browser,
      /** Page errors and console errors seen so far: [{kind, text}]. */
      get errors() { return state.errors; },
      /** Main-frame navigations since the scene was ready. A probe must end with 0. */
      get navigations() { return state.navigations; },

      /**
       * Advance the game n frames at `fps`, one clock tick per frame (a single big runFor would
       * drop frames and change what the game sees).
       */
      async step(n = 1, fps = 30) {
        for (let k = 0; k < n; k++) await page.clock.runFor(Math.round(1000 / fps));
      },

      /**
       * Set the camera directly and render one frame. Not __SET_CAMERA__: that goes through the
       * orbit controls, which clamp close distances. `dof: false` zeroes depth-of-field so a close
       * subject stays sharp.
       */
      async setCamera(eye, target, fov = 24, { dof = false } = {}) {
        await page.evaluate(({ eye, target, fov, dof }) => {
          if (!dof && window.__LENS__) window.__LENS__.uDofStrength.value = 0;
          const cam = window.__CAMERA__;
          cam.position.set(eye[0], eye[1], eye[2]);
          cam.fov = fov;
          cam.updateProjectionMatrix();
          cam.lookAt(target[0], target[1], target[2]);
          cam.updateMatrixWorld(true);
          window.__RENDER_FRAME__();
        }, { eye, target, fov, dof });
      },

      /**
       * Hide every InstancedMesh (plants, grass) that is not inside one of the named subtrees, so
       * a close shot of the named thing is not buried in foliage.
       */
      async hideExcept(names) {
        await page.evaluate((names) => {
          const keep = names.map((n) => window.__SCENE__.getObjectByName(n)).filter(Boolean);
          window.__SCENE__.traverse((o) => {
            if (!o.isInstancedMesh) return;
            let inside = false;
            for (let p = o; p && !inside; p = p.parent) inside = keep.includes(p);
            if (!inside) o.visible = false;
          });
        }, names);
      },

      /**
       * World matrices (column-major `e`, 16 numbers) of each instance of the named InstancedMesh,
       * plus named geometry attributes as `attrs[name] = [x,y,z,w...]`. The matrix is
       * premultiplied by matrixWorld because instance matrices are local to the (scaled) parent.
       */
      async instances(name, attrNames = []) {
        return page.evaluate(({ name, attrNames }) => {
          const inst = window.__SCENE__.getObjectByName(name);
          if (!inst || !inst.isInstancedMesh) throw new Error('instances: no InstancedMesh named ' + name);
          const attrs = attrNames.map((n) => inst.geometry.getAttribute(n));
          const m = new window.__THREE__.Matrix4();
          inst.updateWorldMatrix(true, false);
          const out = [];
          for (let i = 0; i < inst.count; i++) {
            inst.getMatrixAt(i, m);
            m.premultiply(inst.matrixWorld);
            const a = {};
            attrNames.forEach((n, k) => {
              const at = attrs[k];
              if (!at) return;
              const v = [at.getX(i)];
              if (at.itemSize > 1) v.push(at.getY(i));
              if (at.itemSize > 2) v.push(at.getZ(i));
              if (at.itemSize > 3) v.push(at.getW(i));
              a[n] = v;
            });
            out.push({ e: Array.from(m.elements), attrs: a });
          }
          return out;
        }, { name, attrNames });
      },

      /** World point to screen pixels `{x, y, visible}` (visible = in front of the camera and inside the viewport). */
      async project(p) {
        return page.evaluate((p) => {
          const v = new window.__THREE__.Vector3(p[0], p[1], p[2]);
          window.__CAMERA__.updateMatrixWorld(true);
          v.project(window.__CAMERA__);
          const x = (v.x * 0.5 + 0.5) * window.innerWidth, y = (-v.y * 0.5 + 0.5) * window.innerHeight;
          return { x, y, visible: v.z > -1 && v.z < 1 && x >= 0 && x <= window.innerWidth && y >= 0 && y <= window.innerHeight };
        }, p);
      },

      /** Click where a world point projects. Throws when the point is off screen (a miss is a probe bug, not a result). */
      async clickAt(p, opts) {
        const s = await probe.project(p);
        if (!s.visible) throw new Error(`clickAt: point ${p} projects off screen (${s.x.toFixed(0)}, ${s.y.toFixed(0)})`);
        await page.mouse.click(s.x, s.y, opts);
        return s;
      },

      /** Screenshot to `file` (type from extension), optionally clipped to {x,y,width,height}. */
      async shot(file, clip) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const type = /\.jpe?g$/i.test(file) ? 'jpeg' : 'png';
        await page.screenshot({ path: file, type, clip });
        return file;
      },

      /** Throw when the run saw a page error or a navigation after load. Call last, before close(). */
      assertClean() {
        const pe = state.errors.filter((e) => e.kind === 'pageerror');
        if (pe.length) throw new Error('page errors: ' + pe.map((e) => e.text).join(' | '));
        if (state.navigations) throw new Error(`${state.navigations} navigation(s) after load: the page reloaded mid-probe`);
      },

      /** Close the browser and make sure the process is gone. Safe to call twice. */
      close: closeBrowser,
    };
    return probe;
  } catch (e) {
    await closeBrowser(); // a failed launch must not leak Chrome
    throw e;
  }
}

/**
 * Contact sheet JPEG of a frame sequence, each tile labelled with its frame number. Takes every
 * `every`-th file, up to cols*rows tiles. `grid` draws hairline verticals every N tile px (0 = off):
 * a planted feature that drifts crosses them, which reads slip by eye.
 * @param {string[]} files image files, one per frame in order
 * @param {object} o
 * @param {string} o.out output .jpg path
 */
export async function strip(files, { out, cols = 4, rows = 3, every = 3, width = 400, height = 280, grid = 40 } = {}) {
  if (!out) throw new Error('strip: out is required');
  const picked = files.filter((_, i) => i % every === 0).slice(0, cols * rows);
  const tiles = await Promise.all(picked.map(async (f, i) => {
    const lines = grid ? Array.from({ length: Math.floor(width / grid) - 1 }, (_, k) => `<line x1="${(k + 1) * grid}" y1="0" x2="${(k + 1) * grid}" y2="${height}"/>`).join('') : '';
    const svg = `<svg width="${width}" height="${height}"><g stroke="rgba(255,0,0,0.35)" stroke-width="1">${lines}</g><text x="8" y="22" fill="#fff" font-size="18" font-family="Helvetica">${i * every}</text></svg>`;
    return sharp(f).resize(width, height).composite([{ input: Buffer.from(svg) }]).toBuffer();
  }));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await sharp({ create: { width: width * cols, height: height * rows, channels: 3, background: '#000' } })
    .composite(tiles.map((b, i) => ({ input: b, left: (i % cols) * width, top: Math.floor(i / cols) * height })))
    .jpeg({ quality: 88 }).toFile(out);
  return out;
}
