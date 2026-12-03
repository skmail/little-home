// Walks the first-person player along the rail ties on the high bridges and reports any fall.
// Use: node scratch/rail/walk_ties.mjs <distDir>
// Fails (exit 1) if the feet drop more than 5 cm below the tie tops anywhere on the walk.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const distDir = path.resolve(process.argv[2]);
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const executablePath = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'],
});
let failed = false;
try {
  const page = await (await browser.newContext({ viewport: { width: 800, height: 450 } })).newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  await page.route('http://scene.local/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const filePath = path.join(distDir, pathname === '/' ? '/index.html' : pathname);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      await route.fulfill({ status: 200, contentType: mime[path.extname(filePath)] || 'application/octet-stream', body: fs.readFileSync(filePath) });
    } else await route.fulfill({ status: 404, body: 'Not found' });
  });
  await page.goto('http://scene.local/?capture=1&scene=train&control=first', { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true && !!window.__FP__, { timeout: 60000 });

  const result = await page.evaluate(() => {
    const scene = window.__SCENE__;
    const fp = window.__FP__;
    let ties = null;
    scene.traverse((o) => { if (o.name === 'railwaySleepers') ties = o; });
    const m = new ties.matrix.constructor();
    const v = new ties.position.constructor();
    ties.updateMatrixWorld(true);
    const box = ties.geometry.boundingBox || (ties.geometry.computeBoundingBox(), ties.geometry.boundingBox);
    const tieTop = (i) => {
      ties.getMatrixAt(i, m);
      m.premultiply(ties.matrixWorld);
      return v.set(0, box.max.y, 0).applyMatrix4(m).clone();
    };
    // The three longest runs of ties at least 0.8 m above the ground are the bridges.
    const n = ties.count;
    const tops = Array.from({ length: n }, (_, i) => tieTop(i));
    const runs = [];
    let start = -1;
    for (let i = 0; i < n; i++) {
      const high = tops[i].y > 2.2;
      if (high && start < 0) start = i;
      if ((!high || i === n - 1) && start >= 0) { runs.push([start, i - 1]); start = -1; }
    }
    runs.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]));
    const out = [];
    for (const [a, b] of runs.slice(0, 3)) {
      const i0 = a + 4;
      const i1 = Math.min(b - 4, i0 + 40);
      if (i1 <= i0) continue;
      const p0 = tops[i0];
      fp.setPose(p0.x, p0.y, p0.z, 0, 0);
      let worstDrop = 0;
      let k = i0;
      let steps = 0;
      while (k < i1 && steps < 2000) {
        const st = fp.getState();
        // Nearest tie ahead decides the heading and the expected floor.
        while (k < i1 && Math.hypot(tops[k].x - st.x, tops[k].z - st.z) < 0.12) k++;
        const t = tops[k];
        const yaw = Math.atan2(-(t.x - st.x), -(t.z - st.z));
        fp.setPose(st.x, st.y, st.z, yaw, 0);
        fp.stepInput(1 / 60, { forward: 1 });
        const s2 = fp.getState();
        // Expected floor: the tie top under the feet (all ties of a run sit on the same plane locally).
        const near = tops[Math.max(i0, k - 1)];
        worstDrop = Math.max(worstDrop, near.y - s2.y);
        steps++;
      }
      out.push({ run: [a, b], walkedTies: k - i0, steps, startY: +p0.y.toFixed(3), worstDropCm: +(worstDrop * 100).toFixed(1) });
    }
    return out;
  });
  for (const r of result) {
    console.log(JSON.stringify(r));
    if (r.worstDropCm > 5) failed = true;
  }
  console.log(failed ? 'FAIL: walker fell between the ties' : 'PASS: walker stayed on the ties');
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
