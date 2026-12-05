// Loads scenes on its own Vite dev server (beside the user's) and lists console errors and page errors.
// Use: node scratch/look/load_check.mjs [port] [query,query]  (default: classic, modern, train)
import { spawn } from 'node:child_process';
import { launch, ROOT } from '../perf/lib.mjs';
const port = Number(process.argv[2] ?? 5297);
const queries = (process.argv[3] ?? 'scene=classic,scene=modern,scene=train').split(',');
const server = spawn('npx', ['vite', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res, rej) => { server.stdout.on('data', (d) => { if (String(d).includes('Local')) res(); }); server.on('exit', rej); });
const { browser } = await launch();
let bad = 0;
try {
  for (const q of queries) {
    const page = await (await browser.newContext({ viewport: { width: 800, height: 600 } })).newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errs.push(`console: ${m.text()}`); });
    await page.goto(`http://localhost:${port}/?probe=1&${q}`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 180000 });
    await page.waitForTimeout(1500);
    console.log(`${q}: ${errs.length} errors${errs.length ? '\n  ' + errs.join('\n  ') : ''}`);
    bad += errs.length;
    await page.context().close();
  }
} finally {
  await browser.close();
  server.kill();
}
process.exit(bad ? 1 : 0);
