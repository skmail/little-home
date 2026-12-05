// Rocket front door probe (docs/rocket-doors.md step 1), in the real built app, first person.
// Use: node scratch/rocket/door.mjs <distDir> <outDir> [--baseline] [--solo]
//   --baseline: the app before the door opens (no door object): shots and draw calls only.
//   --solo: the rocket tower alone (?solo=rocketTower): fast, for the room's checks and shots.
// Round room (docs/rocket-doors.md "Round room"): the walker stands on its floor, cannot leave
// through the curved wall, and climbs the stair's first treads.
// Shots: closed and open from walking distance, inside the nook looking out, day and night.
// Asserts: a click on the leaf opens it, a second click closes it, a click mid-swing reverses it,
// the walker walks into the nook when open and is stopped at the door when closed.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const distDir = path.resolve(process.argv[2]);
const outDir = process.argv[3];
const BASELINE = process.argv.includes('--baseline');
const SOLO = process.argv.includes('--solo');
const FPS = 30;
fs.mkdirSync(outDir, { recursive: true });
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const executablePath = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));

// Mirror of rocketRadiusAtY (src/scene/rocketPaint.ts) for the body rings near the front door.
const H = 5.95;
function radiusAt(y) {
  const t = Math.max(0, Math.min(1, y / H));
  if (t < 0.082) return 0.78 + (t / 0.082) * 0.14;
  if (t < 0.12) { const u = (t - 0.082) / 0.038; return 0.92 + u * u * (3 - 2 * u) * 0.10; }
  const u = (t - 0.12) / 0.88;
  if (u < 0.34) return 1.02 + Math.sin((u / 0.34) * Math.PI * 0.5) * 0.13;
  const k = (u - 0.34) / 0.66;
  return Math.max(0.008, 1.15 * Math.pow(Math.max(0, 1 - Math.pow(k, 1.92)), 0.56));
}
// The front entry hatch: addHatchDoor(1.00, -0.18, 0.46, 0.72) in rocketTower.ts.
const DOOR = { y: 1.0, theta: -0.18, w: 0.46, h: 0.72 };

const fails = [];
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fails.push(msg); };

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'],
});
try {
  const page = await (await browser.newContext({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: 1 })).newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('CONSOLE', m.type(), m.text().slice(0, 300)); });
  await page.route('http://scene.local/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const filePath = path.join(distDir, pathname === '/' ? '/index.html' : pathname);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      await route.fulfill({ status: 200, contentType: mime[path.extname(filePath)] || 'application/octet-stream', body: fs.readFileSync(filePath) });
    } else await route.fulfill({ status: 404, body: 'Not found' });
  });
  await page.clock.install();
  await page.goto(`http://scene.local/?scene=modern&control=first&probe${SOLO ? '&solo=rocketTower' : ''}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 120000 });
  await page.clock.pauseAt(Date.now() + 3_600_000);
  // Shots show the world only: the loader, hint and buttons are DOM over the canvas.
  await page.addStyleTag({ content: 'body > :not(#app) { display: none !important; }' });
  const step = async (n) => { for (let k = 0; k < n; k++) await page.clock.runFor(Math.round(1000 / FPS)); };

  // The door frame in world space: centre on the hull, outward normal, tangent (+ = the free edge side).
  const r = radiusAt(DOOR.y);
  const frame = await page.evaluate(({ d, r }) => {
    const T = window.__THREE__;
    const tower = window.__SCENE__.getObjectByName('rocketTower');
    tower.updateMatrixWorld(true);
    const m = tower.matrixWorld;
    const c = new T.Vector3(Math.sin(d.theta) * r, d.y, Math.cos(d.theta) * r).applyMatrix4(m);
    const n = new T.Vector3(Math.sin(d.theta), 0, Math.cos(d.theta)).transformDirection(m);
    const t = new T.Vector3(Math.cos(d.theta), 0, -Math.sin(d.theta)).transformDirection(m);
    return { c: c.toArray(), n: n.toArray(), t: t.toArray(), sill: new T.Vector3(0, d.y - d.h / 2, 0).applyMatrix4(m).y };
  }, { d: DOOR, r });
  console.log('door centre', frame.c.map((v) => v.toFixed(3)).join(' '), 'sill y', frame.sill.toFixed(3));

  const at = (along, side = 0) => [
    frame.c[0] + frame.n[0] * along + frame.t[0] * side,
    frame.c[2] + frame.n[2] * along + frame.t[2] * side,
  ];
  // Stands the walker `along` metres out from the door centre (negative = inside), looking at `look`.
  const stand = async (along, side, look, pitch = 0) => {
    const [x, z] = at(along, side);
    await page.evaluate(({ x, z, y, look, pitch }) => {
      const yaw = Math.atan2(-(look[0] - x), -(look[2] - z));
      window.__FP__.setPose(x, y, z, yaw, pitch);
      for (let i = 0; i < 20; i++) window.__FP__.stepInput(1 / 30, {});
    }, { x, z, y: frame.sill + 0.1, look, pitch });
  };
  const fpState = () => page.evaluate(() => window.__FP__.getState());
  const render = () => page.evaluate(() => { window.__LENS__.uDofStrength.value = 0; window.__RENDER_FRAME__(); const i = window.__RENDERER__.info.render; return { calls: i.calls, tris: i.triangles }; });
  const shot = async (name) => {
    const info = await render();
    const file = path.join(outDir, `${name}.jpg`);
    await page.screenshot({ path: file, type: 'jpeg', quality: 90 });
    console.log(`shot ${file} calls ${info.calls} tris ${info.tris}`);
    return info;
  };
  const doorAim = [frame.c[0], frame.c[1] - 0.05, frame.c[2]];

  await stand(2.0, 0.25, doorAim, 0);
  await step(3);
  const base = await shot('closed-day');
  console.log(`DRAW at 2 m: calls ${base.calls} tris ${base.tris}`);
  if (!BASELINE) {
    // The leaf: its swing angle and a point on it to click (the plate's centre, in the world).
    const leaf = () => page.evaluate(() => {
      const T = window.__THREE__;
      const l = window.__SCENE__.getObjectByName('rocketHatchLeaf');
      l.updateWorldMatrix(true, true);
      const box = new T.Box3().setFromObject(l);
      return { angle: l.rotation.y, centre: box.getCenter(new T.Vector3()).toArray() };
    });
    // Looks at `p` from where the walker stands (a player turns to the door), then clicks it where
    // it is on screen.
    const clickOn = async (p) => {
      const xy = await page.evaluate((p) => {
        const T = window.__THREE__;
        const st = window.__FP__.getState();
        const cam = window.__CAMERA__;
        const dx = p[0] - cam.position.x, dy = p[1] - cam.position.y, dz = p[2] - cam.position.z;
        window.__FP__.setPose(st.x, st.y, st.z, Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz)));
        const v = new T.Vector3(...p).project(cam);
        return [(v.x + 1) * 500, (1 - v.y) * 350];
      }, p);
      await page.mouse.click(xy[0], xy[1]);
    };
    const OPEN = -1.75;
    const closedLeaf = await leaf();
    check(Math.abs(closedLeaf.angle) < 1e-6, `leaf starts shut (angle ${closedLeaf.angle.toFixed(3)})`);

    // Up close on the stoop, clear of the leaf's sweep, looking at the plate.
    await stand(0.62, 0.16, closedLeaf.centre, -0.05);
    await step(2);
    await clickOn(closedLeaf.centre);
    const angles = [];
    for (let k = 0; k < 8; k++) { await page.clock.runFor(1000 / 30); angles.push((await leaf()).angle); }
    console.log('open swing (rad, per 33 ms):', angles.map((a) => a.toFixed(3)).join(' '));
    check(Math.abs(angles[7] - OPEN) < 0.02 * Math.abs(OPEN), `opens within 0.27 s (angle ${angles[7].toFixed(3)} of ${OPEN})`);
    check(Math.abs(angles[0]) < Math.abs(angles[1]) && angles.every((a, i) => i === 0 || Math.abs(a) >= Math.abs(angles[i - 1]) - 1e-6), 'opening swing is monotonic');
    // Eased: the first step is slower than the fastest one (it starts from rest).
    const deltas = angles.map((a, i) => Math.abs(a - (i ? angles[i - 1] : 0)));
    check(deltas[0] < Math.max(...deltas), `eased start (first step ${deltas[0].toFixed(3)}, fastest ${Math.max(...deltas).toFixed(3)})`);

    await clickOn((await leaf()).centre);
    for (let k = 0; k < 8; k++) await page.clock.runFor(1000 / 30);
    const shutAgain = (await leaf()).angle;
    check(Math.abs(shutAgain) < 0.02 * Math.abs(OPEN), `second click shuts it (angle ${shutAgain.toFixed(3)})`);

    // Mid-swing: open, two frames in click again; it turns round from where it is, with no jump.
    await clickOn((await leaf()).centre);
    await page.clock.runFor(1000 / 30);
    await page.clock.runFor(1000 / 30);
    const mid = (await leaf()).angle;
    await clickOn((await leaf()).centre);
    const after = [];
    for (let k = 0; k < 10; k++) { await page.clock.runFor(1000 / 30); after.push((await leaf()).angle); }
    console.log(`mid-swing at ${mid.toFixed(3)}, then:`, after.map((a) => a.toFixed(3)).join(' '));
    const peak = Math.min(mid, ...after);
    check(mid < -0.1 && mid > OPEN * 0.98, `mid-swing click lands mid-swing (${mid.toFixed(3)})`);
    check(peak > OPEN * 0.9, `reversed before reaching open (furthest ${peak.toFixed(3)})`);
    check(Math.abs(after[after.length - 1]) < 0.02, `settles shut after the reversal (${after[after.length - 1].toFixed(3)})`);
    const jumps = [mid, ...after].map((a, i, arr) => (i ? Math.abs(a - arr[i - 1]) : 0));
    check(Math.max(...jumps) < 0.5, `no jump on reversal (largest step ${Math.max(...jumps).toFixed(3)} rad)`);

    // Walk at the shut door: stopped outside it.
    const along = async () => {
      const st = await fpState();
      return (st.x - frame.c[0]) * frame.n[0] + (st.z - frame.c[2]) * frame.n[2];
    };
    const walkIn = async (seconds) => page.evaluate((n) => { for (let i = 0; i < n; i++) window.__FP__.stepInput(1 / 30, { forward: 1 }); }, Math.round(seconds * 30));
    const into = [frame.c[0] - frame.n[0] * 2, frame.c[1], frame.c[2] - frame.n[2] * 2];
    await stand(0.62, 0, into, 0);
    await walkIn(2);
    const shutAlong = await along();
    check(shutAlong > 0.08, `shut door stops the walker outside (feet ${shutAlong.toFixed(3)} m out from the hull)`);

    // Open it, walk in: the walker ends inside the nook, past the hull.
    await stand(0.62, 0.16, closedLeaf.centre, -0.05);
    await clickOn(closedLeaf.centre);
    for (let k = 0; k < 10; k++) await page.clock.runFor(1000 / 30);
    check(Math.abs((await leaf()).angle - OPEN) < 0.03, 'door open for the walk-in');
    await stand(0.62, 0, into, 0);
    await walkIn(2);
    const openAlong = await along();
    check(openAlong < -0.3, `open door lets the walker into the nook (feet ${(-openAlong).toFixed(3)} m inside the hull)`);
    const st = await fpState();
    check(st.y > frame.sill - 0.05 && st.y < frame.sill + 0.08, `walker stands on the nook floor (feet y ${st.y.toFixed(3)}, sill ${frame.sill.toFixed(3)})`);

    // Shots, door open: walking distance, inside looking out; then night.
    await stand(2.0, 0.25, doorAim, 0);
    await step(2);
    const open = await shot('open-day');
    console.log(`DRAW at 2 m, open: calls ${open.calls} tris ${open.tris}`);
    await stand(1.2, 0.05, [frame.c[0], frame.c[1] - 0.12, frame.c[2]], -0.08);
    await step(2);
    await shot('open-near-day');
    // Flicker: a slow dolly (3 mm a frame) at the open doorway; a sparkle is a pixel in the doorway
    // that jumps in brightness between neighbouring frames. Reported as the share of such pixels.
    {
      const sharp = (await import('sharp')).default;
      const crop = { left: 330, top: 0, width: 340, height: 330 };
      const lumas = [];
      for (let f = 0; f < 6; f++) {
        await stand(1.2 - f * 0.003, 0.05, [frame.c[0], frame.c[1] - 0.12, frame.c[2]], -0.08);
        await render();
        const buf = await page.screenshot({ type: 'png', clip: { x: crop.left, y: crop.top, width: crop.width, height: crop.height } });
        const { data, info } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
        const l = new Float32Array(info.width * info.height);
        for (let i = 0; i < l.length; i++) l[i] = 0.299 * data[i * 3] + 0.587 * data[i * 3 + 1] + 0.114 * data[i * 3 + 2];
        lumas.push(l);
      }
      let worst = 0;
      for (let f = 1; f < lumas.length; f++) {
        let n = 0;
        for (let i = 0; i < lumas[f].length; i++) if (Math.abs(lumas[f][i] - lumas[f - 1][i]) > 48) n++;
        worst = Math.max(worst, n / lumas[f].length);
      }
      console.log(`FLICKER doorway, 3 mm dolly: worst ${(worst * 100).toFixed(3)} % of pixels jump > 48/255 between frames`);
      check(worst < 0.002, 'no sparkle at the open doorway');
    }
    const outward = [frame.c[0] + frame.n[0] * 3, frame.c[1] - 0.05, frame.c[2] + frame.n[2] * 3];
    const nookPose = async () => {
      await stand(-0.55, -0.12, outward, 0);
      // Shuffle in: the stand put the feet inside; settle on the floor.
      await step(2);
    };
    await nookPose();
    await shot('inside-day');
    // The round room's frame (rocketRoom.ts): origin on the floor at the tower's axis, +Z out of
    // the doorway; a point at angle phi from +Z towards +X, radius r, height y.
    const roomPts = (pts) => page.evaluate((pts) => {
      const T = window.__THREE__;
      const room = window.__SCENE__.getObjectByName('rocketRoundRoom');
      room.updateWorldMatrix(true, false);
      return pts.map(([phi, r, y]) => new T.Vector3(r * Math.sin(phi), y, r * Math.cos(phi)).applyMatrix4(room.matrixWorld).toArray());
    }, pts);
    const toRoom = (p) => page.evaluate((p) => {
      const T = window.__THREE__;
      const room = window.__SCENE__.getObjectByName('rocketRoundRoom');
      const l = room.worldToLocal(new T.Vector3(...p));
      return { r: Math.hypot(l.x, l.z), phi: Math.atan2(l.x, l.z), y: l.y };
    }, p);
    const standAt = async (feet, look, pitch = 0) => {
      await page.evaluate(({ f, look, pitch }) => {
        const yaw = Math.atan2(-(look[0] - f[0]), -(look[2] - f[2]));
        window.__FP__.setPose(f[0], f[1] + 0.02, f[2], yaw, pitch);
        for (let i = 0; i < 20; i++) window.__FP__.stepInput(1 / 30, {});
      }, { f: feet, look, pitch });
    };
    {
      const [feet, look] = await roomPts([[-0.9, 0.35, 0], [1.25, 0.8, 0.5]]);
      await standAt(feet, look, 0.12);
      await step(2);
      await shot('inside-stair-day');
    }
    // Round room checks. The floor: the walker stands on it near the centre.
    {
      const [feet] = await roomPts([[0, 0.1, 0]]);
      await standAt(feet, [feet[0] + 1, feet[1], feet[2]]);
      const st = await fpState();
      const l = await toRoom([st.x, st.y, st.z]);
      check(Math.abs(l.y) < 0.02 && st.grounded, `walker stands on the round floor (feet ${l.y.toFixed(3)} above it)`);
    }
    // The curved wall: walk at it from the centre in four directions away from the door and the
    // stair for 3 s; the feet stay inside the wall (radius ~0.95 at the floor) every time.
    for (const phi of [-0.9, -1.7, -2.5, 3.0]) {
      const [feet, aim] = await roomPts([[0, 0.05, 0], [phi, 3, 0]]);
      await standAt(feet, aim);
      await page.evaluate(() => { for (let i = 0; i < 90; i++) window.__FP__.stepInput(1 / 30, { forward: 1 }); });
      const st = await fpState();
      const l = await toRoom([st.x, st.y, st.z]);
      check(l.r < 0.9 && l.r > 0.6, `walker held by the curved wall at ${phi} rad (feet at radius ${l.r.toFixed(3)})`);
    }
    // The stair: from its foot, walk up along the walking line (r 0.8), turning with it.
    {
      const [feet] = await roomPts([[0.15, 0.78, 0]]);
      await standAt(feet, feet);
      for (let i = 0; i < 75; i++) {
        await page.evaluate(() => {
          const T = window.__THREE__;
          const room = window.__SCENE__.getObjectByName('rocketRoundRoom');
          const st = window.__FP__.getState();
          const l = room.worldToLocal(new T.Vector3(st.x, st.y, st.z));
          const phi = Math.atan2(l.x, l.z) + 0.25;
          const aim = new T.Vector3(0.8 * Math.sin(phi), l.y, 0.8 * Math.cos(phi)).applyMatrix4(room.matrixWorld);
          window.__FP__.setPose(st.x, st.y, st.z, Math.atan2(-(aim.x - st.x), -(aim.z - st.z)), 0);
          window.__FP__.stepInput(1 / 30, { forward: 1 });
        });
      }
      const st = await fpState();
      const l = await toRoom([st.x, st.y, st.z]);
      check(l.y > 3 * 0.065 - 0.01, `walker climbs the stair (feet ${l.y.toFixed(3)} up, at ${l.phi.toFixed(2)} rad, radius ${l.r.toFixed(3)})`);
      const [eye] = await roomPts([[l.phi - 0.5, 0.45, l.y + 0.3]]);
      await standAt([st.x, st.y, st.z], eye, -0.2);
      await step(2);
      await shot('on-stair-day');
    }
    await page.evaluate(() => window.__SET_NIGHT__(1));
    await stand(2.0, 0.25, doorAim, 0);
    await step(3);
    await shot('open-night');
    await nookPose();
    await shot('inside-night');
    {
      const [feet, look] = await roomPts([[-0.9, 0.35, 0], [1.25, 0.8, 0.5]]);
      await standAt(feet, look, 0.12);
      await step(2);
      await shot('inside-stair-night');
    }
    // Shut again for the night shot of the shut door.
    await stand(0.62, 0.16, closedLeaf.centre, -0.05);
    await clickOn((await leaf()).centre);
    for (let k = 0; k < 10; k++) await page.clock.runFor(1000 / 30);
    await stand(2.0, 0.25, doorAim, 0);
    await step(3);
    await shot('closed-night');
  }
  if (BASELINE) {
    await stand(0.9, 0.1, doorAim, 0);
    await step(2);
    await shot('closed-near-day');
    await page.evaluate(() => window.__SET_NIGHT__(1));
    await stand(2.0, 0.25, doorAim, 0);
    await step(3);
    await shot('closed-night');
  }
} finally {
  await browser.close();
}
if (fails.length) { console.log(`${fails.length} FAILED`); process.exitCode = 1; } else console.log('ALL PASS');
