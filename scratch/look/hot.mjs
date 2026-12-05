// Proves the look hot swap (docs/plan.md step 2) in the real app on its own Vite dev server: each
// case edits one look file, waits for the "[look] hot swap" line, checks the live object (GPU
// uniform, material value, texture bytes) and the programs compiled, then restores the file and
// waits for the swap back. Fails when the page navigates more than once (a reload) or a check fails.
// Use: node scratch/look/hot.mjs [port]   (files are restored even on failure; a copy sits in scratch/look/hot_backup/)
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT, VIEW, launch } from '../perf/lib.mjs';

const port = Number(process.argv[2] ?? 5291);
const BACKUP = path.join(ROOT, 'scratch/look/hot_backup');
const src = (f) => path.join(ROOT, 'src/look', f);

const server = spawn('npx', ['vite', '--port', String(port), '--strictPort'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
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

// Live state: programs (three's ids grow with each compile), the grade uniform as the GPU holds
// it, and the river stone materials as the renderer binds them.
const state = (page) =>
  page.evaluate(() => {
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
      return { roughness: m.roughness, topMoss: u?.uTopMoss?.value, texVersion: tex?.version, texSum: sum };
    });
    return { maxProgramId: Math.max(...progs.map((p) => p.id)), programs: progs.length, graniteCool: loc ? gl.getUniform(grade.program, loc) : null, stones };
  });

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
  results.push({ name, swap: swap.text, swapMs: swap.ms, compiled, ok: verdict === true, why: verdict === true ? '' : verdict, back: back.text });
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
    s.includes('glsl.grade.grain (1 rebuilt)') && c === 1 && a.programs === b.programs ? true : `compiled ${c}, programs ${b.programs}->${a.programs}`);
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
    s.includes('glsl.grade.grain (1 rebuilt)') && c === 1 && a.programs === b.programs ? true : `compiled ${c}, programs ${b.programs}->${a.programs}`);
  await plain.context().close();
} finally {
  restore();
  await browser.close();
  server.kill();
}

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.swap ? ` | ${r.swap} in ${r.swapMs} ms, ${r.compiled} compiled | back: ${r.back}` : ''}${r.why ? ` | ${r.why}` : ''}`);
const errors = logs.filter((l) => /PAGEERROR|\[hmr\] Failed|\[look\] no hot swap/.test(l.text));
for (const e of errors) console.log(`LOG ${e.text.slice(0, 200)}`);
console.log(`page loads: ${navs} (expected 2: one per page)`);
process.exit(results.every((r) => r.ok) && navs === 2 && errors.length === 0 ? 0 : 1);
