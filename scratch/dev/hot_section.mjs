// Hot rebuild of the train track section (docs/plan.md 13b, src/dev/hotSection.ts), real app on its
// own Vite dev server, train scene, first-person walker. Steps:
//   1. trestle edit: one cap-beam size in src/scene/trainTrack.ts. Asserts: no page navigation; the
//      track group is a new object, the old one is out of the scene with its own geometries and
//      materials disposed, GPU memory counts back where they were; the edit shows (the timber
//      instance matrices changed); the night glow is the old section's (the run is at night); the walker's floor at deck points equals the floor before, and a
//      walk along the deck stays on it; the train keeps running; no errors and no late programs.
//      Frame numbers in the window from the save to 300 ms after the switch:
//        still = longest time between two screen draws; block = longest main-thread block (long tasks,
//        rAF callbacks); gap = longest time between two rAF callbacks. "quiet" = the same window
//        length before the save.
//   2. a deck edit (the guard timbers 4 cm higher): the walker's floor on a guard timber rises 4 cm
//      (within 6 mm: on the grade at the cove the footprint's highest point is 3.55 cm up),
//      so the colliders follow the new geometry; the floor between the rails stays.
//   3. a shader edit (the rail's GLSL): the rails draw with a new program that has the edit.
//   4. the file back: floors and the rail program as at the start.
//   5. a curve edit (one point of MASTER_TRACK_PTS): exactly one full reload, which comes back.
//      Its edit-to-ready time is what a save to this file cost before 13b.
// A second page (orbit) checks the outline hulls (look/outline.ts): an effect with hulls on, then
// off, a trestle edit, the effect on again: the new track's meshes get hulls (the kept set of the
// old meshes is made again). With hulls on, a trestle edit reloads once (a rebuilt section would
// have none).
// The file is backed up to scratch/dev/trainTrack.backup.ts and restored even on failure.
// Use: node scratch/dev/hot_section.mjs [port=5297]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, launch } from '../perf/lib.mjs';

const port = Number(process.argv[2] ?? 5297);
const FILE = path.join(ROOT, 'src/scene/trainTrack.ts');
const BACKUP = path.join(ROOT, 'scratch/dev/trainTrack.backup.ts');
const original = fs.readFileSync(FILE, 'utf8');
fs.writeFileSync(BACKUP, original);

const TRESTLE_FROM = 'pushStrutMatrix(timberStrutMatrices, capL, capR, 0.078, 0.092);';
const TRESTLE_TO = 'pushStrutMatrix(timberStrutMatrices, capL, capR, 0.078, 0.118);';
const GUARD_FROM = /0\.044, 0\.022, 0\.056\)/g;
const GUARD_TO = '0.044, 0.022, 0.096)';
const SHADER_FROM = 'float run = smoothstep(0.985, 0.997, normalize(vRailN).y);';
const SHADER_TO = 'float run = smoothstep(0.980, 0.997, normalize(vRailN).y);';
const CURVE_FROM = '[-0.58, 1.52,  5.22], // 19';
const CURVE_TO = '[-0.58, 1.53,  5.22], // 19';
for (const s of [TRESTLE_FROM, SHADER_FROM, CURVE_FROM]) if (!original.includes(s)) throw new Error(`edit target not found: ${s}`);

const results = [];
const check = (name, ok, detail) => {
  results.push(ok);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}  ${JSON.stringify(detail)}`);
};

// Before the page's scripts: rAF callback times, long tasks, long animation frames.
const initScript = () => {
  const P = (window.__HS__ = { cbs: [], longs: [], loafs: [], draws: [], logs: [] });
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

// Deck points on the foreground river trestle and the far-right cove (curve points 16-20), and the
// track direction there, read from the live train's curve.
const DECK_US = [0.555, 0.6, 0.64, 0.68, 0.72];

// The walker's floor at each deck point and a 1 s walk along the deck from the first; all in one
// task, and the walker goes back where it was, so no frame shows it on the track (the train stops
// for a walker in front of it).
const probeDeck = (us) => {
  const fp = window.__FP__;
  const THREE = window.__THREE__;
  const group = window.__SCENE__.getObjectByName('trainRailwaySystem');
  void group;
  const train = window.__SCENE__.getObjectByName('steamTrain');
  const line = train.userData.drive.line;
  const at = (u) => {
    const i = Math.floor(u * (line.x.length - 1));
    return new THREE.Vector3(line.x[i], line.y[i], line.z[i]);
  };
  const home = fp.getState();
  const floorAt = (x, y, z) => {
    fp.setPose(x, y + 0.16, z);
    for (let i = 0; i < 20; i++) fp.stepInput(1 / 60, {});
    return fp.getState();
  };
  const floors = [];
  for (const u of us) {
    const p = at(u);
    const s = floorAt(p.x, p.y, p.z);
    // On the guard timber: 0.268 m to the right of the track centre.
    const q = at(u + 0.002);
    const rx = -(q.z - p.z);
    const rz = q.x - p.x;
    const rl = Math.hypot(rx, rz);
    const g = floorAt(p.x + (rx / rl) * 0.268, p.y, p.z + (rz / rl) * 0.268);
    floors.push({ u, curveY: +p.y.toFixed(3), y: s.y, grounded: s.grounded, guardY: g.y });
  }
  // A walk along the deck: facing the track direction, forward for 1 s.
  const a = at(us[0]);
  const b = at(us[0] + 0.004);
  const yaw = Math.atan2(-(b.x - a.x), -(b.z - a.z));
  fp.setPose(a.x, a.y + 0.12, a.z, yaw, 0);
  for (let i = 0; i < 20; i++) fp.stepInput(1 / 60, {});
  const s0 = fp.getState();
  let minY = Infinity;
  let ungrounded = 0;
  for (let i = 0; i < 60; i++) {
    fp.stepInput(1 / 60, { forward: 1 });
    const s = fp.getState();
    minY = Math.min(minY, s.y);
    if (!s.grounded) ungrounded++;
  }
  const s1 = fp.getState();
  fp.setPose(home.x, home.y, home.z, home.yaw, home.pitch);
  return { floors, walk: { from: [s0.x, s0.y, s0.z], to: [s1.x, s1.y, s1.z], dist: Math.hypot(s1.x - s0.x, s1.z - s0.z), minY, startY: s0.y, ungrounded } };
};

const readTrack = () => {
  const s = window.__SCENE__;
  const g = s.getObjectByName('trainRailwaySystem');
  const timber = g.getObjectByName('railwayTimberTrestles');
  let sum = 0;
  for (let i = 0; i < timber.instanceMatrix.array.length; i++) sum += timber.instanceMatrix.array[i] * ((i % 7) + 1);
  const train = s.getObjectByName('steamTrain');
  const r = window.__RENDERER__;
  const rails = g.getObjectByName('unifiedTrackRails');
  const prog = r.properties.get(rails.material).currentProgram;
  const gl = r.getContext();
  const railSource = gl.getAttachedShaders(prog.program).map((x) => gl.getShaderSource(x)).join('\n');
  // Night glow: the new section takes the night the old one had (setNight in the switch task).
  const glow = [];
  g.traverse((o) => {
    for (const m of [o.material ?? []].flat()) if (m.emissiveIntensity > 0) glow.push(+m.emissiveIntensity.toFixed(4));
  });
  return {
    glow: glow.sort((a, b) => a - b).join(','),
    railProgram: prog.id,
    railRun: /smoothstep\(([0-9.]+), 0\.997, normalize\(vRailN\)\.y\)/.exec(railSource)?.[1] ?? null,
    uuid: g.uuid,
    timberSum: sum,
    sNose: train.userData.drive.sNose,
    speed: train.userData.drive.speed,
    programs: r.info.programs.length,
    memory: { ...r.info.memory },
    children: s.children.indexOf(g),
  };
};

// Marks every geometry and material of the live track group, to count their dispose events later.
const markOld = () => {
  const g = window.__SCENE__.getObjectByName('trainRailwaySystem');
  const geos = new Set();
  const mats = new Set();
  g.traverse((o) => {
    if (o.geometry) geos.add(o.geometry);
    for (const m of [o.material ?? []].flat()) mats.add(m);
  });
  const D = (window.__OLD__ = { group: g, geos: geos.size, mats: mats.size, geosDisposed: 0, matsDisposed: 0 });
  for (const x of geos) x.addEventListener('dispose', () => D.geosDisposed++);
  for (const x of mats) x.addEventListener('dispose', () => D.matsDisposed++);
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

const { browser } = await launch();
const server = spawn('npx', ['vite', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((ok, fail) => {
  server.stdout.on('data', (d) => d.toString().includes('Local:') && ok());
  server.on('exit', (c) => fail(new Error(`vite exited ${c}`)));
});

let exitCode = 0;
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  const errors = [];
  const logs = [];
  page.on('pageerror', (e) => errors.push(`pageerror ${e.message}`));
  page.on('console', (m) => {
    const t = m.text();
    if (m.type() === 'error' || t.includes('compiled after')) errors.push(t);
    if (t.startsWith('[section]') || t.includes('[vite]')) logs.push([Date.now(), t]);
  });
  let navs = 0;
  page.on('framenavigated', (f) => f === page.mainFrame() && navs++);
  await page.addInitScript(initScript);
  await page.goto(`http://localhost:${port}/?probe=1&scene=train&control=first`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, null, { timeout: 240000 });
  await page.evaluate(wrapRender);
  // Night, so the night glow of the new section is checked against the old one's.
  await page.evaluate(() => window.__SET_NIGHT__(1));
  await page.waitForTimeout(4000);
  const navs0 = navs;

  // One hot rebuild: edit (or restore) the file, wait for the section's log line, then measure.
  const hotRebuild = async (label, text, expect) => {
    await page.evaluate(markOld);
    const deck0 = await page.evaluate(probeDeck, DECK_US);
    const before = await page.evaluate(readTrack);
    const tq = await page.evaluate(() => performance.now());
    await page.waitForTimeout(1500);
    const quiet = await windowStats(page, tq, tq + 1500);
    const n0 = logs.length;
    const t0 = await page.evaluate(() => performance.now());
    fs.writeFileSync(FILE, text);
    const wall0 = Date.now();
    for (;;) {
      if (logs.slice(n0).some(([, t]) => t.includes('trainTrack rebuilt') || t.includes('failed'))) break;
      if (Date.now() - wall0 > 60000) throw new Error(`${label}: no [section] log in 60 s: ${JSON.stringify(logs.slice(n0))}`);
      await page.waitForTimeout(50);
    }
    const t1 = await page.evaluate(() => performance.now());
    await page.waitForTimeout(1000);
    const st = await windowStats(page, t0, t1 + 300);
    const after = await page.evaluate(readTrack);
    const deck1 = await page.evaluate(probeDeck, DECK_US);
    const old = await page.evaluate(() => {
      const D = window.__OLD__;
      return { inScene: D.group.parent !== null, geos: D.geos, geosDisposed: D.geosDisposed, mats: D.mats, matsDisposed: D.matsDisposed };
    });
    console.log(`\n== ${label}: ${logs.slice(n0).map(([, t]) => t).join(' | ')}`);
    console.log(`   save to switch ${Math.round(t1 - t0)} ms | programs ${before.programs} -> ${after.programs} | still ${Math.round(st.still)} ms, block ${Math.round(st.block)} ms, gap ${Math.round(st.gap)} ms, >33 ms ${st.over33} of ${st.frames} frames | quiet: still ${Math.round(quiet.still)}, block ${Math.round(quiet.block)}, gap ${Math.round(quiet.gap)}`);
    for (const l of st.loafs) console.log(`   long frame ${l}`);
    check(`${label}: no navigation`, navs === navs0, { navs: navs - navs0 });
    check(`${label}: new group, old one out and freed`, after.uuid !== before.uuid && !old.inScene && old.geosDisposed === old.geos && old.matsDisposed === old.mats && after.children === before.children, { old, index: [before.children, after.children] });
    check(`${label}: GPU memory back`, after.memory.geometries === before.memory.geometries && after.memory.textures === before.memory.textures, { before: before.memory, after: after.memory, programs: [before.programs, after.programs] });
    if (expect.timber) check(`${label}: the trestle edit shows`, after.timberSum !== before.timberSum, { before: before.timberSum, after: after.timberSum });
    const dy = deck0.floors.map((f, i) => Math.abs(f.y - deck1.floors[i].y));
    check(`${label}: floor between the rails as before`, Math.max(...dy) < 1e-4 && deck1.floors.every((f) => f.grounded && f.y > f.curveY - 0.1), { floors: deck1.floors.map((f) => [f.u, f.curveY, f.y]), maxDy: Math.max(...dy) });
    const gdy = deck1.floors.map((f, i) => f.guardY - deck0.floors[i].guardY);
    check(`${label}: floor on the guard timber ${expect.guard >= 0 ? '+' : ''}${expect.guard * 100} cm`, gdy.every((d) => Math.abs(d - expect.guard) < 0.006), { dy: gdy.map((d) => +d.toFixed(4)), guardY: deck1.floors.map((f) => f.guardY) });
    const w = deck1.walk;
    check(`${label}: walk along the deck`, w.dist > 0.8 && w.ungrounded === 0 && w.minY > w.startY - 0.15, { before: deck0.walk, after: w });
    check(`${label}: rail program`, after.railRun === expect.railRun && (expect.newRailProgram ? after.railProgram !== before.railProgram : true), { run: [before.railRun, after.railRun], program: [before.railProgram, after.railProgram] });
    check(`${label}: night glow as before`, after.glow === before.glow && before.glow.length > 0, { before: before.glow, after: after.glow });
    check(`${label}: train runs on`, after.sNose > before.sNose + 0.2 && after.speed > 0, { sNose: [before.sNose, after.sNose], speed: [before.speed, after.speed] });
    check(`${label}: no errors`, errors.length === 0, errors.slice(0, 5));
    return { label, saveToSwitch: t1 - t0, programs: after.programs - before.programs, ...st, quiet };
  };

  const rows = [];
  const trestle = original.replace(TRESTLE_FROM, TRESTLE_TO);
  const deck = trestle.replace(GUARD_FROM, GUARD_TO);
  const shader = deck.replace(SHADER_FROM, SHADER_TO);
  try {
    rows.push(await hotRebuild('trestle edit', trestle, { guard: 0, timber: true, railRun: '0.985' }));
    rows.push(await hotRebuild('deck edit', deck, { guard: 0.04, railRun: '0.985' }));
    rows.push(await hotRebuild('shader edit', shader, { guard: 0, railRun: '0.980', newRailProgram: true }));
  } finally {
    // The file back: one more hot rebuild.
    rows.push(await hotRebuild('restore', original, { guard: -0.04, timber: true, railRun: '0.985', newRailProgram: true }));
  }

  // A curve edit: exactly one full reload, which comes back.
  const navs1 = navs;
  const t0 = Date.now();
  fs.writeFileSync(FILE, original.replace(CURVE_FROM, CURVE_TO));
  try {
    await page.waitForEvent('framenavigated', { timeout: 30000 });
    await page.waitForFunction(() => window.__SCENE_READY__ === true, null, { timeout: 240000 });
    const ready = Date.now() - t0;
    await page.waitForTimeout(5000);
    const curve = await page.evaluate(() => window.__SCENE__.getObjectByName('steamTrain').userData.drive.line.y);
    check('curve edit: one full reload', navs - navs1 === 1, { navs: navs - navs1, saveToReady: ready, curveYChanged: curve.length > 0 });
    rows.push({ label: 'curve edit (full reload)', saveToReady: ready });
    console.log(`   curve edit: save to ready ${ready} ms (the view is gone meanwhile)`);
  } finally {
    fs.writeFileSync(FILE, original);
  }
  // Restoring the curve reloads again; wait for it, so the server is left serving the original.
  await page.waitForEvent('framenavigated', { timeout: 30000 }).catch(() => undefined);
  await page.context().close();

  // ---- outline hulls ----
  {
    const p2 = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    const logs2 = [];
    const errors2 = [];
    let navs2 = 0;
    p2.on('framenavigated', (f) => f === p2.mainFrame() && navs2++);
    p2.on('pageerror', (e) => errors2.push(e.message));
    p2.on('console', (m) => {
      if (m.type() === 'error') errors2.push(m.text());
      if (m.text().startsWith('[section]')) logs2.push(m.text());
    });
    await p2.goto(`http://localhost:${port}/?probe=1&scene=train`, { waitUntil: 'load' });
    await p2.waitForFunction(() => window.__SCENE_READY__ === true, null, { timeout: 240000 });
    const hulls = () =>
      p2.evaluate(() => {
        let n = 0;
        window.__SCENE__.getObjectByName('trainRailwaySystem').traverse((o) => o.name.startsWith('outline:') && n++);
        return n;
      });
    const setEffects = (names) => p2.evaluate(async (names) => (await import('/src/look/layer.ts')).setEffects(names), names);
    await setEffects(['amberink']);
    const on0 = await hulls();
    await setEffects([]);
    const off0 = await hulls();
    const n0 = navs2;
    try {
      fs.writeFileSync(FILE, original.replace(TRESTLE_FROM, TRESTLE_TO));
      await p2.waitForFunction(() => true, null, { timeout: 1000 });
      for (const t0 = Date.now(); !logs2.some((l) => l.includes('rebuilt')); ) {
        if (Date.now() - t0 > 60000) throw new Error('hulls: no rebuild');
        await p2.waitForTimeout(50);
      }
      await setEffects(['amberink']);
      const on1 = await hulls();
      check('hulls: the rebuilt track gets the kept set again', on0 > 0 && off0 === 0 && on1 === on0 && navs2 === n0, { on0, off0, on1, navs: navs2 - n0 });
      // Hulls on: the next edit reloads once.
      const nav = p2.waitForEvent('framenavigated', { timeout: 30000 });
      fs.writeFileSync(FILE, original);
      await nav;
      await p2.waitForFunction(() => window.__SCENE_READY__ === true, null, { timeout: 240000 });
      await p2.waitForTimeout(3000);
      check('hulls: an edit with hulls on reloads once', navs2 - n0 === 1 && errors2.length === 0, { navs: navs2 - n0, errors: errors2.slice(0, 3) });
    } finally {
      fs.writeFileSync(FILE, original);
    }
    await p2.context().close();
  }
  fs.writeFileSync(path.join(ROOT, 'scratch/dev/hot_section.json'), JSON.stringify(rows, null, 1));
} catch (e) {
  console.error(e);
  exitCode = 1;
} finally {
  fs.writeFileSync(FILE, original);
  await browser.close();
  server.kill();
}
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed || exitCode ? 1 : 0);
