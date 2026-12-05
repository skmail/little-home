// End-to-end check of the game bridge (docs/game-bridge.md), on its own dev server and a headless
// game, so the user's open game gets nothing. Drives tools/claude-bridge/mcp.mjs over stdio, as
// Claude Code does. Puts scratch/claude-bridge/server.json back as it found it.
// Use: node scratch/bridge/bridge_check.mjs [port]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, VIEW, launch } from '../perf/lib.mjs';

const port = Number(process.argv[2] ?? 5293);
const SERVER_FILE = path.join(ROOT, 'scratch/claude-bridge/server.json');
const serverBefore = fs.existsSync(SERVER_FILE) ? fs.readFileSync(SERVER_FILE, 'utf8') : null;
const SET = 'bridgecheck';
const VARIANT_DIR = path.join(ROOT, 'src/dev/variants', SET);
const results = [];
const check = (name, ok, why = '') => results.push({ name, ok: !!ok, why });

// A variant that makes one visible change: a red cube at a known point.
fs.mkdirSync(VARIANT_DIR, { recursive: true });
fs.writeFileSync(
  path.join(VARIANT_DIR, 'cube.ts'),
  `import type { Variant } from '../../variantApi';
export default {
  label: 'Check cube',
  apply(ctx) {
    const { THREE } = ctx;
    const cube = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.6), new THREE.MeshBasicMaterial({ color: 0xff0000 }));
    cube.name = 'bridgeCheckCube';
    ctx.add(cube, { at: ctx.groundAt(0, 0, 0.3) });
  },
} satisfies Variant;
`
);

const server = spawn('npx', ['vite', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((ok, fail) => {
  server.stdout.on('data', (d) => d.toString().includes('Local:') && ok());
  server.on('exit', (c) => fail(new Error(`vite exited ${c}`)));
});

// A second dev server leaves the file to the live one (the user's).
if (serverBefore !== null) {
  const pid = JSON.parse(serverBefore).pid;
  let alive = false;
  try { process.kill(pid, 0); alive = true; } catch {}
  const now = fs.readFileSync(SERVER_FILE, 'utf8');
  check('a second dev server keeps server.json', !alive || now === serverBefore, alive ? `${serverBefore} -> ${now}` : 'no live server before: not tested');
}

// The MCP server, spoken to line by line in JSON-RPC.
const mcp = spawn('node', ['tools/claude-bridge/mcp.mjs'], { cwd: ROOT, env: { ...process.env, GAME_URL: `http://localhost:${port}` }, stdio: ['pipe', 'pipe', 'inherit'] });
let buf = '';
const waiting = new Map();
mcp.stdout.on('data', (d) => {
  buf += d;
  for (let i; (i = buf.indexOf('\n')) >= 0; ) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    waiting.get(msg.id)?.(msg);
    waiting.delete(msg.id);
  }
});
let rpcId = 1;
const rpc = (method, params = {}) =>
  new Promise((ok) => {
    const id = rpcId++;
    waiting.set(id, ok);
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
const call = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result;

const { browser } = await launch();
try {
  await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'bridge-check', version: '1' } });
  const tools = (await rpc('tools/list')).result.tools.map((t) => t.name);
  check('tools/list', ['game_show_variant', 'game_notify', 'game_focus', 'game_screenshot', 'game_clear_variants'].every((t) => tools.includes(t)), tools.join(','));

  const noGame = await call('game_notify', { title: 'nobody' });
  check('no game open: a clear error', noGame.isError && /not open/.test(noGame.content[0].text), noGame.content[0].text);

  const page = await (await browser.newContext({ viewport: VIEW })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://localhost:${port}/?probe=1`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 180000 });
  await page.waitForTimeout(1500);
  const cubes = () => page.evaluate(() => { let n = 0; window.__SCENE__.traverse((o) => o.name === 'bridgeCheckCube' && o.visible && n++); return n; });

  const shown = await call('game_show_variant', { set: SET, module: `src/dev/variants/${SET}/cube.ts`, label: 'Check cube', show_now: true });
  await page.waitForTimeout(1500);
  check('show_variant applies it', !shown.isError && (await cubes()) === 1, `${shown.content[0].text}, cubes ${await cubes()}`);

  const shot = await call('game_screenshot', {});
  const img = shot.content?.find((c) => c.type === 'image');
  check('screenshot returns an image', !shot.isError && img && img.data.length > 10000, shot.isError ? shot.content[0].text : `${img?.mimeType} ${img?.data.length} b64 chars`);

  const cleared = await call('game_clear_variants', { set: SET });
  await page.waitForTimeout(800);
  check('clear removes it', !cleared.isError && (await cubes()) === 0, `${cleared.content[0].text}, cubes ${await cubes()}`);

  check('no page errors', errors.length === 0, errors.join(' | '));
} finally {
  await browser.close();
  mcp.kill();
  server.kill();
  fs.rmSync(VARIANT_DIR, { recursive: true, force: true });
  if (serverBefore !== null) fs.writeFileSync(SERVER_FILE, serverBefore);
}
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.why ? ` | ${r.why}` : ''}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
