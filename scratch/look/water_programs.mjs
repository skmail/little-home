// Step 12b check: which programs a water.river colour edit compiles (cache keys, the materials and
// meshes that use them), and the page's "[look]" console lines. Edits atlas/water.ts and restores it.
// Use: node scratch/look/water_programs.mjs [port]
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT, VIEW, launch } from '../perf/lib.mjs';

const port = Number(process.argv[2] ?? 5293);
const file = path.join(ROOT, 'src/look/atlas/water.ts');
const original = fs.readFileSync(file, 'utf8');
const FROM = 'glint: [1.5, 1.38, 1.12]';
const TO = 'glint: [1.25, 1.38, 1.12]';
if (!original.includes(FROM)) throw new Error('water.ts text changed');

const server = spawn('npx', ['vite', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((ok, fail) => {
  server.stdout.on('data', (d) => d.toString().includes('Local:') && ok());
  server.on('exit', (c) => fail(new Error(`vite exited ${c}`)));
});
const { browser } = await launch();
const logs = [];
try {
  const page = await (await browser.newContext({ viewport: VIEW })).newPage();
  page.on('console', (m) => m.text().includes('[look]') && logs.push(m.text()));
  await page.goto(`http://localhost:${port}/?probe=1`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 180000 });
  await page.waitForTimeout(1500);
  const ids = () => page.evaluate(() => window.__RENDERER__.info.programs.map((p) => p.id));
  const before = new Set(await ids());
  fs.writeFileSync(file, original.replace(FROM, TO));
  await page.waitForFunction(() => true);
  for (let i = 0; i < 100 && !logs.some((l) => l.includes('hot swap')); i++) await page.waitForTimeout(100);
  await page.waitForTimeout(1500);
  const report = await page.evaluate((old) => {
    const r = window.__RENDERER__;
    const users = new Map();
    window.__SCENE__.traverse((o) => {
      for (const m of [o.material ?? []].flat()) {
        const p = r.properties.get(m);
        for (const [key, prog] of p.programs ?? []) {
          if (old.includes(prog.id)) continue;
          (users.get(prog.id) ?? users.set(prog.id, []).get(prog.id)).push(`${o.name || o.type}/${m.type}${p.currentProgram === prog ? ' (current)' : ''}`);
        }
      }
    });
    return r.info.programs.filter((p) => !old.includes(p.id)).map((p) => ({ id: p.id, name: p.name, key: p.cacheKey.slice(0, 160) + ' … ' + p.cacheKey.slice(-120), users: users.get(p.id) ?? [] }));
  }, [...before]);
  console.log(JSON.stringify(report, null, 1));
  console.log(logs.join('\n'));
} finally {
  fs.writeFileSync(file, original);
  await browser.close();
  server.kill();
}
