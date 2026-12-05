// Hot rebuild of the life section (docs/plan.md 13b, src/dev/hotSection.ts, src/scene/life/), real
// app on its own Vite dev server. Pages and steps:
//   classic: 1. comment edit, 2. collar colour edit (the strap material shows it), 3. the file back,
//            4. engineer edit (steamTrain.ts takes him at load; classic does not show him): in place,
//            5. wiring edit (life/index.ts, buildLifeAndAtmosphere, a load read): exactly one reload.
//            A save to a sub-module (life/sheep.ts) bubbles to the accepting life/index.ts: steps 1-3 are
//            saves to sheep.ts, a comment edit of index.ts itself runs as well.
//   modern:  the chair sits at the rocket's balcony seat (it is under the life root now); one
//            comment edit, the chair still there.
//   train:   engineer edit: exactly one reload (the cab's engineer must be built again).
// Each in-place step asserts: no navigation, a `[section] life rebuilt in N ms` line, a new `life`
// root at the old one's index, the old root out with its own geometries and materials disposed, the
// sheep still animate (instance matrices change over 2 s), the walk grid made again, no page
// errors, no programs compiled after the switch.
// The file is backed up to scratch/out/dev/life.backup.ts and restored even on failure.
// Use: node scratch/dev/life_hot.mjs [port=5293]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, launch } from '../perf/lib.mjs';

const port = Number(process.argv[2] ?? 5293);
const INDEX = path.join(ROOT, 'src/scene/life/index.ts');
const SHEEP = path.join(ROOT, 'src/scene/life/sheep.ts');
const VILLAGER = path.join(ROOT, 'src/scene/life/villager/index.ts');
const OUT = path.join(ROOT, 'scratch/out/dev');
fs.mkdirSync(OUT, { recursive: true });
const originals = new Map([INDEX, SHEEP, VILLAGER].map((f) => [f, fs.readFileSync(f, 'utf8')]));
for (const [f, text] of originals) fs.writeFileSync(path.join(OUT, `life.backup.${path.basename(path.dirname(f))}.${path.basename(f)}`), text);
const restoreFiles = () => {
  for (const [f, text] of originals) if (fs.readFileSync(f, 'utf8') !== text) fs.writeFileSync(f, text);
};

// An edit is { file, text }: the whole new text of one module.
const edit = (file, from, to) => {
  const original = originals.get(file);
  if (original.split(from).length !== 2) throw new Error(`edit target not unique: ${from}`);
  return { file, text: original.replace(from, to) };
};
const pristine = (file) => ({ file, text: originals.get(file) });
const COMMENT = edit(SHEEP, '  const SHEEP_TURN_STEP = 0.9;', '  const SHEEP_TURN_STEP = 0.9; // a comment');
const COMMENT_INDEX = edit(INDEX, "  root.name = 'life';", "  root.name = 'life'; // a comment");
const COLLAR = edit(SHEEP, '    color: 0x762b1c, // rich', '    color: 0x1c4c76, // rich');
const ENGINEER = edit(VILLAGER, 'pipeEmber.position.set(0.035, 0.046, 0.097);', 'pipeEmber.position.set(0.035, 0.047, 0.097);');
// A code change in the wiring (Vite's transform drops comments).
const WIRING = edit(INDEX, '  for (; !r.done; r = steps.next()) await yieldFrame();', '  while (!r.done) {\n    await yieldFrame();\n    r = steps.next();\n  }');

const results = [];
const check = (name, ok, detail) => {
  results.push(ok);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}  ${JSON.stringify(detail)}`);
};

const initScript = () => {
  const P = (window.__LH__ = { longs: [], logs: [] });
  const info = console.info.bind(console);
  console.info = (...a) => {
    if (typeof a[0] === 'string' && a[0].startsWith('[section]')) P.logs.push([performance.now(), a[0]]);
    info(...a);
  };
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) P.longs.push([e.startTime, e.duration]);
  }).observe({ type: 'longtask', buffered: true });
};

const readLife = () => {
  const s = window.__SCENE__;
  const g = s.getObjectByName('life');
  const THREE = window.__THREE__;
  const strap = g.getObjectByName('sheepCollarStraps');
  const chair = g.getObjectByName('villagerRockingChair');
  const seat = s.getObjectByName('rocketBalconySeat');
  const w = (o) => o && o.getWorldPosition(new THREE.Vector3()).toArray().map((v) => +v.toFixed(4));
  return {
    uuid: g.uuid,
    index: s.children.indexOf(g),
    children: g.children.map((c) => c.name),
    collar: strap ? strap.material.color.getHexString() : null,
    chair: w(chair),
    chairUnderRoot: chair ? chair.parent === g : null,
    seat: w(seat),
    memory: { ...window.__RENDERER__.info.memory },
  };
};

// The sheep instance matrices, twice, 2 s apart: the flock animates.
const sheepMoves = async () => {
  const inst = window.__SCENE__.getObjectByName('sculptedSheepFlock');
  if (!inst || !inst.parent?.parent) return null;
  const a = inst.instanceMatrix.array.slice();
  await new Promise((r) => setTimeout(r, 2000));
  const b = window.__SCENE__.getObjectByName('sculptedSheepFlock').instanceMatrix.array;
  let changed = 0;
  for (let i = 0; i < inst.count; i++) {
    for (let k = 0; k < 16; k++) {
      if (Math.abs(a[i * 16 + k] - b[i * 16 + k]) > 1e-6) {
        changed++;
        break;
      }
    }
  }
  return { changed, count: inst.count };
};

// Every geometry and material that only the life root draws, to count their dispose events.
const markOld = () => {
  const s = window.__SCENE__;
  const g = s.getObjectByName('life');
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

const { browser } = await launch();
const server = spawn('npx', ['vite', '--port', String(port), '--strictPort'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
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
    if (t.startsWith('[section]') || t.includes('[vite]')) P.logs.push(t);
  });
  page.on('framenavigated', (f) => f === page.mainFrame() && P.navs++);
  await page.addInitScript(initScript);
  await page.goto(`http://localhost:${port}/?probe=1${query}`, { waitUntil: 'load' });
  P.navs = 0;
  await page.waitForFunction(() => window.__SCENE_READY__ === true, null, { timeout: 240000 });
  await page.waitForTimeout(3000);
  return P;
};

const waitLog = async (P, n0, re, label) => {
  for (const wall0 = Date.now(); ; ) {
    const hit = P.logs.slice(n0).find((t) => re.test(t));
    if (hit) return hit;
    if (P.logs.slice(n0).some((t) => t.includes('failed'))) throw new Error(`${label}: ${JSON.stringify(P.logs.slice(n0))}`);
    if (Date.now() - wall0 > 60000) throw new Error(`${label}: no [section] log in 60 s: ${JSON.stringify(P.logs.slice(n0))}`);
    await P.page.waitForTimeout(50);
  }
};

const hotRebuild = async (P, label, { file, text }, expect = {}) => {
  const { page } = P;
  const navs0 = P.navs;
  await page.evaluate(markOld);
  const before = await page.evaluate(readLife);
  const n0 = P.logs.length;
  const t0 = await page.evaluate(() => performance.now());
  fs.writeFileSync(file, text);
  const line = await waitLog(P, n0, /life rebuilt in/, label);
  await waitLog(P, n0, /life: walk grid made again/, label);
  const t1 = await page.evaluate(() => performance.now());
  const block = await page.evaluate(({ t0, t1 }) => Math.max(0, ...window.__LH__.longs.filter(([t]) => t >= t0 && t <= t1).map(([, d]) => d)), { t0, t1 });
  await page.waitForTimeout(500);
  const after = await page.evaluate(readLife);
  const moves = await page.evaluate(sheepMoves);
  const old = await page.evaluate(() => {
    const D = window.__OLD__;
    return { inScene: D.group.parent !== null, geos: D.geos, geosDisposed: D.geosDisposed, mats: D.mats, matsDisposed: D.matsDisposed };
  });
  console.log(`\n== ${label}: ${P.logs.slice(n0).join(' | ')} | longest task ${Math.round(block)} ms`);
  check(`${label}: no navigation`, P.navs === navs0, { navs: P.navs - navs0 });
  check(`${label}: rebuilt log`, /life rebuilt in \d+ ms/.test(line), line);
  check(`${label}: new root at the old index, old one out and freed`, after.uuid !== before.uuid && after.index === before.index && !old.inScene && old.geosDisposed === old.geos && old.matsDisposed === old.mats, { old, index: [before.index, after.index] });
  check(`${label}: same parts`, after.children.join() === before.children.join(), after.children);
  check(`${label}: GPU memory back`, after.memory.geometries === before.memory.geometries && after.memory.textures === before.memory.textures, { before: before.memory, after: after.memory });
  if (moves) check(`${label}: sheep animate after the swap`, moves.changed > 0, moves);
  if (expect.collar) check(`${label}: collar colour ${expect.collar}`, after.collar === expect.collar, { before: before.collar, after: after.collar });
  if (expect.seat) check(`${label}: chair at the seat`, JSON.stringify(after.chair) === JSON.stringify(after.seat) && after.chairUnderRoot, { chair: after.chair, seat: after.seat });
  check(`${label}: no errors`, P.errors.length === 0, P.errors.slice(0, 5));
  return { label, line, block };
};

const reloadOnce = async (P, label, { file, text }) => {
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
    fs.writeFileSync(file, originals.get(file));
  }
  // Restoring reloads again; wait for it, so the server is left serving the original.
  await P.page.waitForEvent('framenavigated', { timeout: 30000 }).catch(() => undefined);
  await P.page.waitForFunction(() => window.__SCENE_READY__ === true, null, { timeout: 240000 });
};

let exitCode = 0;
const rows = [];
try {
  {
    const P = await open('');
    const load = await P.page.evaluate(readLife);
    console.log(`classic: life ${JSON.stringify(load.children)}, collar ${load.collar}`);
    check('classic load: sheep animate', ((await P.page.evaluate(sheepMoves)) ?? { changed: 0 }).changed > 0, {});
    rows.push(await hotRebuild(P, 'classic comment edit (index.ts)', COMMENT_INDEX, { collar: load.collar }));
    rows.push(await hotRebuild(P, 'classic restore index', pristine(INDEX), { collar: load.collar }));
    rows.push(await hotRebuild(P, 'classic comment edit (sheep.ts)', COMMENT, { collar: load.collar }));
    rows.push(await hotRebuild(P, 'classic collar edit (sheep.ts)', COLLAR, { collar: '1c4c76' }));
    rows.push(await hotRebuild(P, 'classic restore', pristine(SHEEP), { collar: load.collar }));
    rows.push(await hotRebuild(P, 'classic engineer edit (not shown here)', ENGINEER));
    rows.push(await hotRebuild(P, 'classic restore 2', pristine(VILLAGER), { collar: load.collar }));
    await reloadOnce(P, 'classic wiring edit (load read)', WIRING);
    check('classic: no errors after the reloads', P.errors.length === 0, P.errors.slice(0, 5));
    await P.page.context().close();
  }
  {
    const P = await open('&scene=modern');
    const load = await P.page.evaluate(readLife);
    check('modern load: chair at the seat, under the life root', JSON.stringify(load.chair) === JSON.stringify(load.seat) && load.chairUnderRoot, { chair: load.chair, seat: load.seat });
    rows.push(await hotRebuild(P, 'modern comment edit', COMMENT, { seat: true }));
    rows.push(await hotRebuild(P, 'modern restore', pristine(SHEEP), { seat: true }));
    await P.page.context().close();
  }
  {
    const P = await open('&scene=train');
    rows.push(await hotRebuild(P, 'train comment edit', COMMENT));
    rows.push(await hotRebuild(P, 'train restore', pristine(SHEEP)));
    await reloadOnce(P, 'train engineer edit (steamTrain took him at load)', ENGINEER);
    check('train: no errors after the reloads', P.errors.length === 0, P.errors.slice(0, 5));
    await P.page.context().close();
  }
  fs.writeFileSync(path.join(OUT, 'life_hot.json'), JSON.stringify(rows, null, 1));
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
