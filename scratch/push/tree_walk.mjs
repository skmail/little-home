// Tree push repro: the real walker walks into the lowest tree bough instance of <mesh> at body
// level (broadleaf deciduousCanopyFoliage or spruce pineBoughs), first-person shot each step with push
// on and (same frame) off.
// Use: node scratch/push/tree_walk.mjs <devUrl> <outDir> [mesh=pineBoughs] [offset=0.15]
import path from 'node:path';
import fs from 'node:fs';
import { launch } from '../lib/probe.mjs';

const [devUrl, outDir, meshName = 'pineBoughs', off = '0.15'] = [process.argv[2], path.resolve(process.argv[3]), process.argv[4], process.argv[5]];
const offset = +off;
fs.mkdirSync(outDir, { recursive: true });
const p = await launch({ devUrl, query: '?probe=1&control=first', viewport: { width: 900, height: 600 }, clock: false });
try {
  const page = p.page;
  // Candidates: instance centres; ground under each by dropping the walker there.
  const pick = await page.evaluate((meshName) => {
    window.requestAnimationFrame = () => 0;
    const fp = window.__FP__;
    const inst = window.__SCENE__.getObjectByName(meshName);
    const m = new window.__THREE__.Matrix4();
    inst.updateWorldMatrix(true, false);
    const c = [];
    for (let i = 0; i < inst.count; i++) {
      inst.getMatrixAt(i, m); m.premultiply(inst.matrixWorld);
      c.push({ i, x: m.elements[12], y: m.elements[13], z: m.elements[14] });
    }
    let best = null;
    for (const b of c) {
      fp.setPose(b.x + 0.5, b.y + 3, b.z, 0, 0);
      for (let k = 0; k < 200; k++) fp.stepInput(1 / 60, {});
      const s = fp.getState();
      if (!s.grounded || Math.hypot(s.x - b.x - 0.5, s.z - b.z) > 0.2) continue;
      const h = b.y - s.y;
      if (h > 0.2 && h < 0.6 && (!best || Math.abs(h - 0.45) < Math.abs(best.h - 0.45))) best = { ...b, h, feetY: s.y };
    }
    return { count: c.length, best };
  }, meshName);
  console.log(JSON.stringify(pick));
  if (!pick.best) throw new Error('no bough at body level');
  const b = pick.best;
  // Walk in from 1.4 m east, toward the bough, offset 0.15 to one side so it is pushed sideways.
  const yaw0 = await page.evaluate(({ b, offset }) => {
    const fp = window.__FP__, cam = window.__CAMERA__;
    let best = 0, bestDot = -2;
    for (let k = 0; k < 32; k++) {
      const yaw = (k / 32) * Math.PI * 2;
      fp.setPose(b.x + 1.4, b.feetY + 0.05, b.z + offset, yaw, 0);
      fp.stepInput(1 / 60, {});
      const d = cam.getWorldDirection(cam.position.clone());
      if (-d.x > bestDot) { bestDot = -d.x; best = yaw; }
    }
    fp.setPose(b.x + 1.4, b.feetY + 0.05, b.z + offset, best, -0.1);
    for (let i = 0; i < 60; i++) fp.stepInput(1 / 60, {});
    return best;
  }, { b, offset });
  const t0 = 1e6;
  for (let s = 0; s < 10; s++) {
    const st = await page.evaluate(({ b, t, s, meshName }) => {
      const fp = window.__FP__;
      for (let i = 0; i < 12; i++) fp.stepInput(1 / 60, s < 8 ? { forward: 1 } : {});
      window.__STEP_FRAME__(t); window.__STEP_FRAME__(t + 16.7);
      const inst = window.__SCENE__.getObjectByName(meshName);
      const a = inst.geometry.getAttribute('aPushTilt');
      const g = fp.getState();
      return { feet: [g.x, g.y, g.z].map((v) => +v.toFixed(3)), tilt: a ? [a.getX(b.i), a.getY(b.i), a.getZ(b.i)].map((v) => +v.toFixed(3)) : null };
    }, { b, t: t0 + s * 200, s, meshName });
    console.log(s, JSON.stringify(st));
    await p.shot(path.join(outDir, `walk_${s}.jpg`));
    // Every step also with push off, same frame: what the push alone changes.
    await page.evaluate((meshName) => {
      const U = window.__RENDERER__.properties.get(window.__SCENE__.getObjectByName(meshName).material).uniforms;
      const keep = U.uPlayerActive.value; U.uPlayerActive.value = 0; window.__RENDER_FRAME__(); U.uPlayerActive.value = keep;
    }, meshName);
    await p.shot(path.join(outDir, `walk_${s}_off.jpg`));
  }
  p.assertClean();
} finally {
  await p.close();
}
