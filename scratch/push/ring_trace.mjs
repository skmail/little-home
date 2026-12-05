// Spruce ring push, frame by frame: the real walker walks into the spruce tier tree_walk.mjs picks,
// stands, then walks back out. For every ring it touches, logs the push (aPushTilt) per 60 Hz frame.
// Pass: the push size changes little per frame (eased, no snap). The direction may turn round when
// the walker passes the trunk (the boughs then part to its other side), and does so through the spring.
// Use: node scratch/push/ring_trace.mjs <devUrl> [offset=0.15]
import { launch } from '../lib/probe.mjs';

const [devUrl, off = '0.15'] = process.argv.slice(2);
const p = await launch({ devUrl, query: '?probe=1&control=first', viewport: { width: 640, height: 400 }, clock: false });
try {
  const r = await p.page.evaluate((offset) => {
    window.requestAnimationFrame = () => 0;
    const fp = window.__FP__;
    const inst = window.__SCENE__.getObjectByName('pineBoughs');
    const m = new window.__THREE__.Matrix4();
    inst.updateWorldMatrix(true, false);
    // The same ring tree_walk.mjs picks: centre ~0.45 above the ground the walker stands on.
    let best = null;
    for (let i = 0; i < inst.count; i++) {
      inst.getMatrixAt(i, m); m.premultiply(inst.matrixWorld);
      const b = { i, x: m.elements[12], y: m.elements[13], z: m.elements[14] };
      fp.setPose(b.x + 0.5, b.y + 3, b.z, 0, 0);
      for (let k = 0; k < 200; k++) fp.stepInput(1 / 60, {});
      const s = fp.getState();
      if (!s.grounded || Math.hypot(s.x - b.x - 0.5, s.z - b.z) > 0.2) continue;
      const h = b.y - s.y;
      if (h > 0.2 && h < 0.6 && (!best || Math.abs(h - 0.45) < Math.abs(best.h - 0.45))) best = { ...b, h, feetY: s.y };
    }
    const cam = window.__CAMERA__;
    let yaw = 0, bd = -2;
    for (let k = 0; k < 32; k++) {
      const y = (k / 32) * Math.PI * 2;
      fp.setPose(best.x + 1.4, best.feetY + 0.05, best.z + offset, y, 0);
      fp.stepInput(1 / 60, {});
      const d = cam.getWorldDirection(cam.position.clone());
      if (-d.x > bd) { bd = -d.x; yaw = y; }
    }
    fp.setPose(best.x + 1.4, best.feetY + 0.05, best.z + offset, yaw, -0.1);
    for (let i = 0; i < 60; i++) fp.stepInput(1 / 60, {});
    const a = inst.geometry.getAttribute('aPushTilt');
    const prev = new Float32Array(inst.count * 2);
    for (let i = 0; i < inst.count; i++) { prev[i * 2] = a.getX(i); prev[i * 2 + 1] = a.getY(i); }
    const first = new Float32Array(inst.count * 2); // direction when first touched
    const stats = { frames: 0, maxMag: 0, maxStep: 0, maxMagStep: 0, minDot: 0, touched: new Set() };
    const phases = [[90, { forward: 1 }], [60, {}], [90, { forward: -1 }], [90, {}]];
    for (const [n, input] of phases) {
      for (let f = 0; f < n; f++) {
        fp.stepInput(1 / 60, input);
        stats.frames++;
        for (let i = 0; i < inst.count; i++) {
          const x = a.getX(i), z = a.getY(i);
          const mag = Math.hypot(x, z);
          if (mag > 1e-4) {
            stats.touched.add(i);
            if (first[i * 2] === 0 && first[i * 2 + 1] === 0) { first[i * 2] = x / mag; first[i * 2 + 1] = z / mag; }
            stats.minDot = Math.min(stats.minDot, x * first[i * 2] + z * first[i * 2 + 1]);
          }
          stats.maxMag = Math.max(stats.maxMag, mag);
          stats.maxStep = Math.max(stats.maxStep, Math.hypot(x - prev[i * 2], z - prev[i * 2 + 1]));
          stats.maxMagStep = Math.max(stats.maxMagStep, Math.abs(mag - Math.hypot(prev[i * 2], prev[i * 2 + 1])));
          prev[i * 2] = x; prev[i * 2 + 1] = z;
        }
      }
    }
    let rest = 0;
    for (let i = 0; i < inst.count; i++) rest = Math.max(rest, Math.hypot(a.getX(i), a.getY(i)));
    return { ring: best.i, frames: stats.frames, touched: stats.touched.size, maxMag: stats.maxMag, maxStepPerFrame: stats.maxStep, maxMagStepPerFrame: stats.maxMagStep, minDotAlongFirstPush: stats.minDot, leftAfter: rest };
  }, +off);
  console.log(JSON.stringify(r));
  p.assertClean();
} finally {
  await p.close();
}
