// Hot rebuild of the vegetation section (docs/plan.md 13b, src/dev/hotSection.ts), real app on its
// own Vite dev server. Two pages: the classic scene (orbit, night) and the train scene (first-person
// walker, night). Steps per page:
//   1. visible edit (conifer trunks 46 % thicker: the scale, not the layout): no navigation; a new
//      `vegetation` root at the old one's place, the old one out with its own geometries and
//      materials disposed; GPU memory counts back; the edit shows (treeTrunks' hash changes, every
//      other vegetation mesh's hash stays); the plants still sway (the new materials' wind uniforms
//      are the shared ones, and they run); a new walk grid reaches its users; no errors, no late
//      programs. Train only: the walker stands in grass it parted: the parted plants stay parted
//      through the switch (no spring-up); a walk on parts new plants (the new springs run); the
//      walker's stop distance at a conifer trunk grows by the trunk collider's new radius (the
//      colliders follow); the foliage sensor indexes as many plants.
//   2. comment-only edit: every vegetation mesh's hash equals the load's (the layout does not move).
//   3. the file back: every hash as at load (train: the trunk stop distance as at load).
//   4. load-read edit (the wiring, buildVegetationAsync): exactly one reload, which comes back.
// Frame numbers, as hot_architecture.mjs: "switch" = from the save to the commit's log (two frames
//   after the switch); "walk grid" = from that log to 300 ms after the new walk grid.
//   still = longest time between two screen draws; block = longest main-thread block (long tasks,
//   rAF callbacks); gap = longest time between two rAF callbacks; quiet = 1.5 s before the save.
// The file is backed up to scratch/dev/vegetation.backup.ts and restored even on failure.
// Use: node scratch/dev/hot_vegetation.mjs [port=5292]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, launch } from '../perf/lib.mjs';

const port = Number(process.argv[2] ?? 5292);
const FILE = path.join(ROOT, 'src/scene/vegetation.ts');
const original = fs.readFileSync(FILE, 'utf8');
fs.writeFileSync(path.join(ROOT, 'scratch/dev/vegetation.backup.ts'), original);
const restoreFiles = () => {
  if (fs.readFileSync(FILE, 'utf8') !== original) fs.writeFileSync(FILE, original);
};

const edit = (text, from, to) => {
  if (!text.includes(from)) throw new Error(`edit target not found: ${from}`);
  return text.replace(from, to);
};
const TRUNK = ['dummy.scale.set(r * 0.82, h * 0.93, r * 0.82);', 'dummy.scale.set(r * 1.2, h * 0.93, r * 1.2);'];
const NOOP = ['dummy.scale.set(r * 0.82, h * 0.93, r * 0.82);', 'dummy.scale.set(r * 0.82, h * 0.93, r * 0.82); // a comment'];
// A code change (Vite's transform drops comments, so a comment in the wiring rebuilds in place).
const WIRING = ['  for (; !r.done; r = steps.next()) await yieldFrame();', '  while (!r.done) {\n    await yieldFrame();\n    r = steps.next();\n  }'];
for (const [f] of [TRUNK, WIRING]) if (!original.includes(f)) throw new Error(`edit target not found: ${f}`);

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

// Screen draws: the composer's last pass renders with no target.
const wrapRender = () => {
  const P = window.__HS__;
  const r = window.__RENDERER__;
  const render = r.render;
  r.render = function (...a) {
    if (r.getRenderTarget() === null) P.draws.push(performance.now());
    return render.apply(this, a);
  };
};

// The section as the page has it: identity, place, a hash per mesh (geometry, instances, instance
// colours, world matrix), the wind uniform its materials use, GPU counts, the walk grid in use.
const readVeg = () => {
  const s = window.__SCENE__;
  const g = s.getObjectByName('vegetation');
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
  let wind = null;
  let windOk = true;
  g.traverse((o) => {
    if (!o.isMesh) return;
    const geo = o.geometry;
    const parts = [geo.attributes.position.array, new Float32Array(o.matrixWorld.elements)];
    if (geo.index) parts.push(geo.index.array);
    if (o.isInstancedMesh) parts.push(o.instanceMatrix.array);
    if (o.instanceColor) parts.push(o.instanceColor.array);
    meshes[o.name] = hash(...parts);
    counts[o.name] = o.count ?? 1;
    const u = r.properties.get(o.material).uniforms?.uWindTime;
    if (o.material.userData.windPush) {
      if (!u) windOk = false;
      else if (wind === null) wind = u;
      else if (u !== wind) windOk = false;
    }
  });
  window.__WIND__ ??= wind;
  window.__GRIDS__ ??= new Map();
  const grid = window.__ANIMALS__.walkGrid;
  if (!window.__GRIDS__.has(grid)) window.__GRIDS__.set(grid, window.__GRIDS__.size);
  return {
    uuid: g.uuid,
    index: s.children.indexOf(g),
    meshes,
    counts,
    // Every swaying material uses the load's wind uniform object (the one the page animates).
    windShared: windOk && wind !== null && wind === window.__WIND__,
    windTime: wind?.value ?? null,
    programs: r.info.programs.length,
    memory: { ...r.info.memory },
    grid: window.__GRIDS__.get(grid),
  };
};

// Marks every geometry and material that only the live section draws, to count their dispose events.
const markOld = () => {
  const s = window.__SCENE__;
  const g = s.getObjectByName('vegetation');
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

// Train: a grass tuft the walker can stand on, and a conifer trunk it can walk into head-on.
const pickSpots = () => {
  const THREE = window.__THREE__;
  const fp = window.__FP__;
  const g = window.__SCENE__.getObjectByName('vegetation');
  const home = fp.getState();
  const m = new THREE.Matrix4();
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const sc = new THREE.Vector3();
  const settle = (x, y, z, yaw = 0) => {
    fp.setPose(x, y, z, yaw, 0);
    for (let i = 0; i < 40; i++) fp.stepInput(1 / 60, {});
    return fp.getState();
  };
  // Grass: on the ground, dry, with a few metres of clear walk behind it.
  const grass = g.getObjectByName('grassTufts');
  let tuft = null;
  for (let i = 0; i < grass.count && !tuft; i += 7) {
    grass.getMatrixAt(i, m);
    p.setFromMatrixPosition(m);
    const s = settle(p.x - 1.2, p.y + 0.3, p.z, -Math.PI / 2);
    if (!s.grounded || Math.abs(s.y - p.y) > 0.25 || s.water?.inWater) continue;
    for (let k = 0; k < 45; k++) fp.stepInput(1 / 60, { forward: 1 });
    const e = fp.getState();
    if (Math.hypot(e.x - p.x, e.z - p.z) < 0.35 && e.grounded) tuft = { x: p.x - 1.2, y: p.y + 0.3, z: p.z };
  }
  // Trunk: walking 1.5 s at it from 1.2 m stops short of its axis (nothing else in the way).
  const trunks = g.getObjectByName('treeTrunks');
  let trunk = null;
  for (let i = 0; i < trunks.count && !trunk; i++) {
    trunks.getMatrixAt(i, m);
    m.decompose(p, q, sc);
    for (let a = 0; a < 8 && !trunk; a++) {
      const ang = (a / 8) * Math.PI * 2;
      const sx = p.x + Math.cos(ang) * 1.2;
      const sz = p.z + Math.sin(ang) * 1.2;
      const s = settle(sx, p.y + 1.5, sz);
      if (!s.grounded || s.water?.inWater) continue;
      // three's first-person yaw: forward is (-sin yaw, -cos yaw).
      const yaw = Math.atan2(-(p.x - sx), -(p.z - sz));
      fp.setPose(s.x, s.y, s.z, yaw, 0);
      for (let k = 0; k < 90; k++) fp.stepInput(1 / 60, { forward: 1 });
      const e = fp.getState();
      const d = Math.hypot(e.x - p.x, e.z - p.z);
      if (d > 0.15 && d < 0.6) trunk = { i, x: sx, y: s.y, z: sz, yaw, tx: p.x, tz: p.z };
    }
  }
  fp.setPose(home.x, home.y, home.z, home.yaw, home.pitch);
  return { tuft, trunk };
};

// The walker's stop distance at the picked trunk (the least of 3 walks: the train, collided live,
// can pass between the walker and the trunk), and the trunk collider radius its scale gives.
const trunkStop = async (P, t) => {
  const walks = [];
  for (let k = 0; k < 3; k++) {
    walks.push(await P.page.evaluate(trunkWalk, t));
    await P.page.waitForTimeout(700);
  }
  const best = walks.reduce((a, b) => (b.d < a.d ? b : a));
  return { ...best, walks: walks.map((w) => w.d) };
};
const trunkWalk = (t) => {
  const THREE = window.__THREE__;
  const fp = window.__FP__;
  const home = fp.getState();
  fp.setPose(t.x, t.y, t.z, t.yaw, 0);
  for (let k = 0; k < 90; k++) fp.stepInput(1 / 60, { forward: 1 });
  const e = fp.getState();
  const trunks = window.__SCENE__.getObjectByName('vegetation').getObjectByName('treeTrunks');
  const m = new THREE.Matrix4();
  trunks.getMatrixAt(t.i, m);
  const sc = new THREE.Vector3();
  m.decompose(new THREE.Vector3(), new THREE.Quaternion(), sc);
  fp.setPose(home.x, home.y, home.z, home.yaw, home.pitch);
  return { d: +Math.hypot(e.x - t.tx, e.z - t.tz).toFixed(4), r: +Math.max(0.06, Math.min(0.24, Math.max(sc.x, sc.z) * 0.11)).toFixed(4) };
};

// The walker walks into the grass and stands: it holds the plants there parted.
const standInGrass = (t) => {
  const fp = window.__FP__;
  fp.setPose(t.x, t.y, t.z, -Math.PI / 2, 0);
  for (let k = 0; k < 45; k++) fp.stepInput(1 / 60, { forward: 1 });
};

// Every frame: the parted grass (sum of |tilt| of the live grassTufts mesh), lowest since reset.
const watchParted = () => {
  const W = (window.__PARTED__ = { min: Infinity, last: 0 });
  const tick = () => {
    const grass = window.__SCENE__.getObjectByName('vegetation')?.getObjectByName('grassTufts');
    const a = grass?.geometry.getAttribute('aPushTilt')?.array;
    let sum = 0;
    if (a) for (let i = 0; i < grass.count * 3; i += 3) sum += Math.hypot(a[i], a[i + 1]);
    W.last = sum;
    W.min = Math.min(W.min, sum);
    requestAnimationFrame(tick);
  };
  tick();
};

// The walker turns and walks back along its way in: the plants there are at rest again and part
// (the new springs run), on every plant mesh of the section.
const walkOn = () => {
  const fp = window.__FP__;
  const tilts = [];
  window.__SCENE__.getObjectByName('vegetation').traverse((o) => {
    const a = o.geometry?.getAttribute('aPushTilt')?.array;
    if (a) tilts.push([a, o.count]);
  });
  const rest = tilts.map(([a, n]) => {
    const r = [];
    for (let i = 0; i < n; i++) if (Math.hypot(a[i * 3], a[i * 3 + 1]) < 1e-4) r.push(i);
    return r;
  });
  const s = fp.getState();
  fp.setPose(s.x, s.y, s.z, Math.PI / 2, 0);
  for (let k = 0; k < 50; k++) fp.stepInput(1 / 60, { forward: 1 });
  return tilts.reduce((n, [a], j) => n + rest[j].filter((i) => Math.hypot(a[i * 3], a[i * 3 + 1]) > 0.02).length, 0);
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

// One hot rebuild of the vegetation section: write the file, wait for the switch and the new walk
// grid, then measure.
const hotRebuild = async (P, label, text, expect) => {
  const { page } = P;
  const navs0 = P.navs;
  await page.evaluate(markOld);
  if (expect.spots?.tuft) {
    await page.evaluate(standInGrass, expect.spots.tuft);
    await page.waitForTimeout(1000);
  }
  const before = await page.evaluate(readVeg);
  const tq = await page.evaluate(() => performance.now());
  await page.waitForTimeout(1500);
  const quiet = await windowStats(page, tq, tq + 1500);
  const n0 = P.logs.length;
  const t0 = await page.evaluate(() => {
    window.__STEPS__.max = 0;
    if (window.__PARTED__) {
      window.__PARTED__.before = window.__PARTED__.last;
      window.__PARTED__.min = Infinity;
    }
    return performance.now();
  });
  fs.writeFileSync(FILE, text);
  await waitLog(P, n0, /vegetation rebuilt/, label);
  await waitLog(P, n0, /vegetation: walk grid made again/, label);
  const [t1, t2] = await page.evaluate((t0) => {
    const L = window.__HS__.logs.filter(([t]) => t >= t0);
    return [L.find(([, x]) => x.includes('vegetation rebuilt'))[0], L.find(([, x]) => x.includes('walk grid made again'))[0]];
  }, t0);
  await page.waitForTimeout(1000);
  const st = await windowStats(page, t0, t1);
  const wst = await windowStats(page, t1, t2 + 300);
  const after = await page.evaluate(readVeg);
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
    check(`${label}: every vegetation mesh as at load`, diff.length === 0 && names.length === Object.keys(expect.load.meshes).length, { meshes: names.length, diff });
  }
  check(`${label}: the plants sway (shared wind uniform, running)`, after.windShared && after.windTime > before.windTime, { shared: after.windShared, time: [before.windTime, after.windTime] });
  const jump = await page.evaluate(() => window.__STEPS__.max);
  check(`${label}: a new walk grid reaches its users`, after.grid !== before.grid && (grid.spots === 0 || grid.bodies === grid.spots - 1) && jump < 0.05, { grid: [before.grid, after.grid], ...grid, jump: +jump.toFixed(3) });
  const row = { label, saveToSwitch: t1 - t0, switchToWalkGrid: t2 - t1, programs: after.programs - before.programs, still: st.still, block: st.block, gap: st.gap, over33: st.over33, walk: { still: wst.still, block: wst.block, gap: wst.gap, over33: wst.over33 }, quiet };
  if (expect.spots?.tuft) {
    const parted = await page.evaluate(() => window.__PARTED__);
    check(`${label}: parted grass stays parted through the switch`, parted.before > 0.5 && parted.min > parted.before * 0.9, { before: +parted.before.toFixed(3), min: +parted.min.toFixed(3) });
    const fresh = await page.evaluate(walkOn);
    check(`${label}: a walk on parts new grass (the springs follow)`, fresh > 0, { newlyParted: fresh });
    const fs0 = await page.evaluate(() => window.__FP__.getState().foliageIndexed);
    check(`${label}: the foliage sensor indexes the plants`, fs0 === expect.sensor, { indexed: fs0, load: expect.sensor });
  }
  if (expect.spots?.trunk) {
    const stop = await trunkStop(P, expect.spots.trunk);
    const want = stop.r - expect.trunk0.r;
    const dd = stop.d - expect.trunk0.d;
    check(`${label}: trunk stop distance follows the collider (${want >= 0 ? '+' : ''}${(want * 100).toFixed(1)} cm)`, Math.abs(dd - want) < 0.01, { load: expect.trunk0, now: stop, dd: +dd.toFixed(4) });
    row.trunk = stop;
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
    const load = await P.page.evaluate(readVeg);
    console.log(`\n${scene}: vegetation ${Object.keys(load.meshes).length} meshes, instances ${JSON.stringify(load.counts)}`);
    await P.page.evaluate(readGrid, await P.page.evaluate(animalSpots));
    const first = scene === 'train';
    const spots = first ? await P.page.evaluate(pickSpots) : null;
    let expect = {};
    if (first) {
      check('train: a grass tuft and a trunk to test at', Boolean(spots.tuft && spots.trunk), spots);
      await P.page.evaluate(watchParted);
      const trunk0 = await trunkStop(P, spots.trunk);
      const sensor = await P.page.evaluate(() => window.__FP__.getState().foliageIndexed);
      expect = { spots, trunk0, sensor };
    }
    try {
      rows.push(await hotRebuild(P, `${scene} trunk edit`, edit(original, ...TRUNK), { ...expect, changed: ['treeTrunks'] }));
      rows.push(await hotRebuild(P, `${scene} comment edit`, edit(original, ...NOOP), { ...expect, load }));
    } finally {
      rows.push(await hotRebuild(P, `${scene} restore`, original, { ...expect, load }));
    }
    await reloadOnce(P, `${scene} wiring edit (load read)`, FILE, edit(original, ...WIRING), original);
    check(`${scene}: no errors after the reloads`, P.errors.length === 0, P.errors.slice(0, 5));
    await P.page.context().close();
  }
  fs.writeFileSync(path.join(ROOT, 'scratch/dev/hot_vegetation.json'), JSON.stringify(rows, null, 1));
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
