// Stop-for-the-walker probe, real app, fixed dt (1/60 s per whole frame via __STEP_FRAME__), the real
// walker driven by key events. Asserts, and exits non-zero on any FAIL:
//   stop:    the walker walks along the line toward the moving train; it brakes smoothly from its
//            speed and comes to rest ~2 m (0.5-0.75 units) short, never touching them
//   peeps:   two short peeps when it sees them, two again every ~3 s while they stay close; one
//            brake hiss; every peep and hiss reached an audio voice
//   ahead:   they walk on ahead out of its zone: it waits ~1.5 s, one peep, continues (no double
//            peeps), and stops ~2 m short again with a double peep when it closes on them
//   restart: they step off; it waits ~1.5 s, peeps once, pulls away slowly back to cruise
//   audio:   chuffs and clacks follow the speed: none at rest, rate back with speed
//   soak:    sprinting head-on into the moving train, set down too close ahead, walking into its
//            side from the ground, a random walk: the walker is never inside a car's body
// Writes a play-camera shot of the stop to <outDir>.
// Use: node scratch/train/stop_probe.mjs <distDir> <outDir>
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const [distDir, outDir] = [path.resolve(process.argv[2]), path.resolve(process.argv[3])];
fs.mkdirSync(outDir, { recursive: true });
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const f = path.join(distDir, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f)); } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const exe = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist', '--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
page.on('pageerror', (e) => console.log('pageerror', e.message));
await page.addInitScript(() => {
  // Every one-shot voice the app starts, tagged with the probe's frame number.
  const log = (window.__VOICES__ = []);
  const orig = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (when = 0, ...rest) {
    if (this.buffer && !this.loop) log.push({ f: window.__FRAME__ ?? -1, len: this.buffer.duration });
    return orig.call(this, when, ...rest);
  };
});
await page.goto(`http://localhost:${server.address().port}/?probe=1&scene=train&control=first`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true && window.__FP__, null, { timeout: 180000 });
await page.keyboard.press('n'); // music off
await page.keyboard.press('w'); // a walking key starts the sound
// The train's voices bake one per task once the sound starts: wait until they play, then for the
// rest of the bank (peeps and brakes bake after the rolling sounds).
// (A chuff is 0.26 s long; the music's voices also log here, so count chuffs.)
await page.waitForFunction(() => window.__VOICES__.filter((v) => Math.abs(v.len - 0.26) < 0.002).length > 8, null, { timeout: 120000 });
await page.waitForTimeout(5000);

const results = [];
const check = (name, ok, detail) => {
  results.push(ok);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}  ${JSON.stringify(detail)}`);
};

// ---- In-page helpers -------------------------------------------------------------------------
await page.evaluate(() => {
  window.requestAnimationFrame = () => 0; // stop the live loop; frames are stepped below
  const fp = window.__FP__;
  const drive = window.__SCENE__.getObjectByName('steamTrain').userData.drive;
  const DT = 1000 / 60;
  let now = performance.now();
  window.__FRAME__ = 0;
  const held = new Set();
  const key = (code, down) => {
    if (down === held.has(code)) return;
    if (down) held.add(code); else held.delete(code);
    window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, key: code === 'KeyW' ? 'w' : code }));
  };
  // Clearance of the walker's capsule from each car body (negative = inside), from the same boxes
  // the walker collides with; and whether those boxes cover each car's rendered bounds.
  const R = 0.14, H = 0.6;
  const clearance = () => {
    const s = fp.getState();
    const b = drive.body;
    let min = Infinity;
    for (let i = 0; i < b.count; i++) {
      const o = i * 8, c = b.car;
      if (s.y + H < c[o + 6] || s.y > c[o + 7] - 0.02) continue;
      const dx = s.x - c[o], dz = s.z - c[o + 1];
      const a = dx * c[o + 2] + dz * c[o + 3];
      const bb = dx * c[o + 3] - dz * c[o + 2];
      const ea = Math.abs(a) - c[o + 4], eb = Math.abs(bb) - c[o + 5];
      const d = ea > 0 || eb > 0 ? Math.hypot(Math.max(ea, 0), Math.max(eb, 0)) : Math.max(ea, eb);
      min = Math.min(min, d - R);
    }
    return min;
  };
  const P = (window.__P__ = { fp, drive, key, clearance, trace: [] });
  // One whole frame; records the trace row.
  P.step = (n = 1) => {
    for (let i = 0; i < n; i++) {
      now += DT;
      window.__FRAME__++;
      window.__STEP_FRAME__(now);
      const s = fp.getState();
      P.trace.push({ pc: drive.peeps.length, bc: drive.brakes.length, tp: s.trainPush, f: window.__FRAME__, t: drive.clock, v: drive.speed, gap: drive.gap, seen: drive.seen, x: s.x, y: s.y, z: s.z, cl: clearance(), ch: drive.chuffs, cl2: drive.clacks, keys: held.size });
    }
  };
  P.line = (s) => {
    const L = drive.line, n = L.x.length;
    const k = ((Math.round(s / L.step) % n) + n) % n;
    const k2 = (k + 2) % n, k0 = (k - 2 + n) % n;
    const tx = L.x[k2] - L.x[k0], tz = L.z[k2] - L.z[k0], tl = Math.hypot(tx, tz);
    return { x: L.x[k], y: L.y[k], z: L.z[k], tx: tx / tl, tz: tz / tl };
  };
  P.yawTo = (x, z) => { const s = fp.getState(); return Math.atan2(-(x - s.x), -(z - s.z)); };
  P.face = (x, z, pitch = -0.05) => { const s = fp.getState(); fp.setPose(s.x, s.y, s.z, P.yawTo(x, z), pitch); };
  // Hold W toward (x, z) until within `tol` of it or `maxF` frames pass.
  P.walkTo = (x, z, tol, maxF, hop = false) => {
    let f = 0;
    for (; f < maxF; f++) {
      const s = fp.getState();
      if (Math.hypot(x - s.x, z - s.z) < tol) break;
      P.face(x, z);
      key('KeyW', true);
      if (hop) key('Space', f < 30);
      P.step(1);
    }
    key('KeyW', false);
    key('Space', false);
    return f;
  };
});

// ---- 1. Warm up at cruise, walker parked far from the line -----------------------------------
await page.evaluate(() => {
  const { fp } = window.__P__;
  const s = fp.getState();
  fp.setPose(s.x, s.y, s.z);
  window.__P__.step(60);
});

// The line runs on a raised deck whose edge stops a walker coming from the ground beside it, so the
// walker is set down on the line well ahead (out of the train's zone) and walks along it.
// ---- 2. Pick a stretch of line ahead where the walker stands on the ties ----------------------
const spot = await page.evaluate(() => {
  const P = window.__P__, { fp, drive } = P;
  const b = drive.body.car;
  const boxes = [];
  for (let i = 0; i < drive.body.count; i++) boxes.push([b[i * 8 + 4], b[i * 8 + 5], b[i * 8 + 6], b[i * 8 + 7]].map((v) => +v.toFixed(3)));
  const stands = (s) => {
    const T = P.line(s);
    fp.setPose(T.x, T.y + 0.1, T.z);
    for (let i = 0; i < 30; i++) fp.stepInput(1 / 60, {});
    const st = fp.getState();
    return st.grounded && Math.abs(st.y - (T.y - 0.068)) < 0.06 && Math.hypot(st.x - T.x, st.z - T.z) < 0.03;
  };
  for (let ahead = 12; ahead < 50; ahead += 0.5) {
    const s = drive.sNose + ahead;
    let ok = true;
    for (let d = -3; d <= 2 && ok; d += 0.25) ok = stands(s + d);
    if (ok) return { s, ahead, boxes };
  }
  return { s: null, boxes };
});
console.log('spot', JSON.stringify(spot));
if (spot.s === null) {
  check('found a stretch of line to stand on ahead', false, {});
  await browser.close(); server.close(); process.exit(1);
}

// ---- 3. Walk along the line toward the oncoming train; it stops ~2 m short --------------------
const stop = await page.evaluate((spot) => {
  const P = window.__P__, { fp, drive } = P;
  const T = P.line(spot.s);
  fp.setPose(T.x, T.y, T.z, 0, -0.03);
  P.face(drive.body.car[0], drive.body.car[1], -0.03);
  P.step(10);
  while (spot.s - drive.sNose > 8.6) P.step(1);
  const i0 = P.trace.length, peeps0 = drive.peeps.length, brakes0 = drive.brakes.length;
  // 0.5 s along the line toward the train (the oncoming loco is straight ahead), then stand.
  const W = P.line(spot.s - 1.0);
  for (let f = 0; f < 30; f++) { P.face(W.x, W.z, -0.03); P.key('KeyW', true); P.step(1); }
  P.key('KeyW', false);
  const onAt = drive.clock;
  P.face(drive.body.car[0], drive.body.car[1], -0.03);
  let restF = -1;
  for (let f = 0; f < 60 * 25; f++) {
    P.step(1);
    if (drive.speed === 0 && restF < 0) restF = P.trace.length;
    if (restF > 0 && P.trace.length - restF > 60 * 7.2) break;
  }
  const rows = P.trace.slice(i0);
  let minCl = Infinity, maxDecel = 0, maxJerk = 0, minGap = Infinity;
  for (let i = 1; i < rows.length; i++) {
    minCl = Math.min(minCl, rows[i].cl);
    minGap = Math.min(minGap, rows[i].gap);
    const a = (rows[i].v - rows[i - 1].v) * 60;
    maxDecel = Math.max(maxDecel, -a);
    if (i > 1) maxJerk = Math.max(maxJerk, Math.abs(a - (rows[i - 1].v - rows[i - 2].v) * 60) * 60);
  }
  const rest = P.trace[restF - 1];
  const sight = rows.find((r) => r.seen);
  return {
    onAt, sightAt: sight?.t, sightGap: sight?.gap, restAt: rest?.t, restGap: rest?.gap, minCl, minGap, maxDecel, maxJerk,
    speedAtSight: sight?.v,
    peeps: drive.peeps.slice(peeps0).map((t) => +(t - sight.t).toFixed(3)),
    brakes: drive.brakes.slice(brakes0).map((t) => +(t - sight.t).toFixed(3)),
    restChuffs: P.trace[P.trace.length - 1].ch - rest.ch, restClacks: P.trace[P.trace.length - 1].cl2 - rest.cl2,
  };
}, spot);
console.log('stop', JSON.stringify(stop));
const peepPairs = (peeps) => {
  const pairs = [], singles = [];
  for (let i = 0; i < peeps.length; i++) {
    if (i + 1 < peeps.length && Math.abs(peeps[i + 1] - peeps[i] - 0.3) < 0.02) pairs.push(peeps[i++]);
    else singles.push(peeps[i]);
  }
  return { pairs, singles };
};
check('stops ~2 m short (0.5-0.75 units)', stop.restGap >= 0.5 && stop.restGap <= 0.75, { restGap: stop.restGap, m: +(stop.restGap * 3.2).toFixed(2) });
check('never touches the walker', stop.minCl > 0.05 && stop.minGap > 0.45, { minClearance: stop.minCl, minGap: stop.minGap });
check('brakes from its own speed, smoothly', stop.speedAtSight > 1.4 && stop.maxDecel < 0.35 && stop.restAt - stop.sightAt > 4, { sightGap: stop.sightGap, speedAtSight: stop.speedAtSight, maxDecel: stop.maxDecel, maxJerk: stop.maxJerk, secondsToRest: +(stop.restAt - stop.sightAt).toFixed(2) });
{
  const { pairs, singles } = peepPairs(stop.peeps);
  const gaps = pairs.slice(1).map((t, i) => +(t - pairs[i]).toFixed(2));
  check('double peep on sight, again every ~3 s while close', pairs.length >= 4 && pairs[0] < 0.05 && singles.length === 0 && gaps.every((g) => Math.abs(g - 3) < 0.1), { peeps: stop.peeps, pairStarts: pairs, gaps });
}
check('one brake hiss as it brakes', stop.brakes.length === 1 && stop.brakes[0] < 1.0, { brakes: stop.brakes });
check('no chuffs or clacks at rest', stop.restChuffs === 0 && stop.restClacks === 0, { chuffs: stop.restChuffs, clacks: stop.restClacks });

// Play-camera shot at rest, facing the train.
await page.evaluate(() => { window.__RENDER_FRAME__(); });
await page.screenshot({ path: path.join(outDir, 'stop_play.png') });

// ---- 4. Walk on ahead along the line, out of its zone: it continues, no more double peeps -----
const ahead = await page.evaluate((spot) => {
  const P = window.__P__, { drive } = P;
  const peeps0 = drive.peeps.length;
  const leaveF = P.trace.length;
  // Away from the train along the line ~1.6 units (to ~7 m in front), then stand facing it.
  const A = P.line(drive.sNose + 2.3);
  P.walkTo(A.x, A.z, 0.03, 120);
  P.face(drive.body.car[0], drive.body.car[1], -0.03);
  const clearF = P.trace.findIndex((r, i) => i >= leaveF && !r.seen);
  const clearAt = P.trace[clearF].t, clearGap = P.trace[clearF].gap;
  // Until it has moved and come to rest again (or 30 s).
  let moved = false, restF = -1;
  for (let f = 0; f < 60 * 30; f++) {
    P.step(1);
    if (drive.speed > 0) moved = true;
    if (moved && drive.speed === 0) { restF = P.trace.length - 1; break; }
  }
  const rows = P.trace.slice(clearF);
  const resightF = P.trace.findIndex((r, i) => i > clearF && r.seen);
  return {
    clearGap, waited: rows.find((r) => r.v > 0)?.t - clearAt,
    peepsAfterClear: drive.peeps.slice(peeps0).map((t) => +(t - clearAt).toFixed(3)),
    resightAt: resightF > 0 ? P.trace[resightF].t - clearAt : null, resightGap: resightF > 0 ? P.trace[resightF].gap : null,
    restGap: restF > 0 ? P.trace[restF].gap : null, minCl: Math.min(...rows.map((r) => r.cl)),
    peakSpeed: Math.max(...rows.map((r) => r.v)),
  };
}, spot);
console.log('ahead', JSON.stringify(ahead));
{
  const before = ahead.peepsAfterClear.filter((t) => t >= 0 && (ahead.resightAt === null || t < ahead.resightAt - 1e-6));
  check('walked on ahead: waits ~1.5 s, one peep, continues', before.length === 1 && Math.abs(before[0] - 1.5) < 0.1 && ahead.waited >= 1.45 && ahead.peakSpeed > 0.05, { clearGap: ahead.clearGap, peepsBeforeResight: before, waited: ahead.waited, peakSpeed: ahead.peakSpeed });
  const after = ahead.peepsAfterClear.filter((t) => ahead.resightAt !== null && t >= ahead.resightAt - 1e-6).map((t) => +(t - ahead.resightAt).toFixed(3));
  check('closing on them again: double peep, stops ~2 m short again', ahead.restGap >= 0.5 && ahead.restGap <= 0.75 && after.length >= 2 && Math.abs(after[1] - after[0] - 0.3) < 0.02 && after[0] < 0.05 && ahead.minCl > 0.05, { resightGap: ahead.resightGap, restGap: ahead.restGap, peeps: after, minClearance: ahead.minCl });
}

// ---- 5. Step off the line; it waits ~1.5 s, peeps once and pulls away slowly -----------------
const go = await page.evaluate(() => {
  const P = window.__P__, { fp, drive } = P;
  const peeps0 = drive.peeps.length;
  const leaveF = P.trace.length;
  // Sideways off the deck (it drops to the ground beside it), then stand clear.
  const s = fp.getState();
  const c = drive.body.car;
  const side = { x: s.x + c[3] * 0.9, z: s.z - c[2] * 0.9 };
  P.walkTo(side.x, side.z, 0.05, 90);
  const offF = P.trace.findIndex((r, i) => i >= leaveF && !r.seen);
  const offAt = P.trace[offF].t;
  for (let f = 0; f < 60 * 30 && drive.speed < 1.45; f++) P.step(1);
  P.step(60);
  const rows = P.trace.slice(offF);
  let maxAcc = 0, mono = true;
  for (let i = 1; i < rows.length; i++) {
    const a = (rows[i].v - rows[i - 1].v) * 60;
    maxAcc = Math.max(maxAcc, a);
    if (a < -1e-6) mono = false;
  }
  const last = P.trace.length - 1, sec = P.trace[last - 60];
  return {
    walkerLateral: +Math.hypot(fp.getState().x - s.x, fp.getState().z - s.z).toFixed(3),
    waited: rows.find((r) => r.v > 0)?.t - offAt, peepsAfter: drive.peeps.slice(peeps0).map((t) => +(t - offAt).toFixed(3)),
    maxAcc, mono, toCruise: rows.find((r) => r.v >= 1.45)?.t - offAt,
    minCl: Math.min(...rows.map((r) => r.cl)),
    chuffRate: P.trace[last].ch - sec.ch, chuffRateExpected: P.trace[last].v / (0.125 * Math.PI * 0.5),
    clackRate: P.trace[last].cl2 - sec.cl2,
  };
});
console.log('go', JSON.stringify(go));
check('stepped off: waits ~1.5 s, then one peep', go.peepsAfter.length === 1 && Math.abs(go.peepsAfter[0] - 1.5) < 0.1 && go.waited >= 1.45, { peepsAfter: go.peepsAfter, waited: go.waited });
check('pulls away slowly, smoothly, back to cruise; passes clear of them', go.mono && go.maxAcc < 0.1 && go.toCruise > 8 && go.toCruise < 30 && go.minCl > 0, { maxAcc: go.maxAcc, toCruise: go.toCruise, minClearance: go.minCl });
check('chuffs and clacks back with the speed', Math.abs(go.chuffRate - go.chuffRateExpected) <= 1.5 && go.clackRate > 3, { chuffsPerSec: go.chuffRate, expected: +go.chuffRateExpected.toFixed(2), clacksPerSec: go.clackRate });

// Peep and brake events reached audio voices in the frame the train pushed them (peep ~0.69-0.74 s
// long, brake 2.2 s); other sounds of those lengths elsewhere do not count.
const voiceCheck = await page.evaluate(() => {
  const V = window.__VOICES__, tr = window.__P__.trace;
  const inFrame = (f, lo, hi) => V.filter((v) => v.f === f && v.len > lo && v.len < hi).length;
  let want = 0, got = 0, bw = 0, bg = 0;
  const missed = [];
  for (let i = 1; i < tr.length; i++) {
    const np = tr[i].pc - tr[i - 1].pc, nb = tr[i].bc - tr[i - 1].bc;
    if (np > 0) { const g = Math.min(np, inFrame(tr[i].f, 0.68, 0.75)); want += np; got += g; if (g < np) missed.push(tr[i].f); }
    if (nb > 0) { const g = Math.min(nb, inFrame(tr[i].f, 2.195, 2.205)); bw += nb; bg += g; if (g < nb) missed.push(tr[i].f); }
  }
  return { want, got, bw, bg, missed };
});
check('every peep and brake reached a voice', voiceCheck.got === voiceCheck.want && voiceCheck.bg === voiceCheck.bw && voiceCheck.want > 0, voiceCheck);

// ---- 6. Soak: sprint head-on into the moving train, set down close ahead, random walk ---------
const soak = await page.evaluate(() => {
  const P = window.__P__, { fp, drive, key } = P;
  const out = { minCl: Infinity, inside: 0, frames: 0, contactFrames: 0, maxPushV: 0, maxPushDv: 0, maxPush: 0, maxPushStep: 0, cases: {} };
  // A set-down is the probe moving the walker, not a push: forget the last velocity.
  const place = (...a) => { fp.setPose(...a); P._pv = null; };
  const watch = (n) => {
    for (let i = 0; i < n; i++) {
      const a = fp.getState();
      P.step(1);
      const r = P.trace[P.trace.length - 1];
      out.frames++;
      out.minCl = Math.min(out.minCl, r.cl);
      if (r.cl < -0.002) out.inside++;
      if (r.cl < 0.12) out.contactFrames++;
      // The train's own push on the walker: its size and its change per frame (a shove is a jump).
      const prev = P.trace[P.trace.length - 2];
      out.maxPush = Math.max(out.maxPush, Math.hypot(r.tp[0], r.tp[1]));
      if (prev) out.maxPushStep = Math.max(out.maxPushStep, Math.hypot(r.tp[0] - prev.tp[0], r.tp[1] - prev.tp[1]));
      // Speed changes count only within the train's push reach (band at cruise + margin).
      if (r.keys === 0 && r.cl < 0.7) {
        const vx = (r.x - a.x) * 60, vz = (r.z - a.z) * 60;
        out.maxPushV = Math.max(out.maxPushV, Math.hypot(vx, vz));
        if (P._pv && Math.abs(r.y - a.y) < 0.01) { const dv = Math.hypot(vx - P._pv[0], vz - P._pv[1]); if (dv > out.maxPushDv) out.worst = { f: r.f, dv: +dv.toFixed(3), v: [+vx.toFixed(2), +vz.toFixed(2)], pv: P._pv.map((x) => +x.toFixed(2)), cl: +r.cl.toFixed(3), train: +r.v.toFixed(2), y: +r.y.toFixed(3), dy: +(r.y - a.y).toFixed(4), seen: r.seen }; out.maxPushDv = Math.max(out.maxPushDv, dv); P._caseDv = Math.max(P._caseDv ?? 0, dv); }
        P._pv = [vx, vz];
      } else P._pv = null;
    }
  };
  const toCruise = () => { for (let f = 0; f < 60 * 30 && drive.speed < 1.45; f++) watch(1); };
  const caseStats = (name, i0) => {
    const rows = P.trace.slice(i0);
    out.cases[name] = { minCl: +Math.min(...rows.map((r) => r.cl)).toFixed(4), minSpeed: +Math.min(...rows.map((r) => r.v)).toFixed(3), maxDv: +(P._caseDv ?? 0).toFixed(3) };
    P._caseDv = 0;
  };
  // a) Sprint head-on along the line into the moving train.
  toCruise();
  {
    const T = P.line(drive.sNose + 6);
    place(T.x, T.y, T.z, 0, 0);
    const i0 = P.trace.length;
    for (let f = 0; f < 150; f++) { P.face(drive.body.car[0], drive.body.car[1]); key('KeyW', true); key('ShiftLeft', true); watch(1); }
    key('KeyW', false); key('ShiftLeft', false);
    watch(240);
    caseStats('sprintHeadOn', i0);
    const s = fp.getState(); const c = drive.body.car;
    P.walkTo(s.x + c[3] * 0.9, s.z - c[2] * 0.9, 0.05, 90);
  }
  // b) Set down on the line 0.9 ahead of the moving nose (inside any stopping distance).
  toCruise();
  {
    const T = P.line(drive.sNose + 0.9);
    place(T.x, T.y, T.z, P.yawTo(drive.body.car[0], drive.body.car[1]), 0);
    const i0 = P.trace.length;
    watch(60 * 6);
    caseStats('tooCloseAhead', i0);
    const s = fp.getState(); const c = drive.body.car;
    P.walkTo(s.x + c[3] * 0.9, s.z - c[2] * 0.9, 0.05, 90);
  }
  // c) From the ground beside the deck, walk into the side of the passing train (x4).
  for (let k = 0; k < 4; k++) {
    toCruise();
    const T = P.line(drive.sNose - 3.2 - k * 0.6);
    const side = k % 2 ? 1 : -1;
    place(T.x + side * T.tz * 0.75, T.y + 0.05, T.z - side * T.tx * 0.75, P.yawTo(T.x, T.z), 0);
    const i0 = P.trace.length;
    for (let f = 0; f < 120; f++) { P.face(T.x, T.z); key('KeyW', true); key('Space', f % 40 === 0); watch(1); }
    key('KeyW', false); key('Space', false);
    watch(60);
    caseStats('sideOfTrain' + k, i0);
  }
  // d) Random walk on and around the line ahead of and beside the train for ~40 s.
  let seed = 7;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const codes = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft', 'Space'];
  const i0 = P.trace.length;
  for (let seg = 0; seg < 80; seg++) {
    const s = fp.getState(), c = drive.body.car;
    if (Math.hypot(s.x - c[0], s.z - c[1]) > 2.5) {
      const T = P.line(drive.sNose + 0.3 + rnd() * 2.5);
      const lat = (rnd() - 0.5) * 0.5;
      place(T.x + T.tz * lat, T.y, T.z - T.tx * lat, P.yawTo(c[0], c[1]), 0);
    }
    for (const k of codes) key(k, rnd() < (k === 'Space' ? 0.15 : 0.35));
    if (rnd() < 0.5) P.face(c[0], c[1]);
    watch(30);
  }
  for (const k of codes) key(k, false);
  caseStats('randomWalk', i0);
  return out;
});
console.log('soak', JSON.stringify(soak));
check('soak: never inside a car', soak.inside === 0 && soak.minCl > -0.002, { frames: soak.frames, minClearance: soak.minCl, insideFrames: soak.inside, contactFrames: soak.contactFrames, cases: soak.cases });
check('soak: the train eases them aside, never shoves', soak.maxPush > 0.3 && soak.maxPushStep < 0.25, { maxPush: +soak.maxPush.toFixed(3), maxPushChangePerFrame: +soak.maxPushStep.toFixed(3) });
console.log('info walker speed change per frame near the train, no keys (train push + deck colliders):', JSON.stringify({ maxDv: +soak.maxPushDv.toFixed(3), worst: soak.worst }));

const allOk = results.every(Boolean);
console.log(allOk ? 'ALL OK' : 'SOME FAILED');
await browser.close();
server.close();
process.exit(allOk ? 0 : 1);
