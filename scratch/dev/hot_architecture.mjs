// Hot rebuild of the architecture section (docs/plan.md 13b, src/dev/hotSection.ts), real app on its
// own Vite dev server. Two pages: the classic scene (orbit, night) and the train scene (first-person
// walker, night). Steps per page:
//   classic  1. cottage edit (the ridge beam 2 cm deeper): no navigation; a new `architecture` root at
//               the old one's place, the old one out with its own geometries and materials disposed;
//               GPU memory counts back; the edit shows (the root's mesh hash changes); the window
//               glow keeps the night; a new walk grid reaches the sheep and the farmyard (the new
//               grid has their bodies; no animal jumps); no errors, no late programs.
//            2. bridge edit (the deck 4 cm higher): as 1, and the walk grid follows.
//            3. no-op edit (a comment): the root's mesh hash equals the one at load, and the new
//               walk grid equals the load's (clearance on a 96 x 96 lattice).
//            4. the file back: the hash as at load.
//            5. load-read edit (a mill splash): exactly one reload, which comes back.
//   train    1. bridge edit: the walker's floor on the bridge deck +4 cm (the colliders follow).
//            2. a trainTrack.ts edit after the architecture rebuild: the track still rebuilds.
//            3. the files back: the floor as at load; the track rebuilds once more.
//            4. kept-code edit (the code that calls the kept builders): exactly one reload.
// Frame numbers, as hot_section.mjs: "switch" = from the save to the commit's log (two frames after
//   the switch); "walk grid" = from that log to 300 ms after the new walk grid.
//   still = longest time between two screen draws; block = longest main-thread block (long tasks,
//   rAF callbacks); gap = longest time between two rAF callbacks; quiet = 1.5 s before the save.
// The files are backed up to scratch/dev/*.backup.ts and restored even on failure.
// Use: node scratch/dev/hot_architecture.mjs [port=5291]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, launch } from '../perf/lib.mjs';

const port = Number(process.argv[2] ?? 5291);
const FILE = path.join(ROOT, 'src/scene/architecture.ts');
const TRACK = path.join(ROOT, 'src/scene/trainTrack.ts');
const original = fs.readFileSync(FILE, 'utf8');
const trackOriginal = fs.readFileSync(TRACK, 'utf8');
fs.writeFileSync(path.join(ROOT, 'scratch/dev/architecture.backup.ts'), original);
fs.writeFileSync(path.join(ROOT, 'scratch/dev/trainTrack.backup.ts'), trackOriginal);
const restoreFiles = () => {
  if (fs.readFileSync(FILE, 'utf8') !== original) fs.writeFileSync(FILE, original);
  if (fs.readFileSync(TRACK, 'utf8') !== trackOriginal) fs.writeFileSync(TRACK, trackOriginal);
};

const edit = (text, from, to) => {
  if (!text.includes(from)) throw new Error(`edit target not found: ${from}`);
  return text.replace(from, to);
};
const COTTAGE = ['new THREE.BoxGeometry(ridgeBeamLen, 0.070, 0.074)', 'new THREE.BoxGeometry(ridgeBeamLen, 0.070, 0.094)'];
const BRIDGE = ['const deckBase = 0.22;', 'const deckBase = 0.26;'];
const NOOP = ['const deckBase = 0.22;', 'const deckBase = 0.22; // a comment'];
const SPLASH = ['particles.addSplash(hitRear.x, hitRear.y, hitRear.z, 0.16,', 'particles.addSplash(hitRear.x, hitRear.y, hitRear.z, 0.17,'];
const KEPT = ['      seedBase: 733,', '      seedBase: 734,'];
const TRESTLE = ['pushStrutMatrix(timberStrutMatrices, capL, capR, 0.078, 0.092);', 'pushStrutMatrix(timberStrutMatrices, capL, capR, 0.078, 0.118);'];
for (const [f] of [COTTAGE, BRIDGE, SPLASH, KEPT]) if (!original.includes(f)) throw new Error(`edit target not found: ${f}`);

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

// The section as the page has it: identity, place, a hash of every mesh's geometry, instances and
// world matrix, the night of the window glow, GPU counts, and the walk grid in use.
const readArch = () => {
  const s = window.__SCENE__;
  const g = s.getObjectByName('architecture');
  const r = window.__RENDERER__;
  let x = 2166136261 >>> 0;
  const h = (a) => {
    const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    for (let i = 0; i < u.length; i++) x = Math.imul(x ^ u[i], 16777619) >>> 0;
  };
  g.updateMatrixWorld(true);
  let meshes = 0;
  let night = null;
  // The waterwheel turns: its meshes count by their local matrix.
  const wheel = g.getObjectByName('millWaterwheel');
  const inWheel = (o) => {
    for (let p = o; p; p = p.parent) if (p === wheel) return true;
    return false;
  };
  g.traverse((o) => {
    if (!o.isMesh) return;
    meshes++;
    h(o.geometry.attributes.position.array);
    if (o.geometry.index) h(o.geometry.index.array);
    if (o.isInstancedMesh) h(o.instanceMatrix.array);
    h(new Float32Array((inWheel(o) && o !== wheel ? o.matrix : o.matrixWorld).elements));
    const u = o.material?.uniforms?.uNight;
    if (u && o.name === 'cottageWindowGlass') night = u.value;
  });
  window.__GRIDS__ ??= new Map();
  const grid = window.__ANIMALS__.walkGrid;
  if (!window.__GRIDS__.has(grid)) window.__GRIDS__.set(grid, window.__GRIDS__.size);
  return {
    uuid: g.uuid,
    index: s.children.indexOf(g),
    hash: `${meshes}:${x.toString(16)}`,
    night,
    programs: r.info.programs.length,
    memory: { ...r.info.memory },
    grid: window.__GRIDS__.get(grid),
  };
};

// Marks every geometry and material that only the live section draws, to count their dispose events.
const markOld = () => {
  const s = window.__SCENE__;
  const g = s.getObjectByName('architecture');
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

// The walker's floor at 3 points on the bridge deck (all in one task; the walker goes back).
const bridgeFloor = () => {
  const fp = window.__FP__;
  const THREE = window.__THREE__;
  const b = window.__SCENE__.getObjectByName('bridge');
  b.updateMatrixWorld(true);
  const home = fp.getState();
  const out = [];
  for (const lx of [-0.6, 0, 0.6]) {
    const p = b.localToWorld(new THREE.Vector3(lx, 1.2, 0));
    fp.setPose(p.x, p.y, p.z);
    for (let i = 0; i < 80; i++) fp.stepInput(1 / 60, {});
    const s = fp.getState();
    out.push({ lx, y: +s.y.toFixed(4), grounded: s.grounded });
  }
  fp.setPose(home.x, home.y, home.z, home.yaw, home.pitch);
  return out;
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

// One hot rebuild of the architecture section: write the file, wait for the switch and the new walk
// grid, then measure.
const hotRebuild = async (P, label, text, expect) => {
  const { page } = P;
  const navs0 = P.navs;
  await page.evaluate(markOld);
  const floor0 = expect.floor !== undefined ? await page.evaluate(bridgeFloor) : null;
  const before = await page.evaluate(readArch);
  const tq = await page.evaluate(() => performance.now());
  await page.waitForTimeout(1500);
  const quiet = await windowStats(page, tq, tq + 1500);
  const n0 = P.logs.length;
  const t0 = await page.evaluate(() => {
    window.__STEPS__.max = 0;
    return performance.now();
  });
  fs.writeFileSync(FILE, text);
  await waitLog(P, n0, /architecture rebuilt/, label);
  await waitLog(P, n0, /architecture: walk grid made again/, label);
  const [t1, t2] = await page.evaluate((t0) => {
    const L = window.__HS__.logs.filter(([t]) => t >= t0);
    return [L.find(([, x]) => x.includes('architecture rebuilt'))[0], L.find(([, x]) => x.includes('walk grid made again'))[0]];
  }, t0);
  await page.waitForTimeout(1000);
  // The switch: from the save to the commit's log, two frames after the switch.
  const st = await windowStats(page, t0, t1);
  const wst = await windowStats(page, t1, t2 + 300);
  const after = await page.evaluate(readArch);
  const spots1 = await page.evaluate(animalSpots);
  const grid = await page.evaluate(readGrid, spots1);
  const floor1 = expect.floor !== undefined ? await page.evaluate(bridgeFloor) : null;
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
  if (expect.hash === 'changed') check(`${label}: the edit shows`, after.hash !== before.hash, { before: before.hash, after: after.hash });
  else check(`${label}: meshes as at load`, after.hash === expect.hash, { load: expect.hash, after: after.hash });
  if (before.night !== null) check(`${label}: window glow keeps the night`, after.night === before.night && before.night === 1, { before: before.night, after: after.night });
  const jump = await page.evaluate(() => window.__STEPS__.max);
  check(`${label}: a new walk grid reaches its users`, after.grid !== before.grid && (grid.spots === 0 || grid.bodies === grid.spots - 1) && jump < 0.05, { grid: [before.grid, after.grid], ...grid, jump: +jump.toFixed(3) });
  if (floor1) {
    const dy = floor1.map((f, i) => +(f.y - floor0[i].y).toFixed(4));
    check(`${label}: walker's floor on the bridge ${expect.floor >= 0 ? '+' : ''}${expect.floor * 100} cm`, dy.every((d) => Math.abs(d - expect.floor) < 0.006) && floor1.every((f) => f.grounded), { dy, floor: floor1 });
  }
  check(`${label}: no errors`, P.errors.length === 0, P.errors.slice(0, 5));
  return { label, saveToSwitch: t1 - t0, switchToWalkGrid: t2 - t1, programs: after.programs - before.programs, still: st.still, block: st.block, gap: st.gap, over33: st.over33, walk: { still: wst.still, block: wst.block, gap: wst.gap, over33: wst.over33 }, quiet, hash: after.hash };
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
  // ---- classic, orbit ----
  {
    const P = await open('');
    const load = await P.page.evaluate(readArch);
    await P.page.evaluate(readGrid, await P.page.evaluate(animalSpots));
    const cottage = edit(original, ...COTTAGE);
    try {
      rows.push(await hotRebuild(P, 'classic cottage edit', cottage, { hash: 'changed' }));
      rows.push(await hotRebuild(P, 'classic bridge edit', edit(cottage, ...BRIDGE), { hash: 'changed' }));
      rows.push(await hotRebuild(P, 'classic no-op edit', edit(original, ...NOOP), { hash: load.hash }));
      const same = await P.page.evaluate(() => {
        const L = window.__LATTICE__;
        const a = L[0];
        const b = L[L.length - 1];
        const diff = [];
        for (let i = 0; i < a.length; i++)
          if (Math.abs(a[i] - b[i]) > 1e-3) diff.push({ x: +(-8.8 + ((i % 96) * 17.6) / 95).toFixed(2), z: +(-8.8 + (Math.floor(i / 96) * 17.6) / 95).toFixed(2), load: a[i], now: b[i] });
        return { cells: a.length, diff };
      });
      check('classic no-op edit: walk grid as at load', same.diff.length === 0, same);
    } finally {
      rows.push(await hotRebuild(P, 'classic restore', original, { hash: load.hash }));
    }
    await reloadOnce(P, 'classic splash edit (load read)', FILE, edit(original, ...SPLASH), original);
    check('classic: no errors after the reloads', P.errors.length === 0, P.errors.slice(0, 5));
    await P.page.context().close();
  }

  // ---- train, first person ----
  {
    const P = await open('&scene=train&control=first');
    const load = await P.page.evaluate(readArch);
    try {
      rows.push(await hotRebuild(P, 'train bridge edit', edit(original, ...BRIDGE), { hash: 'changed', floor: 0.04 }));
      // The track's section after an architecture rebuild.
      const trackUuid = () => P.page.evaluate(() => window.__SCENE__.getObjectByName('trainRailwaySystem').uuid);
      for (const [label, text] of [['train track edit after an architecture rebuild', edit(trackOriginal, ...TRESTLE)], ['train track back', trackOriginal]]) {
        const u0 = await trackUuid();
        const n0 = P.logs.length;
        const navs0 = P.navs;
        fs.writeFileSync(TRACK, text);
        await waitLog(P, n0, /trainTrack rebuilt/, label);
        await P.page.waitForTimeout(800);
        const u1 = await trackUuid();
        check(`${label}: the track rebuilds`, u1 !== u0 && P.navs === navs0 && P.errors.length === 0, { navs: P.navs - navs0, errors: P.errors.slice(0, 3) });
      }
    } finally {
      fs.writeFileSync(TRACK, trackOriginal);
      rows.push(await hotRebuild(P, 'train restore', original, { hash: load.hash, floor: -0.04 }));
    }
    await reloadOnce(P, 'train kept-code edit', FILE, edit(original, ...KEPT), original);
    check('train: no errors after the reloads', P.errors.length === 0, P.errors.slice(0, 5));
    await P.page.context().close();
  }
  fs.writeFileSync(path.join(ROOT, 'scratch/dev/hot_architecture.json'), JSON.stringify(rows, null, 1));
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
