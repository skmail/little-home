// Proves the look panel (docs/plan.md step 3) in the real app on its own Vite dev server: key L,
// sliders and pickers reach the live objects with no new program, keys typed in the panel stay
// there, "Save as effect" writes a new file (page reloads into ?effect=<name>), saves into the last
// effect in place, and refuses a hand-written or a non-last effect. Removes its own effect file.
// Use: node scratch/look/panel.mjs [port]
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { ROOT, VIEW, launch } from '../perf/lib.mjs';

const port = Number(process.argv[2] ?? 5292);
const NAME = 'panel-probe';
const FILE = path.join(ROOT, `src/look/effects/${NAME}.ts`);
const GRANITE = path.join(ROOT, 'src/look/effects/granite.ts');
if (fs.existsSync(FILE)) throw new Error(`${FILE} exists: remove it first`);
const graniteText = fs.readFileSync(GRANITE, 'utf8');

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
let logBeforeCleanup = '';
const check = (name, ok, why = '') => results.push({ name, ok: Boolean(ok), why: ok ? '' : why });

// Live state: the bank-stone materials as the renderer binds them, the grade uniform on the GPU,
// and the number of programs (three's ids grow with each compile).
const state = (page) =>
  page.evaluate(() => {
    const r = window.__RENDERER__;
    const gl = r.getContext();
    const progs = r.info.programs;
    const grade = progs.find((p) => gl.getUniformLocation(p.program, 'uGraniteCool') !== null);
    const loc = grade && gl.getUniformLocation(grade.program, 'uGraniteCool');
    const mats = new Set();
    window.__SCENE__.traverse((o) => o.material && !Array.isArray(o.material) && o.material.customProgramCacheKey?.().startsWith('triplanar_v6_rock_1') && mats.add(o.material));
    const stones = [...mats].map((m) => ({ roughness: m.roughness, color: m.color.getHexString(), topMoss: r.properties.get(m).uniforms?.uTopMoss?.value }));
    return { maxProgramId: Math.max(...progs.map((p) => p.id)), graniteCool: loc ? gl.getUniform(grade.program, loc) : null, stones, search: location.search };
  });

const row = (page, id, label) => page.locator('.look-entry').filter({ has: page.locator('h3', { hasText: new RegExp(`^${id.replace('.', '\\.')}$`) }) }).locator('.look-row').filter({ has: page.locator(`label:text-is("${label}")`) });
const status = (page) => page.locator('.look-status').textContent();
const until = async (fn, ms = 20000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
};

async function openPage(query) {
  const page = await (await browser.newContext({ viewport: VIEW })).newPage();
  page.on('console', (m) => logs.push({ text: m.text(), at: Date.now() }));
  page.on('pageerror', (e) => logs.push({ text: `PAGEERROR ${e.message}`, at: Date.now() }));
  page.on('framenavigated', (f) => f === page.mainFrame() && navs++);
  await page.goto(`http://localhost:${port}/?probe=1${query}`, { waitUntil: 'load' });
  await ready(page);
  return page;
}
const ready = async (page) => {
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 180000 });
  await page.waitForTimeout(1500);
};

try {
  // --- granite on top: sliders, pickers, uniforms, key isolation, refusals.
  const page = await openPage('&effect=granite');
  check('panel hidden at load', await page.locator('.look-panel').isHidden());
  await page.keyboard.press('KeyL');
  check('L opens the panel', await page.locator('.look-panel').isVisible());
  const ids = await page.locator('.look-entry h3').allTextContents();
  check('groups are the read ids with values', ['post.grade', 'stone.wetDark', 'stone.mossyGrey'].every((i) => ids.includes(i)) && !ids.some((i) => i.startsWith('glsl.')), ids.join(', '));
  check('no slider for a texture size', !ids.includes('pbr.naturalStone'), ids.join(', '));
  check('name prefilled with the last effect', (await page.locator('.look-save input').inputValue()) === 'granite');

  let before = await state(page);
  await row(page, 'stone.mossyGrey', 'roughness').locator('input[type=range]').fill('0.6');
  await page.waitForTimeout(600);
  let after = await state(page);
  check('slider: roughness on the live material, 0 programs', after.stones.some((s) => s.roughness === 0.6) && after.maxProgramId === before.maxProgramId, JSON.stringify(after.stones));
  check('slider: number field follows', (await row(page, 'stone.mossyGrey', 'roughness').locator('input[type=text]').inputValue()) === '0.6');
  check('changed row marked', await row(page, 'stone.mossyGrey', 'roughness').evaluate((e) => e.classList.contains('is-changed')));

  await row(page, 'stone.mossyGrey', 'topMoss').locator('input[type=text]').fill('0.42');
  await row(page, 'stone.mossyGrey', 'topMoss').locator('input[type=text]').press('Enter');
  await page.waitForTimeout(600);
  after = await state(page);
  check('number field: triplanar uniform live', after.stones.some((s) => s.topMoss === 0.42), JSON.stringify(after.stones));

  await row(page, 'stone.mossyGrey', 'color').locator('input[type=color]').fill('#c08040');
  await page.waitForTimeout(600);
  after = await state(page);
  check('picker: sRGB hex colour live', after.stones.some((s) => s.color === 'c08040'), JSON.stringify(after.stones));

  await row(page, 'post.grade', 'uGraniteCool').locator('input[type=range]').fill('0.3');
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(ROOT, 'scratch/look/shots/panel.png') });
  after = await state(page);
  check('slider: grade uniform on the GPU, 0 programs', Math.abs(after.graniteCool - 0.3) < 1e-6 && after.maxProgramId === before.maxProgramId, `${after.graniteCool}`);

  // Keys typed in the panel do not reach the game (t = day/night, m = sound, 1-5 = camera).
  await page.evaluate(() => {
    window.__KEYS_SEEN__ = 0;
    window.addEventListener('keydown', () => window.__KEYS_SEEN__++);
  });
  const nameField = page.locator('.look-save input');
  await nameField.fill('');
  await nameField.pressSequentially('tml-1');
  check('typed name keys stay in the panel', (await page.evaluate(() => window.__KEYS_SEEN__)) === 0 && (await nameField.inputValue()) === 'tml-1');

  await nameField.fill('granite');
  await page.locator('.look-primary').click();
  const refusedHand = await until(async () => /code or shader text/.test(await status(page)) && (await status(page)));
  check('refuses to write over a hand-written effect', refusedHand && fs.readFileSync(GRANITE, 'utf8') === graniteText, await status(page));

  // Reset: one row by its dot, then all.
  await row(page, 'post.grade', 'uGraniteCool').locator('.look-dot').click();
  await page.waitForTimeout(600);
  after = await state(page);
  const dotRow = row(page, 'post.grade', 'uGraniteCool');
  const rowInfo = { changed: await dotRow.evaluate((e) => e.className), field: await dotRow.locator('input[type=text]').inputValue(), status: await status(page) };
  check('row reset returns to the effect value', Math.abs(after.graniteCool - 0.8) < 1e-6, `${after.graniteCool} ${JSON.stringify(rowInfo)}`);
  await page.locator('.look-plain').click();
  await page.waitForTimeout(600);
  after = await state(page);
  check('reset all returns to the stack', after.stones.every((s) => s.roughness !== 0.6 && s.color !== 'c08040') && (await page.locator('.look-row.is-changed').count()) === 0, JSON.stringify(after.stones));
  check('no compile from any panel edit', after.maxProgramId === before.maxProgramId, `${before.maxProgramId} -> ${after.maxProgramId}`);

  await page.keyboard.press('KeyL'); // focus is on the Reset button: L still closes
  check('L closes the panel', await page.locator('.look-panel').isHidden());
  await page.context().close();

  // --- default look: save as a new effect, then save into it.
  const plain = await openPage('');
  await plain.keyboard.press('KeyL');
  check('name empty with no effect', (await plain.locator('.look-save input').inputValue()) === '');
  await row(plain, 'stone.mossyGrey', 'roughness').locator('input[type=range]').fill('0.5');
  await row(plain, 'stone.mossyGrey', 'mossColor').locator('input[type=color]').fill('#336600');
  await plain.waitForTimeout(400);
  const navsBefore = navs;
  await plain.locator('.look-save input').fill(NAME);
  await plain.locator('.look-primary').click();
  await until(async () => navs > navsBefore, 20000);
  await ready(plain);
  after = await state(plain);
  const saved = fs.existsSync(FILE) ? fs.readFileSync(FILE, 'utf8') : '';
  console.log(`--- ${NAME}.ts after the first save:\n${saved}---`);
  check('new effect: file written by the panel', saved.startsWith('// Saved by the look panel') && saved.includes("'stone.mossyGrey'") && saved.includes('roughness: 0.5'));
  check('new effect: reloads into ?effect=<name>', after.search.includes(`effect=${NAME}`), after.search);
  check('new effect: the look is the file', after.stones.some((s) => s.roughness === 0.5), JSON.stringify(after.stones));
  check('new effect: panel open again, no edits', (await plain.locator('.look-panel').isVisible()) && (await plain.locator('.look-row.is-changed').count()) === 0);
  let tscOut = '';
  try {
    execFileSync('npx', ['tsc', '-p', '.'], { cwd: ROOT, stdio: 'pipe' });
  } catch (e) {
    tscOut = String(e.stdout);
  }
  check('new effect: file passes tsc', tscOut === '', tscOut.slice(0, 300));

  check('name prefilled with the new effect', (await plain.locator('.look-save input').inputValue()) === NAME);
  const navsMid = navs;
  before = await state(plain);
  await row(plain, 'stone.mossyGrey', 'roughness').locator('input[type=range]').fill('0.7');
  await row(plain, 'stone.wetDark', 'envMapIntensity').locator('input[type=text]').fill('1.1');
  await row(plain, 'stone.wetDark', 'envMapIntensity').locator('input[type=text]').press('Enter');
  await plain.waitForTimeout(400);
  await plain.locator('.look-primary').click();
  const cleared = await until(async () => (await plain.locator('.look-row.is-changed').count()) === 0 && /Saved/.test(await status(plain)));
  await plain.waitForTimeout(800);
  after = await state(plain);
  const saved2 = fs.readFileSync(FILE, 'utf8');
  console.log(`--- ${NAME}.ts after saving into it:\n${saved2}---`);
  check('save into the last effect: in place, no reload', navs === navsMid && cleared, `navs ${navsMid} -> ${navs}, status ${await status(plain)}`);
  check('save into the last effect: file merged', saved2.includes('roughness: 0.7') && saved2.includes('envMapIntensity: 1.1') && saved2.includes('mossColor'));
  check('save into the last effect: look kept, 0 programs', after.stones.some((s) => s.roughness === 0.7) && after.maxProgramId === before.maxProgramId, JSON.stringify(after.stones));

  await row(plain, 'stone.mossyGrey', 'roughness').locator('input[type=range]').fill('0.9');
  await plain.locator('.look-save input').fill('granite');
  await plain.locator('.look-primary').click();
  check('refuses an existing effect that is not last', /exists/.test(await status(plain)) && fs.readFileSync(GRANITE, 'utf8') === graniteText, await status(plain));
  await plain.context().close();
  // Before cleanup: deleting the probe's file makes Vite log a reload of its own.
  logBeforeCleanup = serverLog;
} finally {
  if (fs.existsSync(FILE)) fs.unlinkSync(FILE);
  await browser.close();
  server.kill();
}

// The panel's own new file must not make Vite reload the page as well (the race the look-save hook stops).
check('no Vite page reload', logBeforeCleanup !== '' && !/page reload/.test(logBeforeCleanup), logBeforeCleanup.match(/.*page reload.*/g)?.join(' | ') ?? 'run did not finish');
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.why ? ` | ${r.why}` : ''}`);
const errors = logs.filter((l) => /PAGEERROR|\[hmr\] Failed|\[look\] no hot swap|panel edit failed/.test(l.text));
for (const e of errors) console.log(`LOG ${e.text.slice(0, 200)}`);
console.log(`page loads: ${navs} (expected 3: two pages and the reload into the new effect)`);
process.exit(results.every((r) => r.ok) && navs === 3 && errors.length === 0 ? 0 : 1);
