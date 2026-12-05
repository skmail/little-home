// Proves the look hot swap (docs/plan.md steps 2-7) in the real app on its own Vite dev server: each
// case edits one look file, waits for the "[look] hot swap" line, checks the live object (GPU
// uniform, material value, texture bytes) and the programs compiled, then restores the file and
// waits for the swap back. Fails when the page navigates more than once (a reload) or a check fails.
// Its own server runs beside any other dev server of the project (--bypass-lock), on its own port.
// Use: node scratch/look/hot.mjs [port]   (files are restored even on failure; a copy sits in scratch/look/hot_backup/)
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT, VIEW, launch } from '../perf/lib.mjs';

const port = Number(process.argv[2] ?? 5291);
const BACKUP = path.join(ROOT, 'scratch/look/hot_backup');
const src = (f) => path.join(ROOT, 'src/look', f);

const server = spawn('npx', ['vite', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => (serverLog += d));
server.stderr.on('data', (d) => (serverLog += d));
await new Promise((ok, fail) => {
  server.stdout.on('data', (d) => d.toString().includes('Local:') && ok());
  server.on('exit', (c) => fail(new Error(`vite exited ${c}`)));
});

const { browser } = await launch();
const logs = [];
const results = [];
let navs = 0;
const restores = new Map();

const edit = (file, from, to) => {
  const p = src(file);
  const text = fs.readFileSync(p, 'utf8');
  if (!text.includes(from)) throw new Error(`${file}: "${from}" not found`);
  if (!restores.has(p)) {
    restores.set(p, text);
    fs.mkdirSync(BACKUP, { recursive: true });
    fs.writeFileSync(path.join(BACKUP, path.basename(p)), text);
  }
  fs.writeFileSync(p, text.replace(from, to));
};
const restore = () => {
  for (const [p, text] of restores) fs.writeFileSync(p, text);
  restores.clear();
};
const nextSwap = async (since, ms = 30000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const hit = logs.slice(since).find((l) => l.text.startsWith('[look]'));
    if (hit) return { ...hit, ms: hit.at - t0 };
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`no [look] line within 30 s; page log since: ${logs.slice(since).map((l) => l.text.slice(0, 160)).join(' || ')}; server: ${serverLog.slice(-600)}`);
};

// The tints the tint case looks for in the batched vertex colours, as linear RGB (three's working space).
const lin = (hex) => [16, 8, 0].map((sh) => ((hex >> sh) & 255) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
const TINTS = [0x18181b, 0x80181b].map(lin);
// Step 11a: shader text the water cases put into the river and the falling-sheet programs.
// Step 11c: the uniform a table shadow with a reach declares.
const PROBES = ['glintCol = vec3(1.25, 1.38, 1.12)', 'aquaCore = mix(vec3(0.03, 0.50, 0.56)', '// hot probe roof', 'uniform vec2 uReach'];

// Live state: programs (three's ids grow with each compile), the grade uniform as the GPU holds
// it, and the river stone materials as the renderer binds them.
const state = (page) =>
  page.evaluate(({ tints, probes }) => {
    const r = window.__RENDERER__;
    const gl = r.getContext();
    const progs = r.info.programs;
    // The cache key holds a hash of the source, so the grade program is found by its uniform.
    const grade = progs.find((p) => gl.getUniformLocation(p.program, 'uGraniteCool') !== null);
    const loc = grade && gl.getUniformLocation(grade.program, 'uGraniteCool');
    const mats = new Set();
    window.__SCENE__.traverse((o) => o.material && !Array.isArray(o.material) && o.material.customProgramCacheKey?.().startsWith('triplanar_v6_rock_1') && mats.add(o.material));
    const stones = [...mats].map((m) => {
      const u = r.properties.get(m).uniforms;
      const tex = u?.uPbrAlbedo?.value;
      let sum = 0;
      if (tex) for (let i = 0; i < tex.image.data.length; i += 97) sum += tex.image.data[i];
      return { roughness: m.roughness, topMoss: u?.uTopMoss?.value, mossR: u?.uMossCol?.value?.x, texVersion: tex?.version, texSum: sum };
    });
    // Wood and metal (plain standard materials) and the roofs, with the damp weight their compiled
    // fragment source holds.
    const all = new Set();
    window.__SCENE__.traverse((o) => [o.material].flat().forEach((m) => m?.isMeshStandardMaterial && all.add(m)));
    const isTri = (m) => m.customProgramCacheKey?.().startsWith('triplanar_v6_');
    const standards = [...all].filter((m) => !isTri(m)).map((m) => m.roughness);
    const roofs = [...all].filter((m) => m.customProgramCacheKey?.().startsWith('triplanar_v6_roof')).map((m) => {
      const p = r.properties.get(m);
      const fs = p.currentProgram && gl.getAttachedShaders(p.currentProgram.program).find((x) => gl.getShaderParameter(x, gl.SHADER_TYPE) === gl.FRAGMENT_SHADER);
      // Step 11b: the roof texture (pbr.mossyRoof) as the material binds it.
      const tex = p.uniforms?.uPbrAlbedo?.value;
      let texSum = 0;
      if (tex) for (let i = 0; i < tex.image.data.length; i += 97) texSum += tex.image.data[i];
      return { microGrain: p.uniforms?.uMicroGrain?.value, damp: fs && /dampBase \* ([\d.]+)\)/.exec(gl.getShaderSource(fs))?.[1], texVersion: tex?.version, texSum };
    });
    // Lambert materials (matte wood and metal) by colour, and the vertices of batched meshes that
    // hold each probe tint.
    const lamberts = new Set();
    const tinted = tints.map(() => 0);
    window.__SCENE__.traverse((o) => {
      if (o.material?.isMeshLambertMaterial) lamberts.add(o.material);
      const c = o.geometry?.attributes?.color;
      if (!c || !o.material?.vertexColors) return;
      for (let i = 0; i < c.count; i++) {
        tints.forEach((t, k) => {
          if (Math.abs(c.getX(i) - t[0]) < 1e-4 && Math.abs(c.getY(i) - t[1]) < 1e-4 && Math.abs(c.getZ(i) - t[2]) < 1e-4) tinted[k]++;
        });
      }
    });
    const lambertColors = [...lamberts].map((m) => m.color.getHexString());
    // Step 6: the sun's live intensity, and the programs whose fragment source holds the lighting probe.
    let sun = null;
    window.__SCENE__.traverse((o) => o.isDirectionalLight && o.castShadow && (sun = o.intensity));
    const fragOf = (p) => gl.getAttachedShaders(p.program).find((x) => gl.getShaderParameter(x, gl.SHADER_TYPE) === gl.FRAGMENT_SHADER);
    const lightingProbe = progs.filter((p) => gl.getShaderSource(fragOf(p)).includes('// hot probe lighting')).length;
    // Step 7: the broadleaf canopy's leaf texture (its material is the 0xe6dad0 Lambert), and the lens pass's aperture.
    let leafTex = null;
    for (const m of lamberts) if (m.color.getHex() === 0xe6dad0 && m.map) leafTex = m.map;
    let leafSum = 0;
    if (leafTex) for (let i = 0; i < leafTex.image.data.length; i += 13) leafSum += leafTex.image.data[i];
    const leaf = leafTex && { version: leafTex.version, sum: leafSum };
    const aperture = (window.__COMPOSER__?.passes ?? []).map((p) => p.uniforms?.uAperture?.value).find((v) => v !== undefined) ?? null;
    // Step 9: the canopy's translucency as the renderer binds it, and the sky (the dome's zenith uniform).
    let canopySSS = null;
    for (const m of lamberts) if (m.color.getHex() === 0xe6dad0 && m.map) canopySSS = r.properties.get(m).uniforms?.uFoliageSSS?.value ?? null;
    const sky = window.__SCENE__.getObjectByName('sky')?.material.uniforms.uZenith.value.getHexString() ?? null;
    // Step 11a: programs whose fragment source holds each probe text.
    const probed = probes.map((t) => progs.filter((p) => gl.getShaderSource(fragOf(p)).includes(t)).length);
    // Step 11b: the modern green-roof tufts' colour (use modern.roofGarden).
    let sedum = null;
    for (const m of lamberts) if (m.userData.lookUse === 'modern.roofGarden') sedum = m.color.getHexString();
    // Step 11c: the table's analytic shadow (table.shadow) as the material holds it.
    let table = null;
    window.__SCENE__.traverse((o) => {
      const u = o.material?.uniforms;
      if (u?.uRadius && u?.uLit) table = { soft: u.uSoft.value, reach: u.uReach ? u.uReach.value.toArray() : null };
    });
    // Step 11d: every colour map the scene binds, by uuid (version and a byte sum), to see which maps a texture value refills.
    const maps = {};
    window.__SCENE__.traverse((o) => [o.material].flat().forEach((m) => {
      const t = m?.map;
      if (!t?.image?.data || maps[t.uuid]) return;
      let sum = 0;
      for (let i = 0; i < t.image.data.length; i += 97) sum += t.image.data[i];
      maps[t.uuid] = { version: t.version, sum };
    }));
    return { maps, table, sedum, probed, canopySSS, sky, leaf, aperture, sun, lightingProbe, maxProgramId: Math.max(...progs.map((p) => p.id)), programs: progs.length, graniteCool: loc ? gl.getUniform(grade.program, loc) : null, stones, standards, roofs, lambertColors, tinted };
  }, { tints: TINTS, probes: PROBES });

async function openPage(query) {
  const page = await (await browser.newContext({ viewport: VIEW })).newPage();
  page.on('console', (m) => logs.push({ text: m.text(), at: Date.now() }));
  page.on('pageerror', (e) => logs.push({ text: `PAGEERROR ${e.message}`, at: Date.now() }));
  page.on('framenavigated', (f) => f === page.mainFrame() && navs++);
  await page.goto(`http://localhost:${port}/?probe=1${query}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 180000 });
  await page.waitForTimeout(1500);
  return page;
}

// One case: edit, wait for the swap, let frames render, check; then restore and wait again.
async function hotCase(page, name, file, from, to, check) {
  const before = await state(page);
  let at = logs.length;
  edit(file, from, to);
  const swap = await nextSwap(at);
  await page.waitForTimeout(800);
  const after = await state(page);
  const compiled = after.maxProgramId - before.maxProgramId;
  const verdict = check(before, after, compiled, swap.text);
  at = logs.length;
  restore();
  const back = await nextSwap(at);
  await page.waitForTimeout(800);
  // Step 12b: a material keeps its old program beside the new one, so the swap back compiles nothing.
  const backCompiled = (await state(page)).maxProgramId - after.maxProgramId;
  const ok = verdict === true && backCompiled === 0;
  const why = [verdict === true ? '' : verdict, backCompiled === 0 ? '' : `${backCompiled} compiled on the swap back`].filter(Boolean).join('; ');
  results.push({ name, swap: swap.text, swapMs: swap.ms, compiled, ok, why, back: back.text });
}

try {
  // The texture worker in dev also runs the injected accept() of atlas/pbr: it must still work.
  const page = await openPage('&effect=granite');
  const worker = await page.evaluate(
    () =>
      new Promise((ok) => {
        const w = new Worker('/src/scene/textureWorker.ts?worker_file&type=module', { type: 'module' });
        w.onmessage = (e) => e.data.type !== 'progress' && (ok(e.data.type), w.terminate());
        w.onerror = (e) => ok(`error ${e.message}`);
        w.postMessage({ type: 'start', part: 'pbr', effects: ['granite'] });
      })
  );
  results.push({ name: 'dev texture worker (pbr part, granite)', ok: worker === 'done', why: worker });

  const count = (st, r) => st.stones.filter((x) => x.roughness === r).length;
  await hotCase(page, 'grade chunk text (glsl/grade/grain.glsl)', 'glsl/grade/grain.glsl', '\n', '\n// hot probe\n', (b, a, c, s) =>
    s.includes('glsl.grade.grain (1 rebuilt)') && c === 1 && a.programs === b.programs + c ? true : `compiled ${c}, programs ${b.programs}->${a.programs}`);
  await hotCase(page, 'effect uniform value (granite uGraniteCool 0.8 -> 0.5)', 'effects/granite.ts', '{ value: 0.8 }', '{ value: 0.5 }', (b, a, c, s) =>
    s.includes('post.grade (1 rebuilt)') && c === 0 && Math.abs(a.graniteCool - 0.5) < 1e-6 ? true : `compiled ${c}, GPU uGraniteCool ${a.graniteCool}`);
  await hotCase(page, 'atlas material value (stone.mossyGrey roughness 0.78 -> 0.61)', 'atlas/stone.ts', 'roughness: 0.78', 'roughness: 0.61', (b, a, c, s) =>
    s.includes('stone.mossyGrey (1 rebuilt)') && c === 0 && a.stones.some((x) => x.roughness === 0.61) ? true : `compiled ${c}, roughness ${a.stones.map((x) => x.roughness)}`);
  await hotCase(page, 'effect triplanar value (granite topMoss 0.16 -> 0.31)', 'effects/granite.ts', 'topMoss: 0.16', 'topMoss: 0.31', (b, a, c, s) =>
    s.includes('stone.mossyGrey (1 rebuilt)') && c === 0 && a.stones.some((x) => x.topMoss === 0.31) ? true : `compiled ${c}, uTopMoss ${a.stones.map((x) => x.topMoss)}`);
  await hotCase(page, 'effect texture generator (granite grey * 1.08 -> 1.2)', 'effects/granite.ts', '* 1.08', '* 1.2', (b, a, c, s) =>
    s.includes('pbr.naturalStone (1 rebuilt)') && c === 0 && a.stones.some((x, i) => x.texVersion > b.stones[i].texVersion && x.texSum !== b.stones[i].texSum) ? true : `compiled ${c}, tex ${JSON.stringify(a.stones)}`);
  await hotCase(page, 'use points at another material (river.bankRock -> stone.wetDark)', 'atlas/uses.ts', "'river.bankRock': { material: 'stone.mossyGrey' }", "'river.bankRock': { material: 'stone.wetDark' }", (b, a, c, s) =>
    s.includes('river.bankRock (1 rebuilt)') && c === 0 && count(a, 0.32) === count(b, 0.32) + 1 ? true : `compiled ${c}, roughness ${a.stones.map((x) => x.roughness)}`);
  await page.context().close();

  // No effect loaded: the default stack takes the same path.
  const plain = await openPage('');
  await hotCase(plain, 'default look, grade chunk text (glsl/grade/grain.glsl)', 'glsl/grade/grain.glsl', '\n', '\n// hot probe\n', (b, a, c, s) =>
    s.includes('glsl.grade.grain (1 rebuilt)') && c === 1 && a.programs === b.programs + c ? true : `compiled ${c}, programs ${b.programs}->${a.programs}`);
  // Step 5: a wood value (two uses share the entry), a base entry that its extends child takes,
  // and surface GLSL text, which must compile a new program for both roofs.
  const n = (l, v) => l.filter((x) => x === v).length;
  await hotCase(plain, 'atlas wood value (wood.weatheredOak roughness 1.0 -> 0.7)', 'atlas/wood.ts', 'color: 0xc8bca8, roughness: 1.0', 'color: 0xc8bca8, roughness: 0.7', (b, a, c, s) =>
    s.includes('wood.weatheredOak (2 rebuilt)') && c === 0 && n(a.standards, 0.7) === n(b.standards, 0.7) + 2 ? true : `compiled ${c}, ${n(b.standards, 0.7)} -> ${n(a.standards, 0.7)} at 0.7`);
  await hotCase(plain, 'base entry reaches its extends child (roof.mossySlab microGrain 0.26 -> 0.4)', 'atlas/roof.ts', 'microGrain: 0.26', 'microGrain: 0.4', (b, a, c, s) =>
    s.includes('roof.mossySlab (2 rebuilt)') && a.roofs.length === 2 && a.roofs.every((x) => Math.abs(x.microGrain - 0.4) < 1e-6) ? true : `roofs ${JSON.stringify(a.roofs)}`);
  await hotCase(plain, 'surface GLSL (surface.roof dampWeight 0.18 -> 0.3)', 'atlas/surface.ts', 'dampWeight: 0.18', 'dampWeight: 0.3', (b, a, c, s) =>
    s.includes('surface.roof (2 rebuilt)') && c >= 1 && b.roofs.every((x) => x.damp === '0.18') && a.roofs.every((x) => x.damp === '0.3') ? true : `compiled ${c}, ${JSON.stringify(b.roofs)} -> ${JSON.stringify(a.roofs)}`);
  // Step 6: a light rig value (the classic sun; the rig and each ivy material read it) goes on the live
  // light, and the lighting slot's text recompiles every lit program with it.
  await hotCase(plain, 'light value (light.classic key intensity 6.65 -> 5.2)', 'atlas/light.ts', 'intensity: 6.65', 'intensity: 5.2', (b, a, c, s) =>
    /light\.classic \(\d+ rebuilt\)/.test(s) && c === 0 && b.sun === 6.65 && a.sun === 5.2 ? true : `compiled ${c}, sun ${b.sun} -> ${a.sun}`);
  await hotCase(plain, 'lighting slot text (glsl.lighting.direct)', 'atlas/glsl.ts', "'glsl.lighting.direct': ''", "'glsl.lighting.direct': '// hot probe lighting'", (b, a, c, s) =>
    s.includes('glsl.lighting.direct (1 rebuilt)') && c >= 10 && b.lightingProbe === 0 && a.lightingProbe >= 10 && a.programs === b.programs + c
      ? true : `compiled ${c}, programs with the probe ${b.lightingProbe} -> ${a.lightingProbe}, programs ${b.programs} -> ${a.programs}`);
  // Step 7: a texture generator's look value (the leaf sheen) repaints the live leaf map from the
  // main thread, and a pass value (the lens aperture) reaches the pass's uniform on the next frame.
  await hotCase(plain, 'texture value (texture.leafCluster sheen 245 -> 200)', 'atlas/texture.ts', 'sheen: [235, 245, 165]', 'sheen: [235, 200, 165]', (b, a, c, s) =>
    s.includes('texture.leafCluster (1 rebuilt)') && c === 0 && b.leaf && a.leaf.version > b.leaf.version && a.leaf.sum !== b.leaf.sum
      ? true : `compiled ${c}, leaf ${JSON.stringify(b.leaf)} -> ${JSON.stringify(a.leaf)}`);
  await hotCase(plain, 'pass value (post.lens aperture 0.064 -> 0.05)', 'atlas/post.ts', "'post.lens': { aperture: 0.064", "'post.lens': { aperture: 0.05", (b, a, c, s) =>
    s.includes('post.lens (1 rebuilt)') && c === 0 && Math.abs(b.aperture - a.aperture - 0.014) < 1e-6
      ? true : `compiled ${c}, uAperture ${b.aperture} -> ${a.aperture}`);
  // Step 9: a plant kind's value on its live uniform, the sky entry on the live background, and the
  // shared moss colour on every stone that reads it (a material's mossTint multiplies it).
  await hotCase(plain, 'foliage value (foliage.broadleafCanopy translucency 0.22 -> 0.3)', 'atlas/foliage.ts', "translucency: 0.22,\n    palette: { hue: { oak: 0.11", "translucency: 0.3,\n    palette: { hue: { oak: 0.11", (b, a, c, s) =>
    /foliage\.broadleafCanopy \(\d+ rebuilt\)/.test(s) && c === 0 && Math.abs(b.canopySSS - 0.22) < 1e-6 && Math.abs(a.canopySSS - 0.3) < 1e-6
      ? true : `compiled ${c}, uFoliageSSS ${b.canopySSS} -> ${a.canopySSS}`);
  await hotCase(plain, 'sky value (light.classic sky zenith day 0x5b93d3 -> 0x8093d3)', 'atlas/light.ts', 'zenith: { day: 0x5b93d3', 'zenith: { day: 0x8093d3', (b, a, c, s) =>
    /light\.classic \(\d+ rebuilt\)/.test(s) && c === 0 && b.sky !== null && a.sky !== b.sky ? true : `compiled ${c}, sky zenith ${b.sky} -> ${a.sky}`);
  await hotCase(plain, 'shared moss (moss.color red 0.16 -> 0.1)', 'atlas/surface.ts', "'moss.color': [0.16, 0.24, 0.05]", "'moss.color': [0.1, 0.24, 0.05]", (b, a, c, s) =>
    /moss\.color \(\d+ rebuilt\)/.test(s) && b.stones.length > 0 && b.stones.every((x, i) => Math.abs(a.stones[i].mossR / x.mossR - 0.1 / 0.16) < 1e-5)
      ? true : `compiled ${c}, uMossCol.x ${b.stones.map((x) => x.mossR)} -> ${a.stones.map((x) => x.mossR)}`);
  // Step 11a: a river colour inside its shader text (two programs: the front and the back half of the
  // two-pass water, step 12b; the source holds it), and a
  // colour of the falling sheets (a ShaderMaterial of river.ts: its new text compiles one program).
  await hotCase(plain, 'water shader colour (water.river glint 1.5 -> 1.25)', 'atlas/water.ts', 'glint: [1.5, 1.38, 1.12]', 'glint: [1.25, 1.38, 1.12]', (b, a, c, s) =>
    s.includes('water.river (1 rebuilt)') && c === 2 && b.probed[0] === 0 && a.probed[0] === 2 && a.programs === b.programs + c
      ? true : `compiled ${c}, programs with the glint ${b.probed[0]} -> ${a.probed[0]}, programs ${b.programs} -> ${a.programs}`);
  await hotCase(plain, 'falls colour (water.curtain sheet deep 0.06 -> 0.03)', 'atlas/water.ts', 'sheet: { deep: [0.06, 0.5, 0.56]', 'sheet: { deep: [0.03, 0.5, 0.56]', (b, a, c, s) =>
    s.includes('water.curtain (1 rebuilt)') && c === 1 && b.probed[1] === 0 && a.probed[1] === 1 && a.programs === b.programs + c
      ? true : `compiled ${c}, programs with the sheet ${b.probed[1]} -> ${a.probed[1]}, programs ${b.programs} -> ${a.programs}`);
  // Step 11b: the roof colour slot (empty by default: nothing inserted) puts its text into the one
  // roof program, and a moss value of the roof texture refills the live roof map.
  await hotCase(plain, 'roof colour slot (surface.roof color)', 'atlas/surface.ts', "color: ''", "color: '// hot probe roof'", (b, a, c, s) =>
    s.includes('surface.roof (2 rebuilt)') && c >= 1 && b.probed[2] === 0 && a.probed[2] === 1 && a.programs === b.programs + c
      ? true : `compiled ${c}, programs with the slot text ${b.probed[2]} -> ${a.probed[2]}, programs ${b.programs} -> ${a.programs}`);
  await hotCase(plain, 'roof texture value (pbr.mossyRoof moss hollow 0.045 -> 0.08)', 'atlas/pbr.ts', 'hollow: [0.045,', 'hollow: [0.08,', (b, a, c, s) =>
    s.includes('pbr.mossyRoof (1 rebuilt)') && c === 0 && a.roofs.length === 2 && a.roofs.every((x, i) => x.texVersion > b.roofs[i].texVersion && x.texSum !== b.roofs[i].texSum)
      ? true : `compiled ${c}, roofs ${JSON.stringify(b.roofs)} -> ${JSON.stringify(a.roofs)}`);
  // Step 11c: the table's shadow shape. A reach gives the table new text (one program, with uReach);
  // the softness and the reach reach the live uniforms.
  await hotCase(plain, 'table shadow (table.shadow softness 1.15 -> 1.6, reach [0, 0] -> [-6, 0])', 'atlas/table.ts', 'softness: 1.15, reach: [0, 0]', 'softness: 1.6, reach: [-6, 0]', (b, a, c, s) =>
    s.includes('table.shadow (1 rebuilt)') && c === 1 && b.probed[3] === 0 && a.probed[3] === 1 && a.programs === b.programs + c &&
    b.table.reach === null && a.table.soft === 1.6 && a.table.reach?.[0] === -6 && a.table.reach?.[1] === 0
      ? true : `compiled ${c}, programs with uReach ${b.probed[3]} -> ${a.probed[3]}, table ${JSON.stringify(b.table)} -> ${JSON.stringify(a.table)}`);
  // Step 11d: a wood colour of a canvas texture (texture.oakPlank tint) repaints its live map, and only it.
  await hotCase(plain, 'wood texture colour (texture.oakPlank tint red 1.06 -> 1.2)', 'atlas/texture.ts', 'tint: [1.06, 0.9, 0.7]', 'tint: [1.2, 0.9, 0.7]', (b, a, c, s) => {
    const changed = Object.keys(b.maps).filter((k) => a.maps[k] && a.maps[k].version > b.maps[k].version && a.maps[k].sum !== b.maps[k].sum);
    const refilled = Object.keys(b.maps).filter((k) => a.maps[k] && a.maps[k].version > b.maps[k].version);
    return s.includes('texture.oakPlank (1 rebuilt)') && c === 0 && changed.length === 1 && refilled.length === 1
      ? true : `compiled ${c}, maps refilled ${refilled.length}, changed ${changed.length} of ${Object.keys(b.maps).length}`;
  });
  await plain.context().close();

  // Step 11b, in the modern scene: the green-roof tufts' material value on the live material.
  const modern = await openPage('&scene=modern');
  await hotCase(modern, 'Lambert matte value (matte.sedum color 0xffffff -> 0xa08452)', 'atlas/matte.ts', "'matte.sedum': { color: 0xffffff }", "'matte.sedum': { color: 0xa08452 }", (b, a, c, s) =>
    s.includes('matte.sedum (1 rebuilt)') && b.sedum === 'ffffff' && a.sedum === 'a08452' ? true : `compiled ${c}, sedum ${b.sedum} -> ${a.sedum}`);
  await modern.context().close();

  // Step 5b, in the train scene: a Lambert wood value (trestle struts and the fence share one
  // material), and a use tint, which repaints the coal's vertices in the merged train batch.
  const train = await openPage('&scene=train');
  await hotCase(train, 'atlas Lambert wood value (wood.silverTimber color 0x7f7d76 -> 0x8f7d76)', 'atlas/wood.ts', "'wood.silverTimber': { color: 0x7f7d76", "'wood.silverTimber': { color: 0x8f7d76", (b, a, c, s) =>
    s.includes('wood.silverTimber (1 rebuilt)') && c === 0 && n(b.lambertColors, '8f7d76') === 0 && n(a.lambertColors, '8f7d76') === 1 && n(a.lambertColors, '7f7d76') === n(b.lambertColors, '7f7d76') - 1
      ? true : `compiled ${c}, 7f7d76 ${n(b.lambertColors, '7f7d76')} -> ${n(a.lambertColors, '7f7d76')}, 8f7d76 -> ${n(a.lambertColors, '8f7d76')}`);
  await hotCase(train, 'use tint (train.coal 0x18181b -> 0x80181b)', 'atlas/uses.ts', "'train.coal': { batch: 'train.matte', tint: 0x18181b }", "'train.coal': { batch: 'train.matte', tint: 0x80181b }", (b, a, c, s) =>
    /train\.coal \(\d+ rebuilt\)/.test(s) && c === 0 && b.tinted[0] > 0 && b.tinted[1] === 0 && a.tinted[0] === 0 && a.tinted[1] === b.tinted[0]
      ? true : `compiled ${c}, vertices old/new tint ${b.tinted} -> ${a.tinted}`);
  await train.context().close();
} finally {
  restore();
  await browser.close();
  server.kill();
}

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.swap ? ` | ${r.swap} in ${r.swapMs} ms, ${r.compiled} compiled | back: ${r.back}` : ''}${r.why ? ` | ${r.why}` : ''}`);
const errors = logs.filter((l) => /PAGEERROR|\[hmr\] Failed|\[look\] no hot swap/.test(l.text));
for (const e of errors) console.log(`LOG ${e.text.slice(0, 200)}`);
console.log(`page loads: ${navs} (expected 4: one per page)`);
process.exit(results.every((r) => r.ok) && navs === 4 && errors.length === 0 ? 0 : 1);
