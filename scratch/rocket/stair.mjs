// Rocket spiral stair probe: tread levels, clearances, a first-person walk up, shots, draw calls.
// Use: node scratch/rocket/stair.mjs <distDir> <outDir> [--report-only]
//   --report-only: print the measures without failing on them (the stair before the even-rise fix).
// Every measure reads the built scene (raycasts against the rocket's meshes), not the builder's numbers.
import fs from 'node:fs';
import path from 'node:path';
import { launch } from '../lib/probe.mjs';

const distDir = path.resolve(process.argv[2]);
const outDir = path.resolve(process.argv[3]);
const REPORT_ONLY = process.argv.includes('--report-only');
fs.mkdirSync(outDir, { recursive: true });

// Mirrors of src/scene/rocketPaint.ts rocketRadiusAtY and the stair's treadWidthAt (rocketTower.ts),
// used only to aim rays and the walker; the results come from the scene.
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
const treadWidthAt = (th) => 0.32 + 0.16 * Math.pow(Math.max(0, Math.sin(th)), 0.72);

// The stair in the tower's frame (rocketTower.ts section 6): lower landing, spiral, upper landing.
const LOW = { th0: 0.14, th1: 0.70, y: 2.02 };
const UP = { th0: 0.94, th1: 1.54, y: 4.00 };
const TH_END = Math.PI * 2 + UP.th0;
// What the stair must clear: the mid-right door's top (addHatchDoor(2.42, 0.42, 0.46, 0.68)) and
// the middle window's flange bottom (addRocketWindow(3.58, -0.16, 0.38, 0.38): flange 0.125 wider).
const DOOR_TOP = 2.42 + 0.68 / 2;
const DOOR_TH = 0.42 + Math.PI * 2;
const WIN_BOTTOM = 3.58 - (0.38 + 0.125) / 2;
const WIN_TH = -0.16 + Math.PI * 2;

const fails = [];
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fails.push(msg); };

const p = await launch({ dist: distDir, query: '?probe&scene=modern&solo=rocketTower&control=first' });
const { page } = p;
try {
  await page.addStyleTag({ content: 'body > :not(#app) { display: none !important; }' });

  // Raycast in the tower's frame against the tower's meshes; returns hits as local [y, r, th].
  await page.evaluate(() => {
    const T = window.__THREE__;
    const tower = window.__SCENE__.getObjectByName('rocketTower');
    tower.updateMatrixWorld(true);
    const inv = tower.matrixWorld.clone().invert();
    const rc = new T.Raycaster();
    window.__STAIR__ = {
      toWorld: (l) => new T.Vector3(...l).applyMatrix4(tower.matrixWorld).toArray(),
      toLocal: (w) => new T.Vector3(...w).applyMatrix4(inv).toArray(),
      // First hit of a ray from local `o` along local `d` (unit), as local y; null when none.
      // Ivy is skipped, as the walker's colliders skip it (firstPerson.ts SKIP_SUBTREE_RE).
      ray: (o, d, far = 10) => {
        const wo = new T.Vector3(...o).applyMatrix4(tower.matrixWorld);
        const wd = new T.Vector3(...d).transformDirection(tower.matrixWorld);
        rc.set(wo, wd);
        rc.far = far;
        const hit = rc.intersectObject(tower, true).find((h) => !/ivy/i.test(h.object.name));
        return hit ? hit.point.clone().applyMatrix4(inv).y : null;
      },
    };
  });
  const rayDown = (th, r, yFrom) => page.evaluate(({ th, r, yFrom }) =>
    window.__STAIR__.ray([Math.sin(th) * r, yFrom, Math.cos(th) * r], [0, -1, 0], 1.2), { th, r, yFrom });
  const rayUp = (th, r, yFrom) => page.evaluate(({ th, r, yFrom }) =>
    window.__STAIR__.ray([Math.sin(th) * r, yFrom, Math.cos(th) * r], [0, 1, 0], 3), { th, r, yFrom });

  // 1) The walking surface along the walking line, low landing to upper landing: a step function.
  //    Each ray starts 0.35 above the last level, so the turn of stair overhead is never hit.
  const samples = [];
  let last = LOW.y;
  for (let th = LOW.th0 + 0.05; th <= Math.PI * 2 + UP.th1 - 0.05; th += 0.004) {
    const y0 = last + 0.35;
    const r = radiusAt(last) + treadWidthAt(th) * 0.5;
    const y = await rayDown(th, r, y0);
    samples.push({ th, y });
    if (y !== null) last = y;
  }
  // Levels: runs of samples within 3 mm of each other; the open-riser gaps (no hit, or the tread
  // below) split them.
  const levels = [];
  for (const s of samples) {
    if (s.y === null) continue;
    const cur = levels[levels.length - 1];
    // A level's height is its highest sample: the first or last ray of a run can land on a bevel.
    if (cur && Math.abs(s.y - cur.y) < 0.004) { cur.th1 = s.th; cur.n++; cur.y = Math.max(cur.y, s.y); }
    else levels.push({ y: s.y, th0: s.th, th1: s.th, n: 1 });
  }
  // A hit on the tread below through a gap is a lone short run lower than both neighbours: drop it.
  const walk = levels.filter((l, i) => !(l.n <= 3 && i > 0 && i < levels.length - 1 && l.y < levels[i - 1].y && l.y < levels[i + 1].y));
  const rises = walk.slice(1).map((l, i) => l.y - walk[i].y);
  const landings = walk.filter((l) => l.th1 - l.th0 > 0.4);
  const treads = walk.filter((l) => l.th1 - l.th0 <= 0.4);
  console.log(`levels ${walk.length}: treads ${treads.length}, landings ${landings.length} (${landings.map((l) => `y ${l.y.toFixed(3)} th ${l.th0.toFixed(2)}..${l.th1.toFixed(2)}`).join('; ')})`);
  const rMin = Math.min(...rises), rMax = Math.max(...rises);
  console.log(`rise min ${(rMin * 100).toFixed(2)} cm, max ${(rMax * 100).toFixed(2)} cm, mean ${((walk.at(-1).y - walk[0].y) / rises.length * 100).toFixed(2)} cm`);
  console.log('tread levels (y, th span): ' + treads.map((l) => `${l.y.toFixed(3)}@${l.th0.toFixed(2)}-${l.th1.toFixed(2)}`).join(' '));
  check(rMin > 0.055 && rMax < 0.075, `every rise between 5.5 and 7.5 cm (min ${(rMin * 100).toFixed(2)}, max ${(rMax * 100).toFixed(2)})`);
  check(rMax - rMin < 0.002, `rises even within 2 mm (spread ${((rMax - rMin) * 1000).toFixed(1)} mm)`);
  check(landings.length === 3, `three landings (low, rear, upper): ${landings.length}`);

  // 2) Clearances. Door: the first thing above the door's top at the stair's walking line.
  const rDoor = radiusAt(DOOR_TOP) + treadWidthAt(DOOR_TH) * 0.5;
  const overDoor = await rayUp(DOOR_TH, rDoor, DOOR_TOP + 0.01);
  const doorClear = overDoor === null ? Infinity : overDoor - DOOR_TOP;
  check(doorClear >= 0.6, `stair underside ${doorClear.toFixed(3)} above the mid-right door top (>= 0.60)`);
  // Window: the highest thing (the top rail) in front of the hull, under the flange bottom, across the window's centre.
  let railTop = -Infinity;
  for (let dr = 0.10; dr <= 0.34; dr += 0.003) {
    const y = await rayDown(WIN_TH, radiusAt(3.0) + dr, WIN_BOTTOM + 0.3);
    if (y !== null) railTop = Math.max(railTop, y);
  }
  check(railTop < WIN_BOTTOM, `top rail ${railTop.toFixed(3)} under the middle window flange ${WIN_BOTTOM.toFixed(3)} (gap ${(WIN_BOTTOM - railTop).toFixed(3)})`);

  // 3) Shots and draw calls.
  const render = () => page.evaluate(() => { window.__RENDER_FRAME__(); const i = window.__RENDERER__.info.render; return { calls: i.calls, tris: i.triangles }; });
  const shots = [
    ['below', [6.842, 4.787, 2.762], [6.372, 4.588, 1.442], 62],
    ['side-front', [11.2, 5.6, 3.6], [6.52, 4.45, 0.25], 36],
    ['side-rear', [3.6, 5.9, -4.6], [6.52, 4.45, 0.25], 36],
  ];
  const meshes = await page.evaluate(() => {
    let n = 0, tris = 0;
    window.__SCENE__.getObjectByName('rocketTower').traverse((o) => {
      if (!o.isMesh) return;
      n++;
      const g = o.geometry;
      tris += (g.index ? g.index.count : g.attributes.position.count) / 3 * (o.isInstancedMesh ? o.count : 1);
    });
    return { n, tris };
  });
  console.log(`rocketTower meshes ${meshes.n}, triangles ${meshes.tris}`);
  for (const [name, eye, target, fov] of shots) {
    await p.setCamera(eye, target, fov);
    const info = await render();
    await p.shot(path.join(outDir, `${name}.jpg`));
    console.log(`shot ${path.join(outDir, name + '.jpg')} calls ${info.calls} tris ${info.tris}`);
  }

  // 4) Walk up: from the low landing outside the mid-right door to the upper landing, holding W and
  //    turning along the stair (the turn is set every frame: a player steers the same way).
  const thWalk = 0.42;
  const r0 = radiusAt(LOW.y) + treadWidthAt(thWalk) * 0.5;
  const start = await page.evaluate(({ l }) => window.__STAIR__.toWorld(l), { l: [Math.sin(thWalk) * r0, LOW.y + 0.04, Math.cos(thWalk) * r0] });
  await page.evaluate((s) => window.__FP__.setPose(s[0], s[1], s[2], 0, 0), start);
  await p.step(10);
  let thAcc = thWalk;
  let prevTh = thWalk;
  const trace = [];
  await page.keyboard.down('KeyW');
  let end = null;
  for (let f = 0; f < 1800; f++) {
    const st = await page.evaluate(() => window.__FP__.getState());
    const l = await page.evaluate((w) => window.__STAIR__.toLocal(w), [st.x, st.y, st.z]);
    const th = Math.atan2(l[0], l[2]);
    let d = th - prevTh;
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    thAcc += d;
    prevTh = th;
    if (f % 15 === 0) trace.push(`${thAcc.toFixed(2)}:${l[1].toFixed(3)}`);
    end = { th: thAcc, y: l[1], frame: f };
    if (thAcc > Math.PI * 2 + (UP.th0 + UP.th1) * 0.5) break;
    // Aim along the walking line, a little ahead.
    const ahead = thAcc + 0.3;
    const ra = radiusAt(l[1]) + Math.max(0.15, treadWidthAt(ahead) * 0.5);
    const tw = await page.evaluate((q) => window.__STAIR__.toWorld(q), [Math.sin(ahead) * ra, l[1], Math.cos(ahead) * ra]);
    await page.evaluate(({ st, tw }) => window.__FP__.setPose(st.x, st.y, st.z, Math.atan2(-(tw[0] - st.x), -(tw[2] - st.z)), 0), { st, tw });
    await p.step(1);
  }
  await page.keyboard.up('KeyW');
  await p.step(10);
  const fin = await page.evaluate(() => window.__FP__.getState());
  const finL = await page.evaluate((w) => window.__STAIR__.toLocal(w), [fin.x, fin.y, fin.z]);
  console.log('walk trace (th:y) ' + trace.join(' '));
  console.log(`walk end after ${end.frame} frames: th ${end.th.toFixed(3)}, local y ${finL[1].toFixed(3)}, grounded ${fin.grounded}`);
  check(end.th > Math.PI * 2 + UP.th0 && Math.abs(finL[1] - (UP.y + 0.027)) < 0.03,
    `walker reaches the upper landing (th ${end.th.toFixed(2)} > ${(Math.PI * 2 + UP.th0).toFixed(2)}, y ${finL[1].toFixed(3)} ~ ${(UP.y + 0.027).toFixed(3)})`);
  // A view from the walker at the top.
  await p.shot(path.join(outDir, 'walk-top.jpg'));

  p.assertClean();
} finally {
  await p.close();
}
if (fails.length) {
  console.log(`${fails.length} FAIL`);
  if (!REPORT_ONLY) process.exit(1);
} else console.log('ALL PASS');
