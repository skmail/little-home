// Can the picker hit the flying animals? three's InstancedMesh.raycast tests the bounds it stored at
// the first raycast; the birds, butterflies and dragonflies move every frame, so stale bounds miss
// them. Steps: one raycast (the "first pick"), wait 8 s, then a camera ray at the centre of each
// instance. Prints hits / count per mesh. Use: node scratch/dev/bird_pick.mjs [port=5291]
import { spawn } from 'node:child_process';
import { ROOT, launch } from '../perf/lib.mjs';

const port = Number(process.argv[2] ?? 5291);
const server = spawn('npx', ['vite', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res) => server.stdout.on('data', (d) => String(d).includes('Local') && res()));
const { browser } = await launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  await page.goto(`http://localhost:${port}/?probe=1`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, null, { timeout: 240000 });
  const names = ['soaringBirdFlocks', 'meadowButterflies', 'riverDragonflies'];
  await page.evaluate(async () => {
    const T = await import('/node_modules/three/build/three.module.js');
    window.__T = T;
    const scene = window.__ANIMALS__.scene;
    // The first pick of the session: any ray through the scene.
    new T.Raycaster(new T.Vector3(0, 30, 0), new T.Vector3(0, -1, 0)).intersectObject(scene, true);
  });
  await page.waitForTimeout(8000);
  const out = await page.evaluate((names) => {
    const T = window.__T;
    const scene = window.__ANIMALS__.scene;
    const res = {};
    scene.traverse((o) => {
      if (!o.isInstancedMesh || !names.includes(o.name)) return;
      let hits = 0;
      const m = new T.Matrix4();
      const p = new T.Vector3();
      const from = new T.Vector3(0, 12, 14);
      for (let i = 0; i < o.count; i++) {
        o.getMatrixAt(i, m);
        p.setFromMatrixPosition(m).applyMatrix4(o.matrixWorld);
        const ray = new T.Raycaster(from, p.clone().sub(from).normalize());
        if (ray.intersectObject(o, false).some((h) => h.instanceId === i)) hits++;
      }
      res[o.name] = `${hits}/${o.count}`;
    });
    return res;
  }, names);
  console.log(JSON.stringify(out));
} finally {
  await browser.close();
  server.kill();
}
