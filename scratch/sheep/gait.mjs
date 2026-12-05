// Sheep gait probe: steps the real game until a sheep walks, then shoots it from the side with a
// fixed camera (a planted hoof stays at one pixel) and reports hoof slip during stance.
// Use: node scratch/sheep/gait.mjs <distDir> <outDir> [frames=36]
// Hoof positions come from the live instance matrix and aSheepAnim, through the same walk maths as
// the shader (walkFoot below): the slip number checks that updateSheep drives the legs at the
// speed the body moves. The strip is the independent check.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const distDir = path.resolve(process.argv[2]);
const outDir = process.argv[3];
const FRAMES = Number(process.argv[4] || 36);
const FPS = 30;
fs.mkdirSync(outDir, { recursive: true });
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const executablePath = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));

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

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'],
});
try {
  const page = await (await browser.newContext({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: 1 })).newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  await page.route('http://scene.local/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const filePath = path.join(distDir, pathname === '/' ? '/index.html' : pathname);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      await route.fulfill({ status: 200, contentType: mime[path.extname(filePath)] || 'application/octet-stream', body: fs.readFileSync(filePath) });
    } else await route.fulfill({ status: 404, body: 'Not found' });
  });
  // ?capture freezes the world (buildScene update), so the probe runs the live loop under a fake clock
  // and steps it one 30 fps frame at a time.
  await page.clock.install();
  await page.goto('http://scene.local/?probe', { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 90000 });
  await page.evaluate(() => {
    const flock = window.__SCENE__.getObjectByName('sheepFlock');
    window.__SCENE__.traverse((o) => { if (o.isInstancedMesh && o.parent !== flock) o.visible = false; });
    window.__SHEEP__ = () => {
      const inst = window.__SCENE__.getObjectByName('sculptedSheepFlock');
      const anim = inst.geometry.getAttribute('aSheepAnim');
      const stepA = inst.geometry.getAttribute('aSheepStep');
      const m = new window.__THREE__.Matrix4();
      inst.updateWorldMatrix(true, false);
      const out = [];
      for (let i = 0; i < inst.count; i++) {
        inst.getMatrixAt(i, m);
        m.premultiply(inst.matrixWorld); // the flock sits under a scaled parent
        out.push({ e: Array.from(m.elements), anim: [anim.getX(i), anim.getY(i), anim.getZ(i), anim.getW(i)], step: stepA ? [stepA.getX(i), stepA.getY(i)] : [0, 0] });
      }
      return out;
    };
  });

  await page.clock.pauseAt(Date.now() + 3_600_000);
  const step = async (n) => { for (let k = 0; k < n; k++) await page.clock.runFor(Math.round(1000 / FPS)); };
  // Step until a sheep walks steadily (legs fully on, moving), up to 90 s of game time.
  let pick = -1, prev = await page.evaluate(() => window.__SHEEP__());
  for (let s = 0; s < 270 && pick < 0; s++) {
    await step(10);
    const cur = await page.evaluate(() => window.__SHEEP__());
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
  const all0 = await page.evaluate(() => window.__SHEEP__());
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
    const st = (await page.evaluate(() => window.__SHEEP__()))[pick];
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
    // The camera is set directly: orbit controls (?probe) clamp a close distance.
    await page.evaluate(({ eye, tgt }) => {
      window.__LENS__.uDofStrength.value = 0;
      const cam = window.__CAMERA__;
      cam.position.set(eye[0], eye[1], eye[2]);
      cam.fov = 24;
      cam.updateProjectionMatrix();
      cam.lookAt(tgt[0], tgt[1], tgt[2]);
      cam.updateMatrixWorld(true);
      window.__RENDER_FRAME__();
    }, { eye, tgt });
    const file = path.join(outDir, `f${String(f).padStart(2, '0')}.png`);
    await page.screenshot({ path: file, type: 'png', clip: { x: 150, y: 120, width: 700, height: 490 } });
    files.push(file);
  }
  const maxSlip = slip.map((a) => (a.length ? Math.max(...a) * 1000 : 0).toFixed(2));
  const cycles = (await page.evaluate(() => window.__SHEEP__()))[pick].anim[2] / (2 * Math.PI);
  console.log(`travel ${(travel * 100).toFixed(1)} cm in ${(FRAMES / FPS).toFixed(2)} s; max stance slip per leg (mm, world): ${maxSlip.join(' ')}`);
  console.log(`straight-line stance slip per leg (mm): ${straight.map((a) => (a.length ? Math.max(...a) * 1000 : 0).toFixed(2)).join(' ')} (${straight.reduce((n, a) => n + a.length, 0)} samples)`);
  console.log(`phase now ${cycles.toFixed(2)} cycles`);

  // Strip: every 3rd frame, 4 x 3, with a frame number; a hairline grid helps read hoof drift.
  const pickF = files.filter((_, i) => i % 3 === 0).slice(0, 12);
  const W = 400, H = 280;
  const tiles = await Promise.all(pickF.map(async (f, i) => {
    const svg = `<svg width="${W}" height="${H}"><g stroke="rgba(255,0,0,0.35)" stroke-width="1">${
      Array.from({ length: 9 }, (_, k) => `<line x1="${(k + 1) * 40}" y1="0" x2="${(k + 1) * 40}" y2="${H}"/>`).join('')
    }</g><text x="8" y="22" fill="#fff" font-size="18" font-family="Helvetica">${i * 3}</text></svg>`;
    return sharp(f).resize(W, H).composite([{ input: Buffer.from(svg) }]).toBuffer();
  }));
  await sharp({ create: { width: W * 4, height: H * 3, channels: 3, background: '#000' } })
    .composite(tiles.map((b, i) => ({ input: b, left: (i % 4) * W, top: Math.floor(i / 4) * H })))
    .jpeg({ quality: 88 }).toFile(path.join(outDir, 'strip.jpg'));
  console.log('strip', path.join(outDir, 'strip.jpg'));
} finally {
  await browser.close();
}
