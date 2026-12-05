// Capture a screenshot from an exact camera pose (orbit or first-person) without touching the user's browser.
// Usage:
//   node scratch/look/cam_shot.mjs --debug scratch/claude-bridge/<file>.md --out scratch/out/<name>.jpg [--orbit scratch/out/orbit.jpg]
//   node scratch/look/cam_shot.mjs --from x,y,z --to x,y,z [--fov 62] [--query "effect=granite&control=first"] --out scratch/out/<name>.jpg
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { launch, ROOT } from '../perf/lib.mjs';

const args = new Map();
for (let i = 2; i < process.argv.length; i++) {
  const k = process.argv[i];
  if (k.startsWith('--')) args.set(k.slice(2), process.argv[++i]);
}

let from = args.get('from')?.split(',').map(Number);
let to = args.get('to')?.split(',').map(Number);
let fov = Number(args.get('fov') ?? 62);
let query = args.get('query') ?? '';
let control = new URLSearchParams(query).get('control') ?? 'orbit';
const out = path.resolve(ROOT, args.get('out') ?? 'scratch/out/cam_shot.jpg');
const orbitOut = args.get('orbit') ? path.resolve(ROOT, args.get('orbit')) : null;
const port = Number(args.get('port') ?? 5299);

if (args.has('debug')) {
  const md = fs.readFileSync(path.resolve(ROOT, args.get('debug')), 'utf8');
  const pick = (re) => md.match(re)?.[1]?.trim();
  from ??= pick(/^camera:\s*(.+)$/m)?.split(',').map(Number);
  to ??= pick(/^looking at:\s*(.+)$/m)?.split(',').map(Number);
  const f = pick(/^fov:\s*([\d.]+)/m);
  if (f && !args.has('fov')) fov = Number(f);
  const u = pick(/^url:\s*(.+)$/m);
  if (u && !args.has('query')) query = new URL(u).search.replace(/^\?/, '');
  control = pick(/^control:\s*(\w+)/m) ?? control;
}
if (!from || !to) {
  console.error('Give --debug <md> or --from x,y,z --to x,y,z');
  process.exit(1);
}
fs.mkdirSync(path.dirname(out), { recursive: true });
if (orbitOut) fs.mkdirSync(path.dirname(orbitOut), { recursive: true });

const server = spawn('npx', ['vite', '--port', String(port), '--strictPort', '--bypass-lock'], {
  cwd: ROOT,
  stdio: ['ignore', 'pipe', 'pipe'],
});
await new Promise((res, rej) => {
  server.stdout.on('data', (d) => { if (String(d).includes('Local')) res(); });
  server.on('exit', rej);
});
const { browser } = await launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 644 } });
  const search = query ? `?${query}` : '';
  if (control === 'first') {
    const [fx, fy, fz] = from;
    const [tx, ty, tz] = to;
    const yaw = Math.atan2(-(tx - fx), -(tz - fz));
    const pitch = Math.atan2(ty - fy, Math.hypot(tx - fx, tz - fz));
    await ctx.addInitScript(({ search, from, fov, yaw, pitch }) => {
      sessionStorage.setItem('little-home:reload-state', JSON.stringify({
        savedAt: Date.now(),
        search,
        camera: { position: from, quaternion: [0, 0, 0, 1], fov },
        walker: { x: from[0], y: from[1] - 0.5, z: from[2], yaw, pitch },
        night: { blend: 0, toNight: false },
        sound: { audio: 'muted', music: 'muted' },
      }));
    }, { search, from, fov, yaw, pitch });
  }
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(`console: ${m.text()}`); });

  const url = control === 'first'
    ? `http://localhost:${port}/${search}`
    : `http://localhost:${port}/?probe=1${query ? `&${query}` : ''}`;
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 180000 });
  if (control === 'first') {
    await page.waitForTimeout(800);
  } else {
    await page.evaluate(({ from, to, fov }) => {
      for (let k = 0; k < 10; k++) {
        window.__SET_CAMERA__(from[0], from[1], from[2], to[0], to[1], to[2], fov);
        window.__STEP_FRAME__(10000 + k * (1000 / 60));
      }
    }, { from, to, fov });
  }
  await page.screenshot({ path: out, type: 'jpeg', quality: 92 });
  console.log('saved:', path.relative(ROOT, out), 'errors:', errs.length, errs.length ? errs : '');
  await ctx.close();

  if (orbitOut) {
    const octx = await browser.newContext({ viewport: { width: 1280, height: 644 } });
    const opage = await octx.newPage();
    await opage.goto(`http://localhost:${port}/?probe=1`, { waitUntil: 'load' });
    await opage.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 180000 });
    await opage.evaluate(() => {
      for (let k = 0; k < 10; k++) window.__STEP_FRAME__(10000 + k * (1000 / 60));
    });
    await opage.screenshot({ path: orbitOut, type: 'jpeg', quality: 92 });
    console.log('saved:', path.relative(ROOT, orbitOut));
    await octx.close();
  }
} finally {
  await browser.close();
  server.kill();
}
