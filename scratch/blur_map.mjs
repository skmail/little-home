// Where does the lens blur land? Drives the live app with real input (preset keys, wheel, drag),
// then shoots each view twice: lens on, lens off (window.__LENS__.uDofStrength = 0).
//
//   node scratch/blur_map.mjs <distDir> <outDir> [view,view,...]
//
// Per view it prints the loss of fine detail (gradient energy, lens on against lens off) on a
// 16 x 9 grid of tiles, and saves <outDir>/<view>.jpg: lens on | lens off.
//   mid    loss in the 4 centre tiles (what the user looks at: OrbitControls keeps its target there)
//   zone   loss in the middle 6 x 3 tiles (the subject zone of the lens)
//   mean   mean loss over all tiles that have detail
//   soft   share of those tiles that lose more than half of their detail
//   low    loss in the bottom 2 rows of tiles (where the foreground is)
// The last lines check the lens in time: stability at rest, the ease of a focus pull, and the
// ease-off of the blur during an orbit drag.
// The `floor` line is the same measurement on two lens-off shots: the noise of the instrument
// (water, wind and animals move between two shots).
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const [distArg, outArg, only] = process.argv.slice(2);
if (!distArg || !outArg) { console.error('usage: node scratch/blur_map.mjs <distDir> <outDir> [views]'); process.exit(2); }
const distDir = path.resolve(distArg), outDir = path.resolve(outArg);
fs.mkdirSync(outDir, { recursive: true });
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.wasm': 'application/wasm', '.json': 'application/json' };
const executablePath = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(p => fs.existsSync(p));

const W = 1280, H = 720, CX = W / 2, CY = H / 2;
const zoomIn = async (page, ticks = 16) => { for (let i = 0; i < ticks; i++) { await page.mouse.wheel(0, -170); await page.waitForTimeout(50); } };
const drag = async (page, dx, dy, button = 'left') => {
  await page.mouse.move(CX, CY);
  await page.mouse.down({ button });
  await page.mouse.move(CX + dx, CY + dy, { steps: 16 });
  await page.mouse.up({ button });
};
const preset = (n) => async (page) => { await page.keyboard.press(String(n)); await page.waitForTimeout(2200); };
// Each view starts from a preset, so the views do not depend on their order.
const VIEWS = {
  hero: [preset(1)],
  village: [preset(2)],
  plate: [preset(3)],
  castle: [preset(4)],
  bridge: [preset(5)],
  hero_close: [preset(1), zoomIn],
  village_close: [preset(2), zoomIn],
  castle_close: [preset(4), zoomIn],
  bridge_close: [preset(5), zoomIn],
  orbit_close: [preset(1), p => drag(p, -230, -40), zoomIn],
  pan_close: [preset(1), p => drag(p, 220, 60, 'right'), zoomIn],
  low_close: [preset(2), p => drag(p, 60, -260), zoomIn],
  half_close: [preset(1), p => zoomIn(p, 5)],
};

const TX = 16, TY = 9;
/** Gradient energy per tile of a grey image of W x H. */
async function energy(png) {
  const g = await sharp(png).resize(W, H).greyscale().raw().toBuffer();
  const e = new Float64Array(TX * TY), tw = W / TX, th = H / TY;
  for (let y = 0; y < H - 1; y++) for (let x = 0; x < W - 1; x++) {
    const i = y * W + x;
    e[Math.floor(y / th) * TX + Math.floor(x / tw)] += Math.abs(g[i] - g[i + 1]) + Math.abs(g[i] - g[i + W]);
  }
  return e;
}
/** Loss of detail of `a` against `b`, per tile; null where `b` has no detail to lose. */
function loss(a, b) {
  const floor = 2.0 * (W / TX) * (H / TY); // mean gradient of 2 grey levels: a flat tile
  return Array.from(b, (v, i) => (v < floor ? null : Math.max(0, 1 - a[i] / v)));
}
function summary(l) {
  const mid = [TX * 4 + 7, TX * 4 + 8, TX * 3 + 7, TX * 3 + 8].map(i => l[i]).filter(v => v !== null);
  const all = l.filter(v => v !== null);
  const mean = a => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
  const zone = l.filter((v, i) => v !== null && i % TX >= 5 && i % TX <= 10 && Math.floor(i / TX) >= 3 && Math.floor(i / TX) <= 5);
  const low = l.filter((v, i) => v !== null && Math.floor(i / TX) >= TY - 2);
  return { mid: mean(mid), zone: mean(zone), mean: mean(all), soft: all.filter(v => v > 0.5).length / Math.max(1, all.length), low: mean(low) };
}
const pct = v => `${Math.round(v * 100)}`.padStart(4);

const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'] });
const errors = [];
try {
  const page = await (await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2 })).newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.route('http://scene.local/**', async (route) => {
    const pathname = decodeURIComponent(new URL(route.request().url()).pathname);
    const file = path.join(distDir, pathname === '/' ? '/index.html' : pathname);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
    else await route.fulfill({ status: 404, body: 'Not found' });
  });
  await page.goto('http://scene.local/?probe', { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 60000 });
  await page.waitForTimeout(1500);
  const lens = v => page.evaluate((s) => { window.__LENS__.uDofStrength.value = s; }, v);
  const shot = async () => { await page.waitForTimeout(250); return page.screenshot({ type: 'png' }); };

  console.log('view            mid zone mean soft  low   camera  sharp band   (percent of detail lost; floor = two lens-off shots)');
  for (const name of only ? only.split(',') : Object.keys(VIEWS)) {
    for (const step of VIEWS[name]) await step(page);
    await page.waitForTimeout(2600); // dolly easing and the focus spring come to rest
    const strength = await page.evaluate(() => window.__LENS__.uDofStrength.value);
    const on = await shot();
    await lens(0);
    const off = await shot(), off2 = await shot();
    await lens(strength);
    const eOff = await energy(off);
    const s = summary(loss(await energy(on), eOff)), f = summary(loss(await energy(off2), eOff));
    const dist = await page.evaluate(() => window.__CAMERA__.position.length());
    const band = await page.evaluate(() => window.__LENS_BAND__?.() ?? null);
    console.log(`${name.padEnd(14)} ${pct(s.mid)} ${pct(s.zone)} ${pct(s.mean)} ${pct(s.soft)} ${pct(s.low)}   ${dist.toFixed(1).padStart(5)}  ${band ? `${band[0].toFixed(1)}-${band[1].toFixed(1)}`.padStart(9) : '        -'}   floor ${pct(f.mid)} ${pct(f.zone)} ${pct(f.mean)} ${pct(f.soft)} ${pct(f.low)}`);
    const half = img => sharp(img).resize(W, H).toBuffer();
    await sharp({ create: { width: W * 2 + 8, height: H, channels: 3, background: '#fff' } })
      .composite([{ input: await half(on), left: 0, top: 0 }, { input: await half(off), left: W + 8, top: 0 }])
      .jpeg({ quality: 88 }).toFile(path.join(outDir, `${name}.jpg`));
  }
  if (!only) {
    const band = () => page.evaluate(() => window.__LENS_BAND__?.() ?? null);
    const focal = b => 2 * b[0] * b[1] / (b[0] + b[1]);
    if (await band()) {
      // Rest check: the band must not move while the camera rests. orbit_close has a bush at the
      // lens and the water wheel in the zone; half_close is a calm view.
      for (const view of ['orbit_close', 'half_close']) {
        for (const step of VIEWS[view]) await step(page);
        await page.waitForTimeout(3500);
        const still = [];
        for (let i = 0; i < 50; i++) { still.push(await band()); await page.waitForTimeout(100); }
        const span = k => ((Math.max(...still.map(b => b[k])) / Math.min(...still.map(b => b[k])) - 1) * 100).toFixed(1);
        console.log(`rest ${view}: over 5 s the band edges move by ${span(0)} % (near) and ${span(1)} % (far)`);
        if (process.env.SERIES) console.log(`      each 0.2 s: ${still.filter((_, i) => i % 2 === 0).map(b => `${b[0].toFixed(2)}-${b[1].toFixed(1)}`).join(' ')}`);
      }
      // Pull check: fly from the overview to the bridge preset and read the focal distance each 100 ms.
      await preset(1)(page);
      await page.waitForTimeout(1500);
      await page.keyboard.press('5');
      const pull = [];
      for (let i = 0; i < 40; i++) { pull.push(focal(await band())); await page.waitForTimeout(100); }
      const end = pull.at(-1), start = pull[0];
      const turns = pull.slice(2).filter((v, i) => Math.sign(v - pull[i + 1]) * Math.sign(pull[i + 1] - pull[i]) < 0 && Math.abs(v - pull[i + 1]) > 0.02).length;
      const settled = pull.findIndex(v => Math.abs(v - end) < 0.05 * Math.abs(start - end));
      console.log(`pull: focal distance ${start.toFixed(1)} -> ${end.toFixed(1)}; within 5 % of the end after ${(settled / 10).toFixed(1)} s; ${turns} changes of direction; overshoot ${Math.max(0, (start > end ? end - Math.min(...pull) : Math.max(...pull) - end)).toFixed(2)}`);
      console.log(`      each 0.3 s: ${pull.filter((_, i) => i % 3 === 0).map(v => v.toFixed(1)).join(' ')}`);
    }

    if (await band()) {
      // Subject shift check: a copy of a scene mesh comes right in front of the lens and fills
      // the middle. It must not pull the focus when it leaves again after 0.3 s, and it must
      // become the subject when it stays.
      for (const step of VIEWS.half_close) await step(page);
      await page.waitForTimeout(3500);
      const intruder = (show) => page.evaluate((show) => {
        const scene = window.__SCENE__, cam = window.__CAMERA__;
        let block = scene.getObjectByName('__probe_block__');
        if (!block) {
          let src = null;
          scene.traverse((o) => { if (!src && o.isMesh && !o.isInstancedMesh && !o.isSkinnedMesh && o.geometry?.attributes?.position?.count > 200) src = o; });
          src.geometry.computeBoundingSphere();
          const { center, radius } = src.geometry.boundingSphere;
          block = src.clone();
          block.name = '__probe_block__';
          block.frustumCulled = false;
          const k = 1.2 / radius;
          const fwd = cam.getWorldDirection(center.clone().set(0, 0, 0));
          block.scale.setScalar(k);
          block.quaternion.identity();
          block.position.copy(cam.position).addScaledVector(fwd, 2.2).addScaledVector(center, -k);
          scene.add(block);
        }
        block.visible = show;
      }, show);
      const before = await band();
      await intruder(true);
      await page.waitForTimeout(300);
      const during = await band();
      await intruder(false);
      await page.waitForTimeout(1500);
      const after = await band();
      await intruder(true);
      const taken = [];
      for (let i = 0; i < 25; i++) { taken.push(focal(await band())); await page.waitForTimeout(100); }
      await intruder(false);
      const f0 = focal(before);
      const firstMove = taken.findIndex(v => Math.abs(v - f0) > 0.05 * f0);
      console.log(`shift: focal ${f0.toFixed(1)}; a block in front for 0.3 s -> ${focal(during).toFixed(1)} during, ${focal(after).toFixed(1)} after; a block that stays -> focus starts to move after ${firstMove < 0 ? 'never' : (firstMove / 10).toFixed(1) + ' s'}, ends at ${taken.at(-1).toFixed(1)}`);
      await page.waitForTimeout(1500);
    }

    // Motion check: the same frame with the lens on and off, at rest and in the middle of an
    // orbit drag. The frame loop is stopped mid-drag, so both shots have one camera.
    for (const step of VIEWS.half_close) await step(page);
    await page.waitForTimeout(2600);
    const motion = () => page.evaluate(() => window.__LENS__.uCamMotion?.value ?? null);
    const pair = async () => {
      const on = await page.screenshot({ type: 'png' });
      await page.evaluate(() => { window.__LENS__.uDofStrength.value = 0; window.__RENDER_FRAME__(); });
      const off = await page.screenshot({ type: 'png' });
      await page.evaluate(() => { window.__LENS__.uDofStrength.value = 1; });
      return summary(loss(await energy(on), await energy(off)));
    };
    const atRest = await pair();
    await page.mouse.move(CX, CY);
    await page.mouse.down();
    for (let i = 1; i <= 30; i++) { await page.mouse.move(CX + i * 5, CY); await page.waitForTimeout(16); }
    await page.evaluate(() => { window.requestAnimationFrame = () => 0; });
    await page.waitForTimeout(100);
    const mDrag = await motion();
    const drag = await pair();
    await page.mouse.up();
    console.log(`motion: lens motion state ${mDrag === null ? 'not exposed' : mDrag.toFixed(2)} mid-drag; mean loss ${pct(atRest.mean).trim()} % at rest, ${pct(drag.mean).trim()} % mid-drag (one camera per pair)`);
  }
} finally {
  await browser.close();
}
if (errors.length) { console.error(`page errors: ${errors[0]}`); process.exit(1); }
