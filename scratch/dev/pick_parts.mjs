// Merged-mesh part names (userData.parts), checked headless. Two modes:
//   node scratch/dev/pick_parts.mjs load <distBase> <distAfter>
//     The load is unchanged: every mesh (matrix, geometry bytes, material, flags, instances) the same
//     as a multiset, names ignored (naming the parts renames leftovers and the merged meshes of
//     unnamed groups); every *_merged geometry the same; draw calls and triangles of a stepped frame
//     the same; no page errors. Also: no new name trips a name rule (first-person skip list, walk-grid
//     decals, ...), and every part of every merged mesh has a name.
//   node scratch/dev/pick_parts.mjs pick <port>
//     On a dev server of this tree: the real picker (src/dev/objectPicker.ts) and a real mouse click
//     at the projected point of the brazier logs, a merlon, the hatch and a non-merged mesh; the label
//     and the report name the part; the debug report's object line too.
import fs from 'node:fs';
import path from 'node:path';
import { launch, openCase, measure } from '../perf/lib.mjs';

const [mode, a, b] = process.argv.slice(2);
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
let failed = 0;
const check = (ok, msg) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`);
  if (!ok) failed++;
};

// The name rules of the game (src/firstPerson.ts, src/scene/walkGrid.ts, src/waterPass.ts,
// src/scene/hybridShadows.ts): a new name must trip none of them.
const NAME_RULES = [
  /ivy|foliage|grass|flower|fern|shrub|bush|pine|spire|cloud|bird|butterfly|firefly|smoke|mist|water|foam|backdrop|sky|table|plate|shadow|cattail|reed|lily|mushroom|sheep|sunbeam|particle|spray|eddy|brook|stream|pour|moss|skirt|lip|root|clod|hen_|rabbit/i,
  /Moss|IvySculptedLeaves|IvyWoodyStems|Flagstones|smoke|Sunbeam|Bird|Butterfl|Dragonfl/i,
  /railwaySleepers|treeTrunks|waterfallWetBoulders|riverbankStones|millTailraceRocks|cooperedBarrels|firewoodStack|castleRubble/i,
  /^(millWaterwheel|villagerRockingChair|sheepFlock|farmyardAnimals|steamTrain|modernBuilding|rocketTower|riverSurface|eddyPool)/,
];

async function loadState(browser, dist, variant) {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.route('http://scene.local/**', async (route) => {
    const p = new URL(route.request().url()).pathname;
    const f = path.join(dist, p === '/' ? '/index.html' : p);
    if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
    else await route.fulfill({ status: 404, body: '' });
  });
  await page.goto(`http://scene.local/?capture&scene=${variant}`);
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 300000, polling: 200 });
  const out = await page.evaluate(() => {
    const fnv = (arrs) => {
      let x = 2166136261 >>> 0;
      for (const a of arrs) {
        if (!a) continue;
        const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
        for (let i = 0; i < u.length; i++) x = Math.imul(x ^ u[i], 16777619) >>> 0;
      }
      return x.toString(16);
    };
    const geoHash = (g) => {
      const arrs = Object.keys(g.attributes).sort().map((k) => (g.attributes[k].isInterleavedBufferAttribute ? g.attributes[k].data.array : g.attributes[k].array));
      return `${Object.keys(g.attributes).sort().join('+')}:${g.index ? g.index.count : '-'}:${fnv([...arrs, g.index?.array])}:${g.drawRange.start}/${g.drawRange.count}:${g.groups.length}`;
    };
    const mats = (o) => (Array.isArray(o.material) ? o.material : [o.material]).map((m) => `${m.type}/${m.userData.lookUse ?? m.name ?? ''}`).join(',');
    const meshes = [];
    const merged = [];
    const names = [];
    const parts = [];
    window.__SCENE__.traverse((o) => {
      if (!o.isMesh) return;
      names.push(o.name);
      const inst = o.isInstancedMesh ? `${o.count}:${fnv([o.instanceMatrix.array, o.instanceColor?.array])}` : '-';
      meshes.push([o.type, fnv([new Float32Array(o.matrixWorld.elements)]), geoHash(o.geometry), mats(o), +o.castShadow, +o.receiveShadow, o.renderOrder, +o.visible, +o.frustumCulled, inst].join(' '));
      if (o.name.endsWith('_merged')) {
        merged.push(geoHash(o.geometry));
        const ps = o.userData.parts ?? [];
        const total = o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count;
        const tiled = ps.every((p, i) => p.start === (i ? ps[i - 1].start + ps[i - 1].count : 0)) && ps.length > 0 && ps.at(-1).start + ps.at(-1).count === total;
        const unnamed = ps.filter((p) => !p.name).length;
        const kinds = [...new Set(ps.map((p) => p.name))];
        parts.push({ mesh: o.name, n: ps.length, tiled, unnamed, kinds });
      }
    });
    return { meshes: meshes.sort(), merged: merged.sort(), names: [...new Set(names)], parts };
  });
  await page.context().close();
  return { ...out, errors };
}

if (mode === 'load') {
  const [base, after] = [path.resolve(a), path.resolve(b)];
  const { browser } = await launch();
  for (const v of ['classic', 'modern', 'train']) {
    const A = await loadState(browser, base, v);
    const B = await loadState(browser, after, v);
    const onlyA = A.meshes.filter((m, i, arr) => B.meshes.filter((x) => x === m).length < arr.filter((x) => x === m).length);
    const onlyB = B.meshes.filter((m, i, arr) => A.meshes.filter((x) => x === m).length < arr.filter((x) => x === m).length);
    check(onlyA.length === 0 && onlyB.length === 0 && A.meshes.length === B.meshes.length, `${v}: ${B.meshes.length} meshes (base ${A.meshes.length}) identical as a multiset (matrix, geometry, material, flags, instances)${onlyA.length ? `; only in base: ${onlyA.slice(0, 3).join(' | ')}` : ''}${onlyB.length ? `; only after: ${onlyB.slice(0, 3).join(' | ')}` : ''}`);
    check(JSON.stringify(A.merged) === JSON.stringify(B.merged), `${v}: ${B.merged.length} merged geometries identical to base`);
    check(B.errors.length === 0, `${v}: no page/console errors${B.errors.length ? `: ${B.errors.slice(0, 3).join(' | ')}` : ''}`);
    const fresh = B.names.filter((n) => n && !A.names.includes(n));
    const tripped = fresh.filter((n) => NAME_RULES.some((r) => r.test(n)));
    check(tripped.length === 0, `${v}: new mesh names on screen (${fresh.join(', ') || 'none'}) trip no name rule${tripped.length ? `: ${tripped.join(', ')}` : ''}`);
    for (const p of B.parts) {
      const badKinds = p.kinds.filter((n) => NAME_RULES.some((r) => r.test(n)) && !A.names.includes(n));
      check(p.tiled && p.unnamed === 0 && badKinds.length === 0, `${v}: ${p.mesh}: ${p.n} parts tile its index exactly, ${p.unnamed} unnamed; names: ${p.kinds.join(', ')}`);
    }
  }
  await browser.close();
  // Draw calls of one stepped frame, both builds, same camera (classic orbit, the castle in view).
  for (const caseName of ['classic-orbit', 'classic-walk']) {
    const res = [];
    for (const dist of [base, after]) {
      const { browser: br, gpuNs } = await launch();
      const { page } = await openCase(br, dist, caseName);
      const m = await measure(page, gpuNs, 4);
      res.push(m);
      await br.close();
    }
    check(res[0].calls === res[1].calls && res[0].triangles === res[1].triangles, `${caseName}: draw calls ${res[0].calls} -> ${res[1].calls}, triangles ${res[0].triangles} -> ${res[1].triangles}`);
  }
} else if (mode === 'pick') {
  const port = +a || 5290;
  const { browser } = await launch();
  const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 } })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`http://localhost:${port}/?probe=1&scene=classic`);
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 300000, polling: 300 });
  await page.waitForTimeout(1500);
  // Stop the game loop (no auto-orbit between aiming and clicking); keep the callbacks to run later.
  await page.evaluate(async () => {
    window.__RAF_QUEUE__ = [];
    window.requestAnimationFrame = (cb) => (window.__RAF_QUEUE__.push(cb), 1);
    const { createPicker } = await import('/src/dev/objectPicker.ts');
    const { buildDebugInfo } = await import('/src/debugInfo.ts');
    const r = window.__RENDERER__;
    window.__PK__ = createPicker(window.__CAMERA__, window.__SCENE__, r.domElement);
    window.__DBG__ = () => buildDebugInfo({ scene: 'classic', control: 'orbit', camera: window.__CAMERA__, root: window.__SCENE__, getNight: () => 0 });
  });
  // Aim: a point given in the castle's frame (or an instance of a named mesh), the camera `up` units
  // above it (castle units) looking straight down, so the click lands at the screen centre.
  const shoot = async (name, aim) => {
    const at = await page.evaluate((aim) => {
      const T = window.__THREE__;
      const scene = window.__SCENE__;
      const p = new T.Vector3();
      if (aim.castle) {
        const castle = scene.getObjectByName('castle');
        castle.updateMatrixWorld(true);
        p.set(...aim.castle).applyMatrix4(castle.matrixWorld);
      } else {
        const o = scene.getObjectByName(aim.mesh);
        const m = new T.Matrix4();
        o.getMatrixAt(aim.instance, m);
        p.setFromMatrixPosition(m.premultiply(o.matrixWorld));
      }
      const cam = window.__CAMERA__;
      const d = new T.Vector3(...(aim.from ?? [0, 1, 0])).normalize().multiplyScalar(aim.dist ?? 0.6);
      // Straight down needs a tilt: a camera looking exactly along its up vector has no roll.
      window.__SET_CAMERA__(p.x + d.x + 1e-4, p.y + d.y, p.z + d.z + 1e-3, p.x, p.y, p.z, 40);
      cam.updateMatrixWorld();
      const s = p.clone().project(cam);
      const rect = window.__RENDERER__.domElement.getBoundingClientRect();
      window.__PK__.start((m) => (window.__MARK__ = m));
      return { x: rect.left + ((s.x + 1) / 2) * rect.width, y: rect.top + ((1 - s.y) / 2) * rect.height };
    }, aim);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.up();
    return page.evaluate(() => {
      const m = window.__MARK__;
      window.__MARK__ = null;
      if (!m) return null;
      (window.__MARKS__ ??= []).push(m);
      const pk = window.__PK__;
      return { label: pk.label(m), report: pk.describe(m, 't'), mesh: m.pick.mesh.name, part: m.pick.part ?? null, debug: window.__DBG__().split('\n').find((l) => l.startsWith('object:')) };
    });
  };
  // Castle frame (src/scene/architecture.ts): keep at (0.04, -0.38), roof y 2.10; brazier at
  // (0.22, -0.26) with the long log 0.146 above the roof; the mid-right merlon tooth at
  // (0.548, keepH 2.16 + 0.22, -0.36); the hatch at (-0.12, -0.52), plank 0 at z -0.595.
  const cases = [
    { name: 'brazier log', aim: { castle: [0.214, 2.256, -0.2367], dist: 0.5 }, want: /^castle › brazierLog$/ },
    { name: 'merlon', aim: { castle: [0.548, 2.38, -0.36], dist: 0.6 }, want: /^castle › keepMerlon$/ },
    { name: 'hatch', aim: { castle: [-0.09, 2.16, -0.595], dist: 0.5 }, want: /^castle › roofHatchPlank$/ },
    { name: 'non-merged instanced mesh', aim: { mesh: 'castleRubble', instance: 1, dist: 0.6 }, want: /^castleRubble #\d+$/ },
  ];
  for (const c of cases) {
    const r = await shoot(c.name, c.aim);
    const ok = !!r && c.want.test(r.label);
    check(ok, `${c.name}: label "${r?.label}" (mesh ${r?.mesh}${r?.part ? `, part ${r.part.name} [${r.part.start}+${r.part.count}]` : ''})`);
    if (r) {
      const lines = r.report.split('\n').filter((l) => /^target|part:|mesh:/.test(l.trim()));
      console.log(`     report: ${lines.map((l) => l.trim()).join(' / ')}`);
      console.log(`     debug:  ${r.debug}`);
      if (r.part) check(r.debug === `object: ${r.label}`, `${c.name}: debug report "${r.debug}"`);
    }
  }
  // The selection outline of the merlon pick, from above the keep at an angle: only that merlon
  // (scratch/dev/pick_parts_outline.png), and the whole merged mesh as before, for comparison.
  for (const [file, whole] of [['pick_parts_outline.png', false], ['pick_parts_outline_whole.png', true]]) {
    await page.evaluate((whole) => {
      const T = window.__THREE__;
      const castle = window.__SCENE__.getObjectByName('castle');
      const at = new T.Vector3(0.3, 2.3, -0.38).applyMatrix4(castle.matrixWorld);
      const from = new T.Vector3(1.9, 3.4, 1.1).applyMatrix4(castle.matrixWorld);
      window.__SET_CAMERA__(from.x, from.y, from.z, at.x, at.y, at.z, 40);
      const m = window.__MARKS__[1];
      const mark = whole ? { ...m, pick: { ...m.pick, part: undefined } } : m;
      window.__PK__.setTargets([{ mark, tag: 'merlon' }]);
      window.__PK__.setVisible(true);
      for (let i = 0; i < 2; i++) for (const cb of window.__RAF_QUEUE__.splice(0)) cb(performance.now());
    }, whole);
    await page.screenshot({ path: path.join(import.meta.dirname, file) });
    console.log(`     outline shot: scratch/dev/${file}`);
  }
  check(errors.length === 0, `no page/console errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
  await browser.close();
} else {
  console.log('usage: pick_parts.mjs load <distBase> <distAfter> | pick <port>');
  process.exit(2);
}
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
