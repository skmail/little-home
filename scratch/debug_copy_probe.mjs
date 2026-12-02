// Debug copy probe: presses ` in the real app and checks the copied report.
// Use: node scratch/debug_copy_probe.mjs <distDir> [outDir]
// Serves the build on localhost (the clipboard needs a secure origin), then for orbit and
// first-person control: sets a known camera, presses `, reads the clipboard, and asserts
//   - scene and control match the URL,
//   - "camera" equals the camera position,
//   - "looking at" projects onto the screen centre,
//   - the toast is shown, and Cmd+` copies nothing.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const distDir = path.resolve(process.argv[2] || 'dist');
const outDir = process.argv[3] || 'scratch/debug_copy';
fs.mkdirSync(outDir, { recursive: true });
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://x').pathname;
  const file = path.join(distDir, pathname === '/' ? '/index.html' : pathname);
  if (fs.existsSync(file) && fs.statSync(file).isFile()) {
    res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://localhost:${server.address().port}`;

const executablePath = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));
const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'],
});

let failed = 0;
const check = (ok, label, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  ' + detail : ''}`); };
const parse = (text) => Object.fromEntries(text.split('\n').slice(1).map((l) => { const i = l.indexOf(': '); return [l.slice(0, i), l.slice(i + 2)]; }));
const vec = (s) => s.split(',').map(Number);

try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });

  for (const [scene, control] of [['modern', 'orbit'], ['modern', 'first'], ['classic', 'orbit']]) {
    const page = await ctx.newPage();
    page.on('pageerror', (e) => { failed++; console.log('PAGEERROR', e.message); });
    await page.goto(`${origin}/?probe=1&scene=${scene}&control=${control}`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 60000 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.bringToFront();

    // A known view. First person owns its camera, so its pose comes from the controller.
    if (control === 'first') await page.evaluate(() => { window.__FP__.setPose(4.2, 1.2, 3.4, 0.6, -0.15); window.__FP__.update(0); });
    else await page.evaluate(() => window.__SET_CAMERA__(6.5, 3.2, 7.5, -3.4, 2.4, 0.4, 40));

    // Time of the synchronous key handlers: a capture listener runs first, a late bubble listener last.
    await page.evaluate(() => {
      window.__keyT = [];
      // The orbit camera keeps moving (damping, auto-orbit), so the truth is the camera at key time.
      window.addEventListener('keydown', () => {
        window.__CAMERA__.updateMatrixWorld();
        window.__keyCam = window.__CAMERA__.clone();
        window.__keyT.push(performance.now());
      }, true);
      window.addEventListener('keydown', () => window.__keyT.push(performance.now()));
    });
    await page.evaluate(() => navigator.clipboard.writeText('EMPTY'));

    // Cmd+` belongs to the system: nothing is copied.
    await page.keyboard.press('Meta+Backquote');
    await page.waitForTimeout(150);
    check((await page.evaluate(() => navigator.clipboard.readText())) === 'EMPTY', `${scene}/${control} Cmd+\` copies nothing`);

    await page.evaluate(() => { window.__keyT.length = 0; });
    await page.keyboard.press('Backquote');
    await page.waitForFunction(() => document.querySelector('.debug-toast.is-shown') !== null, { timeout: 3000 }).catch(() => {});
    const toast = await page.evaluate(() => document.querySelector('.debug-toast.is-shown')?.textContent ?? '');
    check(toast === 'Debug info copied', `${scene}/${control} toast`, `"${toast}"`);
    await page.waitForTimeout(250); // toast transition done before the shot
    await page.screenshot({ path: path.join(outDir, `${scene}_${control}.png`), type: 'png' });

    const text = await page.evaluate(() => navigator.clipboard.readText());
    console.log(text.split('\n').map((l) => '    | ' + l).join('\n'));
    const info = parse(text);
    check(info.scene === scene, `${scene}/${control} scene`, info.scene);
    check(info.control === control, `${scene}/${control} control`, info.control);

    const truth = await page.evaluate((look) => {
      const cam = window.__keyCam;
      const p = cam.position.clone();
      const ndc = p.clone().set(look[0], look[1], look[2]).project(cam);
      return { pos: [p.x, p.y, p.z], ndc: [ndc.x, ndc.y, ndc.z], handlerMs: window.__keyT[1] - window.__keyT[0] };
    }, vec(info['looking at']));
    const posErr = Math.max(...vec(info.camera).map((v, i) => Math.abs(v - truth.pos[i])));
    check(posErr < 0.002, `${scene}/${control} camera position`, `error ${posErr.toFixed(4)}`);
    const ndcErr = Math.hypot(truth.ndc[0], truth.ndc[1]);
    check(ndcErr < 0.002 && truth.ndc[2] < 1, `${scene}/${control} look-at is at the screen centre`, `ndc offset ${ndcErr.toFixed(5)}`);
    check(info.view === '1280x800 @2x', `${scene}/${control} view`, info.view);
    console.log(`    key handler time: ${truth.handlerMs.toFixed(1)} ms`);

    // The toast goes away by itself.
    await page.waitForFunction(() => document.querySelector('.debug-toast.is-shown') === null, { timeout: 4000 }).catch(() => {});
    check(await page.evaluate(() => document.querySelector('.debug-toast.is-shown') === null), `${scene}/${control} toast hides`);
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `${failed} FAILED` : 'ALL PASS');
process.exit(failed ? 1 : 0);
