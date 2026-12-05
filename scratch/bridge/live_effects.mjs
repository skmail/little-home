// Live effect switch (setEffects, src/look/layer.ts) on its own dev server: for each effect, from the
// default look, which changed ids no watcher applies (those force a reload), and how many programs
// compile. With --shots, also compares the live-swapped page's look state (programs, values) with a
// page loaded with ?effect=, and writes both frames side by side (scratch/bridge/live_<effect>.jpg).
// Use: node scratch/bridge/live_effects.mjs [effect,effect] [--port=5294] [--scenes=a,b] [--shots]   (default: every scene)
import { spawn } from 'node:child_process';
import sharp from 'sharp';
import { ROOT, SCENES, VIEW, launch } from '../perf/lib.mjs';

const args = process.argv.slice(2);
const flag = (k, d) => (args.find((a) => a.startsWith(`--${k}=`)) ?? `--${k}=${d}`).split('=')[1];
const effects = (args.find((a) => !a.startsWith('--')) ?? 'granite,amberink,goldenEvening').split(',');
const port = Number(flag('port', 5294));
const scenes = flag('scenes', SCENES.join(',')).split(',');
let scene = scenes[0];
const shots = args.includes('--shots');

const open = async (query) => {
  const page = await (await browser.newContext({ viewport: VIEW })).newPage();
  await page.goto(`http://localhost:${port}/?probe=1&scene=${scene}${query}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 180000 });
  await page.waitForTimeout(1000);
  return page;
};
// The same camera and frame times on every page, as imgdiff.mjs does: the page's own loop stops,
// the first page's camera is used on the others.
let cam = null;
const frame = async (page) => {
  cam = await page.evaluate((cam) => {
    window.requestAnimationFrame = () => 0;
    const c = window.__CAMERA__;
    const d = c.getWorldDirection(c.position.clone());
    const use = cam ?? [c.position.x, c.position.y, c.position.z, c.position.x + d.x * 20, c.position.y + d.y * 20, c.position.z + d.z * 20, c.fov];
    for (let k = 0; k < 90; k++) {
      window.__SET_CAMERA__(...use);
      window.__STEP_FRAME__(10000 + k * (1000 / 60));
    }
    return use;
  }, cam);
  return sharp(await page.screenshot({ type: 'png' })).raw().toBuffer({ resolveWithObject: true });
};
// The look state of a page: for each drawn material, its program source and its look values
// (colours, numbers, uniforms; time- and walker-driven uniforms left out), and the scene's sky.
const state = (page) =>
  page.evaluate(() => {
    const r = window.__RENDERER__;
    const gl = r.getContext();
    const h = (t) => { let x = 2166136261; for (let i = 0; i < t.length; i++) x = Math.imul(x ^ t.charCodeAt(i), 16777619); return (x >>> 0).toString(16); };
    const src = (p) => p && gl.getAttachedShaders(p.program).map((x) => h(gl.getShaderSource(x))).join('+');
    const num = (v) => (typeof v === 'number' ? +v.toFixed(4) : v?.isColor || v?.isVector2 || v?.isVector3 || v?.isVector4 ? v.toArray().map((n) => +n.toFixed(4)) : undefined);
    const SKIP = /time|wind|player|gust|scroll|night|sun|cam|res|texel|flow|sim|wake|backdrop|proj|focus|optics|hero|push|tilt/i;
    const out = new Set();
    window.__SCENE__.traverse((o) => {
      for (const m of [o.material].flat()) {
        if (!m) continue;
        const p = r.properties.get(m);
        const vals = ['color', 'emissive', 'roughness', 'metalness', 'opacity'].map((k) => `${k}=${JSON.stringify(num(m[k]))}`);
        const u = m.isShaderMaterial ? m.uniforms : p.uniforms ?? {};
        const uv = Object.keys(u).filter((k) => !SKIP.test(k) && num(u[k]?.value) !== undefined).sort().map((k) => `${k}=${JSON.stringify(num(u[k].value))}`);
        out.add(`${m.type} prog=${src(p.currentProgram)} ${vals.join(' ')} ${uv.join(' ')}`);
      }
    });
    out.add(`sky=${window.__SCENE__.getObjectByName('sky')?.material.uniforms.uZenith.value.getHexString()}`);
    return [...out].sort();
  });
// The state twice, 30 frames apart: a value that changes on its own (a pose, a flicker) is moving
// state, not look, and is left out.
const steadyState = async (page) => {
  const a = await state(page);
  await page.evaluate(() => { for (let k = 0; k < 30; k++) window.__STEP_FRAME__(12000 + k * (1000 / 60)); });
  const b = await state(page);
  const tok = (l) => new Set(l.flatMap((x) => x.split(' ')));
  const tb = tok(b);
  const moving = new Set([...tok(a)].filter((t) => !tb.has(t)).map((t) => t.split('=')[0]));
  return a.map((x) => x.split(' ').filter((t) => !moving.has(t.split('=')[0]) || t.startsWith('prog=')).join(' '));
};
// A material not drawn since the swap has no program yet (it compiles when it comes into view):
// it is compared by the material's own values alone (its uniforms do not exist yet).
// The first token of a name is the material's own value; a later one is a uniform of that name.
const noProg = (x) => {
  const seen = new Set();
  return x.split(' ').filter((t, i) => {
    const k = t.split('=')[0];
    if (i > 0 && (!/^(color|emissive|roughness|metalness|opacity)$/.test(k) || seen.has(k))) return false;
    seen.add(k);
    return true;
  }).join(' ');
};
const compare = (a, b) => {
  const sa = new Set(a);
  const sb = new Set(b);
  const undrawn = a.filter((x) => x.includes(' prog=undefined'));
  const bValues = b.filter((x) => !sa.has(x)).map(noProg);
  const onlyLive = a.filter((x) => !sb.has(x) && !(x.includes(' prog=undefined') && bValues.includes(noProg(x))));
  const matched = new Set(undrawn.map(noProg));
  const onlyLoaded = b.filter((x) => !sa.has(x) && !matched.has(noProg(x)));
  return { onlyLive, onlyLoaded, undrawn: undrawn.length };
};

const { browser } = await launch();
const server = spawn('npx', ['vite', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((ok, fail) => {
  server.stdout.on('data', (d) => d.toString().includes('Local:') && ok());
  server.on('exit', (c) => fail(new Error(`vite exited ${c}`)));
});
let failed = false;
try {
  for (scene of scenes) for (const name of effects) {
    const page = await (await browser.newContext({ viewport: VIEW })).newPage();
    const errors = [];
    let navs = 0;
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('framenavigated', (f) => f === page.mainFrame() && navs++);
    await page.goto(`http://localhost:${port}/?probe=1&scene=${scene}`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 180000 });
    await page.waitForTimeout(1000);
    const r = await page.evaluate(async (n) => {
      const ids = (p) => Math.max(...window.__RENDERER__.info.programs.map((x) => x.id));
      const before = ids();
      const t0 = performance.now();
      const { setEffects } = await import('/src/look/layer.ts');
      const { unwatched } = await setEffects([n]);
      const ms = performance.now() - t0;
      await new Promise((ok) => setTimeout(ok, 1200));
      const { unwatched: back } = await setEffects([]);
      await new Promise((ok) => setTimeout(ok, 800));
      return { unwatched, ms: Math.round(ms), compiled: ids() - before, back };
    }, name);
    const ok = r.unwatched.length === 0 && r.back.length === 0 && errors.length === 0 && navs === 1;
    failed ||= !ok;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${scene} ${name}: swap ${r.ms} ms, ${r.compiled} programs compiled (there and back)` +
      `${r.unwatched.length ? `, no watcher: ${r.unwatched.join(', ')}` : ''}${r.back.length ? `, back: ${r.back.join(', ')}` : ''}` +
      `${errors.length ? `, errors: ${errors.join(' | ')}` : ''}${navs !== 1 ? `, page loads ${navs}` : ''}`);
    if (shots) {
      // Live: from the default look to the effect in the running page; loaded: ?effect= in the URL.
      await page.evaluate(async (n) => (await import('/src/look/layer.ts')).setEffects([n]), name);
      await page.waitForTimeout(1500);
      cam = null;
      const live = await frame(page);
      const liveState = await steadyState(page);
      const loaded = await open(`&effect=${name}`);
      const a = await frame(loaded);
      const c = compare(liveState, await steadyState(loaded));
      const same = c.onlyLive.length === 0 && c.onlyLoaded.length === 0;
      failed ||= !same;
      console.log(`${same ? 'PASS' : 'FAIL'} ${scene} ${name}: live vs loaded, ${liveState.length} material states, ${c.onlyLive.length} only live, ${c.onlyLoaded.length} only loaded, ${c.undrawn} not drawn since the swap`);
      // Pairs by material type and program: only the values that differ.
      const pool = [...c.onlyLoaded];
      for (const x of c.onlyLive) {
        const key = x.split(' ').slice(0, 2).join(' ');
        const i = pool.findIndex((y) => y.startsWith(key));
        const y = i >= 0 ? pool.splice(i, 1)[0] : '';
        const ty = new Set(y.split(' '));
        const tx = new Set(x.split(' '));
        console.log(`  ${key.slice(0, 60)}: live ${x.split(' ').filter((t) => !ty.has(t)).join(' ')} | loaded ${y.split(' ').filter((t) => !tx.has(t)).join(' ')}`);
      }
      for (const y of pool) console.log(`  only loaded: ${y.slice(0, 200)}`);
      // Live left, loaded right.
      const w = live.info.width;
      await sharp({ create: { width: w * 2, height: live.info.height, channels: 3, background: '#000' } })
        .composite([{ input: live.data, raw: live.info, left: 0, top: 0 }, { input: a.data, raw: a.info, left: w, top: 0 }])
        .png().toBuffer()
        .then((buf) => sharp(buf).resize(1400).jpeg({ quality: 80 }).toFile(`${ROOT}/scratch/bridge/live_${scene}_${name}.jpg`));
      await loaded.context().close();
    }
    await page.context().close();
  }
} finally {
  await browser.close();
  server.kill();
}
process.exit(failed ? 1 : 0);
