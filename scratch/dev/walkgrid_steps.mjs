// Experiment: the duration of each step of a walk grid made in the running page (classic).
// Use: node scratch/dev/walkgrid_steps.mjs [port=5293] [query]
import { spawn } from 'node:child_process';
import { ROOT, launch } from '../perf/lib.mjs';
const port = Number(process.argv[2] ?? 5293);
const { browser } = await launch();
const server = spawn('npx', ['vite', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((ok) => server.stdout.on('data', (d) => d.toString().includes('Local:') && ok()));
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  await page.goto(`http://localhost:${port}/?probe=1${process.argv[3] ?? ''}`);
  await page.waitForFunction(() => window.__SCENE_READY__ === true, null, { timeout: 240000 });
  await page.waitForTimeout(3000);
  for (let run = 0; run < 3; run++) {
    const r = await page.evaluate(async () => {
      const { buildWalkGridAsync } = await import('/src/scene/walkGrid.ts');
      const s = window.__SCENE__;
      const water = s.getObjectByName('riverSurface')?.material;
      const steps = [];
      let t = performance.now();
      await buildWalkGridAsync(window.__RENDERER__, s, { terrainMeshes: [], waterMaterial: water, ignoreSubtrees: ['sheepFlock', 'farmyardAnimals'] }, () => {
        steps.push(+(performance.now() - t).toFixed(1));
        return new Promise((ok) => requestAnimationFrame(() => setTimeout(() => { t = performance.now(); ok(); }, 0)));
      });
      steps.push(+(performance.now() - t).toFixed(1));
      return steps;
    });
    console.log(JSON.stringify(r));
  }
} finally {
  await browser.close();
  server.kill();
}
