// Full-reload state probe (src/dev/reloadState.ts), real app on a running Vite dev server.
// For each case it sets a play state by input (orbit drag and wheel, or a walk; night; music
// muted, 3D audio on; an effect from the picker), lets the train run on, then touches a file with no
// hot path so Vite does a real full reload, and asserts:
//   saved:   the state written on vite:beforeFullReload matches the state read just before it
//   restore: camera (position, view, fov), orbit target and auto-orbit, walker pose, night, train
//            arc position and speed, sound, scene and effect come back within tolerance
//   frame:   the first frames after __SCENE_READY__ already draw from the saved camera
//   errors:  no console errors, no page errors
// Exits non-zero on any FAIL. Shots go to scratch/dev/shots/<case>-{before,after}.png.
// Use: node scratch/dev/reload_state.mjs <devServerUrl> <worktreeRoot>   (the server must serve that tree)
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const base = process.argv[2] ?? 'http://localhost:5187';
const root = path.resolve(process.argv[3] ?? '.');
const touchFile = path.join(root, 'src/frameYield.ts');
const shotDir = path.join(root, 'scratch/dev/shots');
fs.mkdirSync(shotDir, { recursive: true });

const exe = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist', '--no-sandbox'] });

const results = [];
const check = (name, ok, detail) => {
  results.push(ok);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}  ${JSON.stringify(detail)}`);
};
const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
// Angle between two unit quaternions, degrees.
const quatDeg = (a, b) => {
  const d = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return (2 * Math.acos(Math.min(1, d)) * 180) / Math.PI;
};

// Live state, read the same way before and after the reload.
const readState = (page) =>
  page.evaluate(() => {
    const cam = window.__CAMERA__;
    const train = window.__SCENE__.getObjectByName('steamTrain');
    const btns = [...document.querySelectorAll('.scene-bar .scene-icon-btn')];
    const grade = window.__COMPOSER__.passes.find((p) => p.uniforms?.uNight);
    const effect = document.querySelector('select[aria-label="Effect"]');
    const fp = window.__FP__?.getState();
    return {
      t: performance.now(),
      camPos: cam.position.toArray(),
      camQuat: cam.quaternion.toArray(),
      fov: cam.fov,
      walker: fp ? { x: fp.x, y: fp.y, z: fp.z, yaw: fp.yaw, pitch: fp.pitch } : null,
      night: grade.uniforms.uNight.value,
      nightBtn: btns[2].getAttribute('aria-pressed'),
      audioBtn: btns[0].getAttribute('aria-pressed'),
      musicBtn: btns[1].getAttribute('aria-pressed'),
      train: train ? { sNose: train.userData.drive.sNose, speed: train.userData.drive.speed, ...train.userData.reload.read() } : null,
      search: location.search,
      effect: effect?.value ?? null,
    };
  });

const cases = [
  { name: 'train-orbit', query: 'scene=train', effect: 'granite' },
  { name: 'train-walk', query: 'scene=train&control=first', effect: 'goldenEvening' },
  { name: 'classic-orbit', query: 'scene=classic', effect: 'amberink' },
];

for (const c of cases) {
  console.log(`\n== ${c.name}`);
  const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.addInitScript(() => {
    // What sessionStorage held as this document started (the saved state), and the camera after each
    // of the first frames once the scene is ready.
    window.__SAVED_AT_START__ = sessionStorage.getItem('little-home:reload-state');
    window.__READY_FRAMES__ = [];
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) =>
      raf((t) => {
        const ready = window.__SCENE_READY__ === true;
        cb(t);
        if (ready && window.__CAMERA__ && window.__READY_FRAMES__.length < 4) {
          window.__READY_FRAMES__.push({ pos: window.__CAMERA__.position.toArray(), quat: window.__CAMERA__.quaternion.toArray() });
        }
      });
  });
  await page.goto(`${base}/?probe=1&${c.query}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, null, { timeout: 240000 });
  await page.waitForTimeout(1500);
  const fresh = await readState(page);

  // ---- a non-default state, by input ----
  // Effect from the picker (a live swap that rewrites the URL).
  await page.selectOption('select[aria-label="Effect"]', c.effect);
  await page.waitForFunction((e) => location.search.includes(`effect=${e}`), c.effect, { timeout: 60000 });
  // 3D audio on, music on then muted by the user.
  await page.keyboard.press('m');
  await page.keyboard.press('n');
  await page.waitForTimeout(600);
  await page.keyboard.press('n');
  // Night.
  await page.keyboard.press('t');
  if (c.query.includes('control=first')) {
    const p = await page.evaluate(() => window.__FP__.getState());
    // Turned and pitched, then a real walk forward on the keys.
    await page.evaluate(({ x, y, z }) => window.__FP__.setPose(x, y, z, 2.2, -0.18), p);
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(900);
    await page.keyboard.up('KeyW');
  } else {
    // Drag to orbit (stops the auto orbit), then a wheel dolly.
    await page.mouse.move(480, 300);
    await page.mouse.down();
    await page.mouse.move(380, 260, { steps: 12 });
    await page.mouse.up();
    await page.mouse.wheel(0, -240);
  }
  // Night eases in 2.2 s, damping and dolly settle; the train runs on along the line.
  await page.waitForTimeout(4000);
  const before = await readState(page);
  await page.screenshot({ path: path.join(shotDir, `${c.name}-before.png`) });
  check(`${c.name} state set`, before.night > 0.99 && before.search.includes(c.effect) && dist3(before.camPos, fresh.camPos) > 0.2 && (!before.train || dist3([before.train.sNose, 0, 0], [fresh.train.sNose, 0, 0]) > 2), {
    camMoved: +dist3(before.camPos, fresh.camPos).toFixed(3), night: before.night, train: before.train && +(before.train.sNose - fresh.train.sNose).toFixed(2), audio: before.audioBtn, music: before.musicBtn,
  });

  // ---- a real full reload ----
  const nav = page.waitForEvent('framenavigated', { timeout: 30000 });
  const now = new Date();
  fs.utimesSync(touchFile, now, now);
  await nav;
  await page.waitForFunction(() => window.__SCENE_READY__ === true && window.__READY_FRAMES__.length >= 3, null, { timeout: 240000 });
  const saved = JSON.parse(await page.evaluate(() => window.__SAVED_AT_START__) ?? 'null');
  const after = await readState(page);
  const frames = await page.evaluate(() => window.__READY_FRAMES__);
  const leftover = await page.evaluate(() => sessionStorage.getItem('little-home:reload-state'));
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(shotDir, `${c.name}-after.png`) });

  check(`${c.name} saved`, !!saved && saved.search === before.search && Date.now() - saved.savedAt < 60000 && leftover === null, { saved: !!saved, leftover: leftover !== null });
  if (!saved) {
    await page.close();
    continue;
  }
  // Saved vs the state read just before the touch (the train ran on in between).
  check(`${c.name} saved camera`, dist3(saved.camera.position, before.camPos) < 1e-3 && quatDeg(saved.camera.quaternion, before.camQuat) < 0.05 && Math.abs(saved.camera.fov - before.fov) < 1e-6, {
    dPos: dist3(saved.camera.position, before.camPos), dDeg: quatDeg(saved.camera.quaternion, before.camQuat),
  });

  // Restored vs saved.
  const dPos = dist3(after.camPos, saved.camera.position);
  const dDeg = quatDeg(after.camQuat, saved.camera.quaternion);
  check(`${c.name} camera restored`, dPos < 0.01 && dDeg < 0.25 && Math.abs(after.fov - saved.camera.fov) < 1e-6, { dPos: +dPos.toFixed(5), dDeg: +dDeg.toFixed(4), fov: after.fov });
  const fd = frames.map((f) => ({ dPos: +dist3(f.pos, saved.camera.position).toFixed(5), dDeg: +quatDeg(f.quat, saved.camera.quaternion).toFixed(4) }));
  check(`${c.name} first frames at saved camera`, fd.length >= 3 && fd.every((f) => f.dPos < 0.01 && f.dDeg < 0.25), fd);
  if (saved.orbit) {
    // The view axis from the restored camera passes through the saved target (the controls look at it).
    const fwd = await page.evaluate(() => window.__CAMERA__.getWorldDirection(new window.__THREE__.Vector3()).toArray());
    const toT = saved.orbit.target.map((v, i) => v - after.camPos[i]);
    const len = Math.hypot(...toT);
    const offAxisDeg = (Math.acos(Math.min(1, toT.reduce((s, v, i) => s + v * fwd[i], 0) / len)) * 180) / Math.PI;
    check(`${c.name} orbit target and auto orbit`, offAxisDeg < 0.25 && saved.orbit.autoOrbit === false, { offAxisDeg: +offAxisDeg.toFixed(4), autoOrbit: saved.orbit.autoOrbit });
  }
  if (before.walker) {
    const w = after.walker;
    const s = saved.walker;
    check(`${c.name} walker restored`, Math.hypot(w.x - s.x, w.z - s.z) < 0.01 && Math.abs(w.y - s.y) < 0.05 && Math.abs(w.yaw - s.yaw) < 1e-3 && Math.abs(w.pitch - s.pitch) < 1e-3 && Math.hypot(s.x - fresh.walker.x, s.z - fresh.walker.z) > 0.3, { saved: s, after: w });
  }
  check(`${c.name} night restored`, after.night > 0.99 && after.nightBtn === 'true' && saved.night.toNight === true, { night: after.night, btn: after.nightBtn });
  if (before.train) {
    // Restored arc position: the run since the reload is at most a few frames at its speed.
    const ranSince = after.train.dist - saved.train.dist;
    const sNoseRun = after.train.sNose - before.train.sNose;
    const distRun = after.train.dist - before.train.dist;
    check(`${c.name} train restored`, ranSince >= 0 && ranSince < 0.5 && Math.abs(after.train.speed - saved.train.speed) < 0.05 && Math.abs(sNoseRun - distRun) < 1e-3, {
      savedDist: +saved.train.dist.toFixed(3), afterDist: +after.train.dist.toFixed(3), ranSince: +ranSince.toFixed(3), speed: [saved.train.speed, after.train.speed], sNoseVsDist: +(sNoseRun - distRun).toFixed(5),
    });
  }
  check(`${c.name} scene and effect`, after.search === before.search && after.effect === c.effect, { search: after.search, effect: after.effect });

  // Sound: the user's music mute survives a first input; 3D audio is on now, or at the first input
  // where the browser blocks a page from starting sound by itself.
  const audioAtOnce = after.audioBtn;
  await page.mouse.click(5, 595);
  await page.waitForTimeout(1500);
  const sound = await page.evaluate(() => [...document.querySelectorAll('.scene-bar .scene-icon-btn')].slice(0, 2).map((b) => b.getAttribute('aria-pressed')));
  check(`${c.name} sound restored`, saved.sound.audio === 'on' && saved.sound.music === 'muted' && sound[0] === 'true' && sound[1] === 'false', { saved: saved.sound, audioAtOnce, afterInput: sound });

  check(`${c.name} no console errors`, errors.length === 0, errors.slice(0, 5));
  await page.close();
}

// ---- stale state is not restored: another scene's, or older than 30 s ----
{
  console.log('\n== stale');
  const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
  await page.addInitScript(() => {
    window.__READY_FRAMES__ = [];
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) =>
      raf((t) => {
        const ready = window.__SCENE_READY__ === true;
        cb(t);
        if (ready && window.__CAMERA__ && window.__READY_FRAMES__.length < 1) window.__READY_FRAMES__.push(window.__CAMERA__.position.toArray());
      });
  });
  const url = `${base}/?probe=1&scene=classic`;
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true && window.__READY_FRAMES__.length > 0, null, { timeout: 240000 });
  const home = (await page.evaluate(() => window.__READY_FRAMES__))[0];
  const plant = (search, ageMs) =>
    page.evaluate(({ search, ageMs }) => {
      sessionStorage.setItem('little-home:reload-state', JSON.stringify({
        camera: { position: [0, 12, 4], quaternion: [-0.5, 0, 0, 0.866], fov: 23 },
        orbit: { target: [0, 0, 0], autoOrbit: false },
        night: { blend: 1, toNight: true },
        sound: { audio: 'idle', music: 'idle' },
        savedAt: Date.now() - ageMs,
        search,
      }));
    }, { search, ageMs });
  for (const [name, search, age] of [['other scene', '?probe=1&scene=train', 0], ['older than 30 s', '?probe=1&scene=classic', 31000]]) {
    await plant(search, age);
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => window.__SCENE_READY__ === true && window.__READY_FRAMES__.length > 0, null, { timeout: 240000 });
    const first = (await page.evaluate(() => window.__READY_FRAMES__))[0];
    const night = await page.evaluate(() => window.__COMPOSER__.passes.find((p) => p.uniforms?.uNight).uniforms.uNight.value);
    const left = await page.evaluate(() => sessionStorage.getItem('little-home:reload-state'));
    check(`stale: ${name} not restored`, dist3(first, home) < 0.05 && night === 0 && left === null, { dHome: +dist3(first, home).toFixed(4), night, cleared: left === null });
  }
  await page.close();
}

await browser.close();
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} ok`);
process.exit(failed ? 1 : 0);
