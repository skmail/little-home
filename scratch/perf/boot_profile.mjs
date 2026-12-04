// Desktop boot CPU profile: where the main thread spends the load, under chosen builder functions.
// Needs an unminified build (names): vite build --minify false --outDir scratch/perf/dist_nomin
// Use: node scratch/perf/boot_profile.mjs <dist> <query> <root>[,<root>...] [--depth=2] [--top=12]
//   query  e.g. '&scene=modern' ('' for classic)
//   root   function names (buildArchitecture, buildLifeAndAtmosphere, ...): prints each root's total
//          and its heaviest descendants by inclusive time, down to --depth levels.
import fs from 'node:fs';
import path from 'node:path';
import { VIEW, launch } from './lib.mjs';

const args = process.argv.slice(2);
const flag = (n, d) => (args.find((a) => a.startsWith(`--${n}=`)) || `--${n}=${d}`).slice(n.length + 3);
const [distArg, query, rootsArg] = args.filter((a) => !a.startsWith('--'));
const dist = path.resolve(distArg);
const roots = rootsArg.split(',');
const maxDepth = +flag('depth', 2);
const top = +flag('top', 12);
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png' };

const { browser } = await launch();
try {
  const ctx = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.route('http://scene.local/**', async (route) => {
    const p = new URL(route.request().url()).pathname;
    const f = path.join(dist, p === '/' ? '/index.html' : p);
    if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
    else await route.fulfill({ status: 404, body: '' });
  });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
  await cdp.send('Profiler.start');
  await page.goto(`http://scene.local/?probe=1${query}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 180000 });
  const { profile } = await cdp.send('Profiler.stop');

  // Inclusive time per node from samples.
  const byId = new Map(profile.nodes.map((n) => [n.id, { ...n, self: 0, incl: 0, kids: n.children || [] }]));
  const dts = profile.timeDeltas;
  for (let i = 0; i < profile.samples.length; i++) byId.get(profile.samples[i]).self += (dts[i] || 0) / 1000;
  const incl = (n) => { n.incl = n.self + n.kids.reduce((a, k) => a + incl(byId.get(k)), 0); return n.incl; };
  const rootNode = byId.get(profile.nodes[0].id);
  incl(rootNode);
  const label = (n) => `${n.callFrame.functionName || '(anon)'}:${n.callFrame.lineNumber + 1}`;

  // Merge same-named descendants (a builder called from several places sums up).
  const collect = (n, depth, acc, prefix) => {
    if (depth > maxDepth) return;
    for (const k of n.kids) {
      const c = byId.get(k);
      const key = prefix + label(c);
      acc.set(key, (acc.get(key) ?? 0) + c.incl);
      collect(c, depth + 1, acc, prefix);
    }
  };
  for (const r of roots) {
    const nodes = [...byId.values()].filter((n) => n.callFrame.functionName === r);
    const total = nodes.reduce((a, n) => a + n.incl, 0);
    console.log(`\n${r}: ${total.toFixed(0)} ms inclusive (${nodes.length} call sites)`);
    const acc = new Map();
    for (const n of nodes) collect(n, 1, acc, '');
    [...acc.entries()].sort((a, b) => b[1] - a[1]).slice(0, top).forEach(([k, v]) => console.log(`  ${v.toFixed(0).padStart(6)} ms  ${k}`));
  }
} finally {
  await browser.close();
}
