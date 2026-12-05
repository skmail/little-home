// Sheep gait probe: steps the real game until a sheep walks, then shoots it from the side with a
// fixed camera (a planted hoof stays at one pixel) and reports hoof slip during stance.
// Use: node scratch/sheep/gait.mjs <distDir> <outDir> [frames=36]
// Hoof positions come from the live instance matrix and aSheepAnim, through the same walk maths as
// the shader (walkFoot below): the slip number checks that updateSheep drives the legs at the
// speed the body moves. The strip is the independent check.
// The browser, stepping, camera and strip come from scratch/lib/probe.mjs.

import fs from 'node:fs';
import path from 'node:path';
import { launch, strip } from '../lib/probe.mjs';

const distDir = process.argv[2];
const outDir = process.argv[3];
const FRAMES = Number(process.argv[4] || 36);
const FPS = 30;
fs.mkdirSync(outDir, { recursive: true });


// Mirror of the shader walk (life.ts). Returns the hoof in sculpt units, or null for the old rig.
const DUTY = 0.62, LIFT = 0.02;
const HIPS = [[0.065, 0.044], [0.065, -0.044], [-0.074, 0.044], [-0.074, -0.044]];
function walkFoot(leg, phase, w, [fwd, turn]) {
  const front = HIPS[leg][0] > 0 ? 1 : 0, right = HIPS[leg][1] > 0 ? 1 : 0;
  const p = (((phase / (2 * Math.PI) + front * 0.25 + right * 0.5) % 1) + 1) % 1;
  let shape, lift;
  if (p < DUTY) { shape = 1 - (2 * p) / DUTY; lift = 0; }
  else { const s = (p - DUTY) / (1 - DUTY); shape = -Math.cos(Math.PI * s); lift = LIFT * Math.sin(Math.PI * s) * w; }
  const [hx, hz] = HIPS[leg];
  const reach = 0.5 * DUTY * fwd * shape;
  const ang = 0.5 * DUTY * turn * shape, ca = Math.cos(ang), sa = Math.sin(ang);
  const sx = hx * ca + hz * sa - hx, sz = -hx * sa + hz * ca - hz;
  return { x: hx + reach + sx - lift * 0.6, y: lift, z: hz + sz, stance: p < DUTY };
}

// Adapter: the old probe shape {e, anim, step} from the kit's instances().
const sheep = async (p) => (await p.instances('sculptedSheepFlock', ['aSheepAnim', 'aSheepStep'])).map((s) => ({ e: s.e, anim: s.attrs.aSheepAnim, step: s.attrs.aSheepStep || [0, 0] }));

// ?capture freezes the world, so the kit runs the live loop under a fake clock and steps it.
const p = await launch({ dist: distDir, query: '?probe', viewport: { width: 1000, height: 700 } });
try {
  await p.hideExcept(['sheepFlock']);
  const step = (n) => p.step(n, FPS);
  // Step until a sheep walks steadily (legs fully on, moving), up to 90 s of game time.
  let pick = -1, prev = await sheep(p);
  for (let s = 0; s < 270 && pick < 0; s++) {
    await step(10);
    const cur = await sheep(p);
    for (let i = 0; i < cur.length; i++) {
      const moved = Math.hypot(cur[i].e[12] - prev[i].e[12], cur[i].e[14] - prev[i].e[14]);
      if (moved > 0.05 && cur[i].anim[3] > 0.95) { pick = i; break; }
    }
    if (s % 30 === 0) console.log(s, cur.map((c) => [c.e[12].toFixed(3), c.e[14].toFixed(3), c.anim[3].toFixed(2), c.anim[2].toFixed(1)].join(",")).join(" | "));
    prev = cur;
  }
  if (pick < 0) throw new Error('no sheep walked in 90 s');
  console.log('walking sheep', pick);

  // Fixed side camera, placed ahead along the heading so the sheep walks through the frame.
  const all0 = await sheep(p);
  const s0 = all0[pick];
  const sc = Math.hypot(s0.e[0], s0.e[1], s0.e[2]);
  const fx = s0.e[0] / sc, fz = s0.e[2] / sc; // local +x = heading
  // The side whose eye is farther from the other sheep (a neighbour can stand on one side).
  const clearance = (sx, sz) => Math.min(...all0.filter((_, i) => i !== pick).map((o) => Math.hypot(s0.e[12] + sx * 0.5 - o.e[12], s0.e[14] + sz * 0.5 - o.e[14])));
  const side = clearance(-fz, fx) >= clearance(fz, -fx) ? [-fz, fx] : [fz, -fx];
  const cx = s0.e[12] + fx * 0.12, cz = s0.e[14] + fz * 0.12, cy = s0.e[13];
  const eye = [cx + side[0] * 1.7, cy + 0.4, cz + side[1] * 1.7];
  const tgt = [cx, cy + 0.12, cz];

  const files = [];
  const slip = [[], [], [], []];
  const anchor = [null, null, null, null];
  let travel = 0, lastPos = null, lastYaw = null;
  const straight = [[], [], [], []];
  const sAnchor = [null, null, null, null];
  for (let f = 0; f < FRAMES; f++) {
    if (f > 0) await step(1);
    const st = (await sheep(p))[pick];
    const e = st.e;
    if (lastPos) travel += Math.hypot(e[12] - lastPos[0], e[14] - lastPos[1]);
    lastPos = [e[12], e[14]];
    const yaw = Math.atan2(-e[2], e[0]);
    const turning = lastYaw !== null && Math.abs(yaw - lastYaw) > 0.01;
    lastYaw = yaw;
    for (let leg = 0; leg < 4; leg++) {
      const h = walkFoot(leg, st.anim[2], st.anim[3], st.step);
      const wx = e[0] * h.x + e[4] * h.y + e[8] * h.z + e[12];
      const wz = e[2] * h.x + e[6] * h.y + e[10] * h.z + e[14];
      if (process.env.TRACE && leg === 0) console.log('T', f, [e[12], e[14], Math.atan2(-e[2], e[0]), st.anim[2] / (2 * Math.PI), st.anim[3], st.step[0], st.step[1], wx, wz].map((v) => v.toFixed(4)).join(' '), h.stance ? 'S' : '-');
      if (h.stance) {
        if (anchor[leg]) slip[leg].push(Math.hypot(wx - anchor[leg][0], wz - anchor[leg][1]));
        else anchor[leg] = [wx, wz];
      } else anchor[leg] = null;
      // The same slip, over straight walking only (a turn resets the anchor).
      if (h.stance && !turning) {
        if (sAnchor[leg]) straight[leg].push(Math.hypot(wx - sAnchor[leg][0], wz - sAnchor[leg][1]));
        else sAnchor[leg] = [wx, wz];
      } else sAnchor[leg] = null;
    }
    await p.setCamera(eye, tgt, 24);
    files.push(await p.shot(path.join(outDir, `f${String(f).padStart(2, '0')}.png`), { x: 150, y: 120, width: 700, height: 490 }));
  }
  const maxSlip = slip.map((a) => (a.length ? Math.max(...a) * 1000 : 0).toFixed(2));
  const cycles = (await sheep(p))[pick].anim[2] / (2 * Math.PI);
  console.log(`travel ${(travel * 100).toFixed(1)} cm in ${(FRAMES / FPS).toFixed(2)} s; max stance slip per leg (mm, world): ${maxSlip.join(' ')}`);
  console.log(`straight-line stance slip per leg (mm): ${straight.map((a) => (a.length ? Math.max(...a) * 1000 : 0).toFixed(2)).join(' ')} (${straight.reduce((n, a) => n + a.length, 0)} samples)`);
  console.log(`phase now ${cycles.toFixed(2)} cycles`);

  // Strip: every 3rd frame, 4 x 3, with a frame number; a hairline grid helps read hoof drift.
  console.log('strip', await strip(files, { out: path.join(outDir, 'strip.jpg'), cols: 4, rows: 3, every: 3, width: 400, height: 280, grid: 40 }));
  p.assertClean();
} finally {
  await p.close();
}
