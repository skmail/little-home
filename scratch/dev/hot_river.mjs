// Hot rebuild of the river section (docs/plan.md 13b, src/dev/hotSection.ts), real app on its own
// Vite dev server. Two pages: the classic scene (orbit, night) and the train scene (first-person
// walker, night). Steps per page:
//   1. visible edit (bank stones 30 % larger: every one in classic; in train only the stone the
//      walker tests at, so no neighbour grows into its way): no navigation; a new `river` root at
//      the old one's place, the old one out with its own geometries and materials disposed; GPU
//      memory counts back; the edit shows (only riverbankStones' hash changes); the water still
//      flows, with no jump at the switch (on every screen draw from the save to 100 ms after the
//      switch: the cap's clock never steps back or skips, the spray moves no more than in a quiet
//      frame); the river surface still draws with the shared water material (front) and its back
//      half; a new walk grid reaches its users; no errors, no late programs. Train only: the
//      walker's stop distance at a bank stone grows by the stone collider's new radius (the
//      colliders follow).
//   2. comment-only edit: every river mesh's hash equals the load's.
//   3. the file back: every hash as at load (train: the stone stop distance as at load).
//   4. load-read edit (the wiring, buildRiverAsync): exactly one reload, which comes back.
// Shots before the save and after the switch: scratch/dev/hot_river_shots/.
// Frame numbers as hot_vegetation.mjs: "switch" = from the save to the commit's log (two frames
//   after the switch); "walk grid" = from that log to 300 ms after the new walk grid.
//   still = longest time between two screen draws; block = longest main-thread block (long tasks,
//   rAF callbacks); gap = longest time between two rAF callbacks; quiet = 1.5 s before the save.
// The file is backed up to scratch/dev/river.backup.ts and restored even on failure.
// Use: node scratch/dev/hot_river.mjs [port=5293]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, launch } from '../perf/lib.mjs';

const port = Number(process.argv[2] ?? 5293);
const FILE = path.join(ROOT, 'src/scene/river.ts');
const SHOTS = path.join(ROOT, 'scratch/dev/hot_river_shots');
fs.mkdirSync(SHOTS, { recursive: true });
const original = fs.readFileSync(FILE, 'utf8');
fs.writeFileSync(path.join(ROOT, 'scratch/dev/river.backup.ts'), original);
const restoreFiles = () => {
  if (fs.readFileSync(FILE, 'utf8') !== original) fs.writeFileSync(FILE, original);
};

const edit = (text, from, to) => {
  if (!text.includes(from)) throw new Error(`edit target not found: ${from}`);
  return text.replace(from, to);
};
const BANK_LOOP = 'bankRocks.forEach((rt, idx) => {\n    dummy.position.copy(rt.pos);\n    dummy.rotation.copy(rt.rot);\n    dummy.scale.copy(rt.scl);';
const STONE_GROW = 1.3;
const stones = (grow) => [BANK_LOOP, BANK_LOOP.replace('dummy.scale.copy(rt.scl);', `dummy.scale.copy(rt.scl).multiplyScalar(${grow});`)];
const STONES = stones(STONE_GROW);
const NOOP = [BANK_LOOP, BANK_LOOP.replace('dummy.scale.copy(rt.scl);', 'dummy.scale.copy(rt.scl); // a comment')];
// A code change (Vite's transform drops comments, so a comment in the wiring rebuilds in place).
const WIRING = ['  for (; !r.done; r = steps.next()) await yieldFrame();', '  while (!r.done) {\n    await yieldFrame();\n    r = steps.next();\n  }'];
for (const [f] of [STONES, WIRING]) if (!original.includes(f)) throw new Error(`edit target not found: ${f}`);

const results = [];
const check = (name, ok, detail) => {
  results.push(ok);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}  ${JSON.stringify(detail)}`);
};

// Before the page's scripts: rAF callback times, long tasks, long animation frames.
const initScript = () => {
  const P = (window.__HS__ = { cbs: [], longs: [], loafs: [], draws: [], logs: [] });
  // The page's own time of each [section] line (the Node side sees it late).
  const info = console.info.bind(console);
  console.info = (...a) => {
    if (typeof a[0] === 'string' && a[0].startsWith('[section]')) P.logs.push([performance.now(), a[0]]);
    info(...a);
  };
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
  new PerformanceObserver((l) => {
    for (const e of l.getEntries())
      P.loafs.push([e.startTime, e.duration, e.scripts.map((x) => `${x.sourceFunctionName}@${x.sourceURL.split('/').pop()?.split('?')[0]}:${x.sourceCharPosition} ${Math.round(x.duration)}ms`)]);
  }).observe({ type: 'long-animation-frame', buffered: true });
};

// Screen draws: the composer's last pass renders with no target. Each one also notes the river's
// clocks as drawn: the cap's time uniform and the first spray particle's height.
const wrapRender = () => {
  const P = window.__HS__;
  P.flow = [];
  const r = window.__RENDERER__;
  const render = r.render;
  r.render = function (...a) {
    if (r.getRenderTarget() === null) {
      const t = performance.now();
      P.draws.push(t);
      const g = window.__SCENE__.getObjectByName('river');
      const cap = g?.getObjectByName('riverWaterEndCaps');
      const spray = g?.getObjectByName('waterfallSpray3D');
      P.flow.push([t, cap?.material.uniforms.uTime.value ?? null, spray?.geometry.attributes.position.array[1] ?? null, g?.uuid]);
    }
    return render.apply(this, a);
  };
};

// The section as the page has it: identity, place, a hash per mesh (geometry, instances, instance
// colours, world matrix), GPU counts, the walk grid in use, and how the river surface draws.
const readRiver = () => {
  const s = window.__SCENE__;
  const g = s.getObjectByName('river');
  const r = window.__RENDERER__;
  const hash = (...arrays) => {
    let x = 2166136261 >>> 0;
    for (const a of arrays) {
      const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
      for (let i = 0; i < u.length; i++) x = Math.imul(x ^ u[i], 16777619) >>> 0;
    }
    return x.toString(16);
  };
  g.updateMatrixWorld(true);
  const meshes = {};
  const counts = {};
  // Meshes only: the spray's positions move every frame.
  g.traverse((o) => {
    if (!o.isMesh) return;
    const geo = o.geometry;
    const parts = [geo.attributes.position.array, new Float32Array(o.matrixWorld.elements)];
    if (geo.index) parts.push(geo.index.array);
    if (o.isInstancedMesh) parts.push(o.instanceMatrix.array);
    if (o.instanceColor) parts.push(o.instanceColor.array);
    meshes[o.name] = hash(...parts);
    counts[o.name] = o.count ?? 1;
  });
  const surf = g.getObjectByName('riverSurface');
  const front = surf.getObjectByName('riverSurfaceFront');
  window.__WATER__ ??= front?.material;
  window.__GRIDS__ ??= new Map();
  const grid = window.__ANIMALS__.walkGrid;
  if (!window.__GRIDS__.has(grid)) window.__GRIDS__.set(grid, window.__GRIDS__.size);
  return {
    uuid: g.uuid,
    index: s.children.indexOf(g),
    meshes,
    counts,
    // The surface's front half is the load's shared water material, its back half a BackSide clone.
    water: Boolean(front && front.material === window.__WATER__ && surf.material !== front.material && surf.material.side === 1),
    programs: r.info.programs.length,
    memory: { ...r.info.memory },
    grid: window.__GRIDS__.get(grid),
  };
};

// three uploads a geometry when it first draws it: the river's meshes draw unculled for two frames,
// so GPU memory counts every one of them (a new mesh out of view would count once it is seen).
const uploadAll = async () => {
  const meshes = [];
  window.__SCENE__.getObjectByName('river').traverse((o) => o.isMesh && o.frustumCulled && meshes.push(o));
  for (const m of meshes) m.frustumCulled = false;
  for (let i = 0; i < 2; i++) await new Promise((ok) => requestAnimationFrame(ok));
  for (const m of meshes) m.frustumCulled = true;
};

// Marks every geometry and material that only the live section draws, to count their dispose events.
const markOld = () => {
  const s = window.__SCENE__;
  const g = s.getObjectByName('river');
  const outside = new Set();
  const walk = (o) => {
    if (o === g) return;
    if (o.geometry) outside.add(o.geometry);
    for (const m of [o.material ?? []].flat()) outside.add(m);
    for (const c of o.children) walk(c);
  };
  walk(s);
  const geos = new Set();
  const mats = new Set();
  g.traverse((o) => {
    if (o.geometry && !outside.has(o.geometry)) geos.add(o.geometry);
    for (const m of [o.material ?? []].flat()) if (!outside.has(m)) mats.add(m);
  });
  const D = (window.__OLD__ = { group: g, geos: geos.size, mats: mats.size, geosDisposed: 0, matsDisposed: 0 });
  for (const x of geos) x.addEventListener('dispose', () => D.geosDisposed++);
  for (const x of mats) x.addEventListener('dispose', () => D.matsDisposed++);
};

// The flow over the draws in [t0, t1]: how often the cap clock went back, its largest step beyond
// the wall time between the two draws, and the spray particle's largest step.
const flowStats = (t0, t1) => {
  const F = window.__HS__.flow.filter(([t]) => t >= t0 && t <= t1);
  let back = 0;
  let clockStep = 0;
  let sprayStep = 0;
  const roots = new Set();
  for (let i = 1; i < F.length; i++) {
    const d = F[i][1] - F[i - 1][1];
    if (d < 0) back++;
    clockStep = Math.max(clockStep, d - (F[i][0] - F[i - 1][0]) / 1000);
    sprayStep = Math.max(sprayStep, Math.abs(F[i][2] - F[i - 1][2]));
  }
  for (const f of F) roots.add(f[3]);
  return { draws: F.length, back, clockStep: +clockStep.toFixed(4), sprayStep: +sprayStep.toFixed(4), roots: roots.size, last: F.at(-1)?.[1] ?? null };
};

// Train: a bank stone that a walk at it stops short of, held by its own collider (the stop distance
// is its radius plus the walker's).
const PLAYER_RADIUS = 0.14;
const stoneRadius = (i) => {
  const THREE = window.__THREE__;
  const st = window.__SCENE__.getObjectByName('river').getObjectByName('riverbankStones');
  const bb = st.geometry.boundingBox ?? (st.geometry.computeBoundingBox(), st.geometry.boundingBox);
  const localR = Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z) * 0.42;
  const m = new THREE.Matrix4();
  st.getMatrixAt(i, m);
  m.premultiply(st.matrixWorld);
  const p = new THREE.Vector3();
  const sc = new THREE.Vector3();
  m.decompose(p, new THREE.Quaternion(), sc);
  return { x: p.x, y: p.y, z: p.z, r: Math.max(0.08, Math.max(sc.x, sc.z) * localR) };
};
const pickStone = (PR) => {
  const fp = window.__FP__;
  const st = window.__SCENE__.getObjectByName('river').getObjectByName('riverbankStones');
  const home = fp.getState();
  const settle = (x, y, z) => {
    fp.setPose(x, y, z, 0, 0);
    for (let i = 0; i < 40; i++) fp.stepInput(1 / 60, {});
    return fp.getState();
  };
  let pick = null;
  for (let i = 0; i < st.count && !pick; i++) {
    const s0 = window.__stoneRadius(i);
    for (let a = 0; a < 8 && !pick; a++) {
      const ang = (a / 8) * Math.PI * 2;
      const sx = s0.x + Math.cos(ang) * (s0.r + 0.9);
      const sz = s0.z + Math.sin(ang) * (s0.r + 0.9);
      const s = settle(sx, s0.y + 1.5, sz);
      if (!s.grounded || s.water?.inWater) continue;
      const yaw = Math.atan2(-(s0.x - sx), -(s0.z - sz));
      fp.setPose(s.x, s.y, s.z, yaw, 0);
      for (let k = 0; k < 60; k++) fp.stepInput(1 / 60, { forward: 1 });
      const e0 = fp.getState();
      for (let k = 0; k < 30; k++) fp.stepInput(1 / 60, { forward: 1 });
      const e = fp.getState();
      const d = Math.hypot(e.x - s0.x, e.z - s0.z);
      // Held still by this stone's cylinder (a low stone is walked over), on dry ground.
      const held = Math.hypot(e.x - e0.x, e.z - e0.z) < 0.002;
      if (held && Math.abs(d - (s0.r + PR + 0.0015)) < 0.004 && !e.water?.inWater) pick = { i, x: sx, y: s.y, z: sz, yaw, tx: s0.x, tz: s0.z };
    }
  }
  fp.setPose(home.x, home.y, home.z, home.yaw, home.pitch);
  return pick;
};

// The walker's stop distance at the picked stone (the least of 3 walks: the train, collided live,
// can pass between).
const stoneStop = async (P, t) => {
  const walks = [];
  for (let k = 0; k < 3; k++) {
    walks.push(await P.page.evaluate(stoneWalk, t));
    await P.page.waitForTimeout(700);
  }
  const best = walks.reduce((a, b) => (b.d < a.d ? b : a));
  return { ...best, walks: walks.map((w) => w.d) };
};
const stoneWalk = (t) => {
  const fp = window.__FP__;
  const home = fp.getState();
  fp.setPose(t.x, t.y, t.z, t.yaw, 0);
  for (let k = 0; k < 90; k++) fp.stepInput(1 / 60, { forward: 1 });
  const e = fp.getState();
  fp.setPose(home.x, home.y, home.z, home.yaw, home.pitch);
  return { d: +Math.hypot(e.x - t.tx, e.z - t.tz).toFixed(4), r: +window.__stoneRadius(t.i).r.toFixed(4) };
};

// The sheep and the farmyard animals: where they are (no one jumps at a new walk grid).
const animalSpots = () => {
  const s = window.__SCENE__;
  const out = [];
  const m = new window.__THREE__.Matrix4();
  const sheep = s.getObjectByName('sheepFlock');
  if (sheep) {
    const inst = sheep.children[0];
    for (let i = 0; i < inst.count; i++) {
      inst.getMatrixAt(i, m);
      out.push([m.elements[12], m.elements[14]]);
    }
  }
  return out;
};

// Every frame: the largest step any sheep made since the last read (a jump at a new walk grid shows).
const watchSteps = () => {
  const sheep = window.__SCENE__.getObjectByName('sheepFlock');
  const W = (window.__STEPS__ = { max: 0 });
  if (!sheep) return;
  const inst = sheep.children[0];
  const m = new window.__THREE__.Matrix4();
  let last = null;
  const tick = () => {
    const now = [];
    for (let i = 0; i < inst.count; i++) {
      inst.getMatrixAt(i, m);
      now.push([m.elements[12], m.elements[14]]);
    }
    if (last) for (let i = 0; i < now.length; i++) W.max = Math.max(W.max, Math.hypot(now[i][0] - last[i][0], now[i][1] - last[i][1]));
    last = now;
    requestAnimationFrame(tick);
  };
  tick();
};

// The walk grid's bodies: placing body 0 at another animal's spot must collide, so the users
// registered their bodies in this grid. Also its clearance on a 96 x 96 lattice (for the no-op case).
const readGrid = (spots) => {
  const g = window.__ANIMALS__.walkGrid;
  const bodies = spots.slice(1).filter(([x, z]) => !g.bodyFree(0, x, z)).length;
  // Not near what moves (the waterwheel, the rocking chair): the grid sees them as they are when it is made.
  const moving = [['millWaterwheel', 1.3], ['villagerRockingChair', 0.6]]
    .map(([n, r]) => [window.__SCENE__.getObjectByName(n)?.getWorldPosition(new window.__THREE__.Vector3()), r])
    .filter(([p]) => p);
  const lattice = [];
  for (let j = 0; j < 96; j++)
    for (let i = 0; i < 96; i++) {
      const x = -8.8 + (i * 17.6) / 95;
      const z = -8.8 + (j * 17.6) / 95;
      lattice.push(moving.some(([p, r]) => Math.hypot(x - p.x, z - p.z) < r) ? 0 : +g.clearance(x, z).toFixed(4));
    }
  window.__LATTICE__ ??= [];
  window.__LATTICE__.push(lattice);
  return { bodies, spots: spots.length };
};

const windowStats = (page, t0, t1) =>
  page.evaluate(
    ({ t0, t1 }) => {
      const P = window.__HS__;
      const cbs = P.cbs.filter(([t]) => t >= t0 - 50 && t <= t1);
      const gaps = cbs.slice(1).map(([t], i) => t - cbs[i][0]);
      const draws = P.draws.filter((t) => t >= t0 - 50 && t <= t1);
      return {
        still: Math.max(0, ...draws.slice(1).map((t, i) => t - draws[i])),
        block: Math.max(0, ...P.longs.filter(([t]) => t >= t0 && t <= t1).map(([, d]) => d), ...cbs.map(([, d]) => d)),
        gap: Math.max(0, ...gaps),
        over33: gaps.filter((g) => g > 33).length,
        frames: cbs.length,
        loafs: P.loafs.filter(([t, d]) => t >= t0 && t <= t1 && d > 33).map(([, d, s]) => `${Math.round(d)}ms: ${s.join('; ')}`),
      };
    },
    { t0, t1 }
  );
const fmt = (st) => `still ${Math.round(st.still)} ms, block ${Math.round(st.block)} ms, gap ${Math.round(st.gap)} ms, >33 ms ${st.over33} of ${st.frames} frames`;

const { browser } = await launch();
const server = spawn('npx', ['vite', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((ok, fail) => {
  server.stdout.on('data', (d) => d.toString().includes('Local:') && ok());
  server.on('exit', (c) => fail(new Error(`vite exited ${c}`)));
});

const open = async (query) => {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  const P = { page, errors: [], logs: [], navs: 0 };
  page.on('pageerror', (e) => P.errors.push(`pageerror ${e.message}`));
  page.on('console', (m) => {
    const t = m.text();
    if (m.type() === 'error' || t.includes('compiled after')) P.errors.push(t);
    if (t.startsWith('[section]') || t.includes('[vite]')) P.logs.push([Date.now(), t]);
  });
  page.on('framenavigated', (f) => f === page.mainFrame() && P.navs++);
  await page.addInitScript(initScript);
  await page.goto(`http://localhost:${port}/?probe=1${query}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, null, { timeout: 240000 });
  await page.evaluate(wrapRender);
  await page.evaluate(watchSteps);
  await page.evaluate(() => window.__SET_NIGHT__(1));
  await page.waitForTimeout(4000);
  return P;
};

const waitLog = async (P, n0, re, label) => {
  for (const wall0 = Date.now(); ; ) {
    const hit = P.logs.slice(n0).find(([, t]) => re.test(t));
    if (hit) return hit;
    if (P.logs.slice(n0).some(([, t]) => t.includes('failed'))) throw new Error(`${label}: ${JSON.stringify(P.logs.slice(n0))}`);
    if (Date.now() - wall0 > 60000) throw new Error(`${label}: no [section] log in 60 s: ${JSON.stringify(P.logs.slice(n0))}`);
    await P.page.waitForTimeout(50);
  }
};

// One hot rebuild of the river section: write the file, wait for the switch and the new walk grid,
// then measure.
const hotRebuild = async (P, label, text, expect) => {
  const { page } = P;
  const navs0 = P.navs;
  await page.evaluate(markOld);
  await page.evaluate(uploadAll);
  const before = await page.evaluate(readRiver);
  const tq = await page.evaluate(() => performance.now());
  await page.waitForTimeout(1500);
  const quiet = await windowStats(page, tq, tq + 1500);
  const quietFlow = await page.evaluate(({ a, b }) => window.__flowStats(a, b), { a: tq, b: tq + 1500 });
  const slug = label.replace(/\W+/g, '_');
  await page.screenshot({ path: path.join(SHOTS, `${slug}_before.png`) });
  const n0 = P.logs.length;
  const t0 = await page.evaluate(() => {
    window.__STEPS__.max = 0;
    return performance.now();
  });
  fs.writeFileSync(FILE, text);
  await waitLog(P, n0, /river rebuilt/, label);
  await page.screenshot({ path: path.join(SHOTS, `${slug}_after.png`) });
  await waitLog(P, n0, /river: walk grid made again/, label);
  const [t1, t2] = await page.evaluate((t0) => {
    const L = window.__HS__.logs.filter(([t]) => t >= t0);
    return [L.find(([, x]) => x.includes('river rebuilt'))[0], L.find(([, x]) => x.includes('walk grid made again'))[0]];
  }, t0);
  await page.waitForTimeout(1000);
  const st = await windowStats(page, t0, t1);
  const wst = await windowStats(page, t1, t2 + 300);
  const flow = await page.evaluate(({ a, b }) => window.__flowStats(a, b), { a: t0, b: t1 + 100 });
  await page.evaluate(uploadAll);
  const after = await page.evaluate(readRiver);
  const spots1 = await page.evaluate(animalSpots);
  const grid = await page.evaluate(readGrid, spots1);
  const old = await page.evaluate(() => {
    const D = window.__OLD__;
    return { inScene: D.group.parent !== null, geos: D.geos, geosDisposed: D.geosDisposed, mats: D.mats, matsDisposed: D.matsDisposed };
  });
  console.log(`\n== ${label}: ${P.logs.slice(n0).map(([, t]) => t).join(' | ')}`);
  console.log(`   save to switch ${Math.round(t1 - t0)} ms, switch to walk grid ${Math.round(t2 - t1)} ms | programs ${before.programs} -> ${after.programs}`);
  console.log(`   switch: ${fmt(st)} | walk grid: ${fmt(wst)} | quiet: ${fmt(quiet)}`);
  for (const l of [...st.loafs, ...wst.loafs]) console.log(`   long frame ${l}`);
  check(`${label}: no navigation`, P.navs === navs0, { navs: P.navs - navs0 });
  check(`${label}: new root, old one out and freed`, after.uuid !== before.uuid && !old.inScene && old.geosDisposed === old.geos && old.matsDisposed === old.mats && after.index === before.index, { old, index: [before.index, after.index] });
  check(`${label}: GPU memory back`, after.memory.geometries === before.memory.geometries && after.memory.textures === before.memory.textures, { before: before.memory, after: after.memory, programs: [before.programs, after.programs] });
  const names = [...new Set([...Object.keys(before.meshes), ...Object.keys(after.meshes)])];
  if (expect.changed) {
    const diff = names.filter((n) => before.meshes[n] !== after.meshes[n]);
    check(`${label}: the edit shows (only ${expect.changed.join(', ')} changed)`, diff.join() === expect.changed.join(), { diff });
  } else {
    const diff = names.filter((n) => after.meshes[n] !== expect.load.meshes[n]);
    check(`${label}: every river mesh as at load`, diff.length === 0 && names.length === Object.keys(expect.load.meshes).length, { meshes: names.length, diff });
  }
  check(`${label}: the surface draws the shared water, front and back`, after.water, { water: after.water });
  // Both roots drew in the window; the clock never went back and skipped no more time than in the
  // quiet window; the spray moved no more in a draw than there (with a 20 % margin).
  check(
    `${label}: the water flows on, no jump at the switch`,
    flow.roots === 2 && flow.back === 0 && flow.clockStep <= quietFlow.clockStep + 0.005 && flow.sprayStep <= quietFlow.sprayStep * 1.2 + 1e-4 && flow.last > quietFlow.last,
    { flow, quiet: quietFlow }
  );
  const jump = await page.evaluate(() => window.__STEPS__.max);
  check(`${label}: a new walk grid reaches its users`, after.grid !== before.grid && (grid.spots === 0 || grid.bodies === grid.spots - 1) && jump < 0.05, { grid: [before.grid, after.grid], ...grid, jump: +jump.toFixed(3) });
  const row = { label, saveToSwitch: t1 - t0, switchToWalkGrid: t2 - t1, programs: after.programs - before.programs, still: st.still, block: st.block, gap: st.gap, over33: st.over33, walk: { still: wst.still, block: wst.block, gap: wst.gap, over33: wst.over33 }, quiet, flow };
  if (expect.stone) {
    const stop = await stoneStop(P, expect.stone);
    const want = stop.r - expect.stone0.r;
    const dd = stop.d - expect.stone0.d;
    check(`${label}: stone stop distance follows the collider (${want >= 0 ? '+' : ''}${(want * 100).toFixed(1)} cm)`, Math.abs(dd - want) < 0.01, { load: expect.stone0, now: stop, dd: +dd.toFixed(4) });
    row.stone = stop;
  }
  check(`${label}: no errors`, P.errors.length === 0, P.errors.slice(0, 5));
  return row;
};

// A save that must reload the page exactly once, and the page comes back.
const reloadOnce = async (P, label, file, text, restore) => {
  const navs1 = P.navs;
  const t0 = Date.now();
  fs.writeFileSync(file, text);
  try {
    await P.page.waitForEvent('framenavigated', { timeout: 30000 });
    await P.page.waitForFunction(() => window.__SCENE_READY__ === true, null, { timeout: 240000 });
    const ready = Date.now() - t0;
    await P.page.waitForTimeout(3000);
    check(`${label}: one full reload`, P.navs - navs1 === 1, { navs: P.navs - navs1, saveToReady: ready });
  } finally {
    fs.writeFileSync(file, restore);
  }
  // Restoring reloads again; wait for it, so the server is left serving the original.
  await P.page.waitForEvent('framenavigated', { timeout: 30000 }).catch(() => undefined);
  await P.page.waitForFunction(() => window.__SCENE_READY__ === true, null, { timeout: 240000 });
};

let exitCode = 0;
const rows = [];
try {
  for (const [scene, query] of [['classic', ''], ['train', '&scene=train&control=first']]) {
    const P = await open(query);
    await P.page.evaluate(`window.__flowStats = ${flowStats}; window.__stoneRadius = ${stoneRadius};`);
    const load = await P.page.evaluate(readRiver);
    console.log(`\n${scene}: river ${Object.keys(load.meshes).length} meshes, instances ${JSON.stringify(load.counts)}`);
    await P.page.evaluate(readGrid, await P.page.evaluate(animalSpots));
    let expect = {};
    if (scene === 'train') {
      const stone = await P.page.evaluate(pickStone, PLAYER_RADIUS);
      check('train: a bank stone to test at', Boolean(stone), stone);
      if (stone) expect = { stone, stone0: await stoneStop(P, stone) };
    }
    try {
      const grow = expect.stone ? stones(`idx === ${expect.stone.i} ? ${STONE_GROW} : 1`) : STONES;
      rows.push(await hotRebuild(P, `${scene} stone edit`, edit(original, ...grow), { ...expect, changed: ['riverbankStones'] }));
      rows.push(await hotRebuild(P, `${scene} comment edit`, edit(original, ...NOOP), { ...expect, load }));
    } finally {
      rows.push(await hotRebuild(P, `${scene} restore`, original, { ...expect, load }));
    }
    await reloadOnce(P, `${scene} wiring edit (load read)`, FILE, edit(original, ...WIRING), original);
    check(`${scene}: no errors after the reloads`, P.errors.length === 0, P.errors.slice(0, 5));
    await P.page.context().close();
  }
  fs.writeFileSync(path.join(ROOT, 'scratch/dev/hot_river.json'), JSON.stringify(rows, null, 1));
} catch (e) {
  console.error(e);
  exitCode = 1;
} finally {
  restoreFiles();
  await browser.close();
  server.kill();
}
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed || exitCode ? 1 : 0);
