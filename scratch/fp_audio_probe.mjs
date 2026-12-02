// First-person audio probe: is the spatial audio started by walk-mode input, and is it
// positional for a walker (louder next to a source, quieter far away, panned by heading)?
// Use: node scratch/fp_audio_probe.mjs <distDir> [out.json]
// Serves a vite build on localhost, then in the real app:
//   1. ?control=first, key press only  -> the AudioContext runs.
//   2. ?control=first, canvas click    -> the AudioContext runs; then the walker is set far from,
//      3.5 units from, and next to each named source, and with the source to its right and left.
//      Beds (continuous loops) are measured as broadband RMS after the panner, per ear.
//      Event sources (sheep) get a 1 kHz test tone at the source input; its FFT bin is read per ear.
//      Each row also holds the values the app computed: source gain and panner distance gain.
//   3. ?control=orbit, both scenes     -> every computed gain / cutoff / bus value at presets
//      1, 5, 3. This is the "orbit mix unchanged" reference: diff it between two builds.
// Taps are parallel analysers on the original connect(), so the graph under test is unchanged.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const distDir = path.resolve(process.argv[2] || 'dist');
const outFile = process.argv[3] || 'scratch/fp_audio_probe.json';

// Panner creation order in src/scene/audio.ts buildGraph().
const SOURCES = ['lowerFall', 'upperFall', 'brook', 'mill', 'groveFL', 'groveBL', 'groveBC', 'hearth', 'castleAir',
  'sheepCastle', 'sheepMeadow', 'sheepMill', 'birdSky', 'birdForest', 'birdCastle'];

// Walker tests. `dir` is the walkable side of the source (unit xz), `far` a walkable point across the plate.
// `at` overrides the stand point for "next to": the visible thing the sound belongs to.
const TESTS = [
  { source: 'lowerFall', kind: 'bed', dir: [0.94, 0.34], far: [-2.6, -4.6] },
  // The brook source is under the bridge arch: drop from below the deck to stand in the stream bed.
  { source: 'brook', kind: 'bed', dir: [0.3, 0.95], far: [-2.6, -4.6], nearDrop: 1.0 },
  { source: 'sheepMeadow', kind: 'event', dir: [-0.6, -0.8], far: [-2.6, -4.6] },
  // Modern scene: the right-hand pair grazes at (4.55, 4.15) and (6.65, 3.85) (life.ts sheepSpecs).
  { source: 'sheepCastle', kind: 'event', dir: [-0.8, -0.6], far: [-2.6, -4.6], at: [4.55, 4.15] },
];

const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://x').pathname;
  const file = path.join(distDir, pathname === '/' ? '/index.html' : pathname);
  if (fs.existsSync(file) && fs.statSync(file).isFile()) {
    res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://localhost:${server.address().port}`;

const executablePath = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));
const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--autoplay-policy=user-gesture-required', '--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'],
});

const initScript = (names) => {
  const A = (window.__A = { ctx: null, src: {}, edges: new Map(), master: null, taps: null, win: null, toneBin: 0, tone: null });
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (dest, ...rest) {
    const r = connect.call(this, dest, ...rest);
    if (dest instanceof AudioNode) {
      if (!A.edges.has(dest)) A.edges.set(dest, []);
      A.edges.get(dest).push(this);
      if (dest instanceof AudioDestinationNode && !A.master) A.master = this;
    }
    return r;
  };
  const P = window.AudioContext.prototype;
  const createPanner = P.createPanner;
  let count = 0;
  P.createPanner = function (...args) {
    const p = createPanner.apply(this, args);
    const name = names[count++];
    if (name) { A.ctx = this; A.src[name] = p; }
    return p;
  };

  const analyser = (node, channel) => {
    const a = A.ctx.createAnalyser();
    a.fftSize = 2048;
    a.smoothingTimeConstant = 0;
    if (channel === undefined) connect.call(node, a);
    else connect.call(node, a, channel);
    return a;
  };
  A.installTaps = () => {
    A.taps = {};
    for (const [name, p] of Object.entries(A.src)) {
      const split = A.ctx.createChannelSplitter(2);
      connect.call(p, split);
      A.taps[name] = { l: analyser(split, 0), r: analyser(split, 1) };
    }
    A.taps.master = { l: analyser(A.master) };
    // A bin centre, so the analyser window does not smear the tone.
    A.toneBin = Math.round(1000 / (A.ctx.sampleRate / 2048));
    const tbuf = new Float32Array(2048);
    const fbuf = new Float32Array(1024);
    setInterval(() => {
      if (!A.win) return;
      for (const [name, t] of Object.entries(A.taps)) {
        const w = (A.win[name] ??= { l: 0, r: 0, n: 0, tl: [], tr: [] });
        for (const ear of ['l', 'r']) {
          const an = t[ear];
          if (!an) continue;
          an.getFloatTimeDomainData(tbuf);
          let s = 0;
          for (let i = 0; i < tbuf.length; i++) s += tbuf[i] * tbuf[i];
          w[ear] += s / tbuf.length;
          if (A.tone === name) { an.getFloatFrequencyData(fbuf); w['t' + ear].push(fbuf[A.toneBin]); }
        }
        w.n++;
      }
    }, 20);
  };
  const chain = (p) => { const gain = A.edges.get(p)[0]; return { gain, lp: A.edges.get(gain)[0] }; };
  A.toneOn = (name) => {
    const osc = A.ctx.createOscillator();
    osc.frequency.value = A.toneBin * (A.ctx.sampleRate / 2048);
    const g = A.ctx.createGain();
    g.gain.value = 0.05;
    connect.call(osc, g);
    connect.call(g, chain(A.src[name]).lp);
    osc.start();
    A.tone = name;
    A.toneNodes = { osc, g };
  };
  A.toneOff = () => {
    if (!A.toneNodes) return;
    A.toneNodes.osc.stop();
    A.toneNodes.g.disconnect();
    A.toneNodes = null;
    A.tone = null;
  };
  A.state = () => {
    const L = A.ctx.listener;
    const lp = [L.positionX.value, L.positionY.value, L.positionZ.value];
    const out = { listener: lp, sources: {}, bus: {} };
    for (const [name, p] of Object.entries(A.src)) {
      const { gain, lp: filter } = chain(p);
      const pos = [p.positionX.value, p.positionY.value, p.positionZ.value];
      const d = Math.hypot(pos[0] - lp[0], pos[1] - lp[1], pos[2] - lp[2]);
      const distGain = p.refDistance / (p.refDistance + p.rolloffFactor * (Math.max(d, p.refDistance) - p.refDistance));
      out.sources[name] = { ref: p.refDistance, rolloff: p.rolloffFactor, pos, d, gain: gain.gain.value, distGain, cutoff: filter.frequency.value };
    }
    // destination <- limiter <- air shelf <- fadeGain <- masterGain <- [dryBus, reverb <- wetBus]
    const fade = A.edges.get(A.edges.get(A.master)[0])[0];
    const master = A.edges.get(fade)[0];
    const [dry, reverb] = A.edges.get(master);
    out.bus = { master: master.gain.value, fade: fade.gain.value, dry: dry.gain.value, wet: A.edges.get(reverb)[0].gain.value };
    return out;
  };
};

const db = (x) => +(10 * Math.log10(x + 1e-12)).toFixed(1);
const amp = (x) => +(20 * Math.log10(x + 1e-9)).toFixed(1);
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? +s[Math.floor(s.length / 2)].toFixed(1) : null; };
const errors = [];

async function open(query) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(initScript, SOURCES);
  await page.goto(`${origin}/?probe=1&${query}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, null, { timeout: 90000 });
  await page.waitForFunction((n) => Object.keys(window.__A.src).length >= n && window.__A.master, SOURCES.length, { timeout: 90000 });
  await page.evaluate(() => window.__A.installTaps());
  return page;
}
const audioState = (page) => page.evaluate(() => ({ ctx: window.__A.ctx.state, fade: +window.__A.state().bus.fade.toFixed(3) }));

/** RMS (and tone bin) per ear for `names` over `ms`, plus the computed values at the end. */
async function measure(page, ms, names) {
  await page.evaluate(() => { window.__A.win = {}; });
  await page.waitForTimeout(ms);
  return page.evaluate((names) => {
    const A = window.__A;
    const w = A.win;
    A.win = null;
    const state = A.state();
    const rows = {};
    for (const name of names) {
      const v = w[name];
      rows[name] = { l: v.l / v.n, r: v.r / v.n, tl: v.tl, tr: v.tr, ...(state.sources[name] ?? {}) };
    }
    return { rows, bus: state.bus, listener: state.listener };
  }, names);
}

const report = { dist: distDir, start: {}, walker: [], orbit: {}, errors };

// 1. Key press only.
{
  const page = await open('scene=modern&control=first');
  const before = await audioState(page);
  await page.keyboard.press('KeyW');
  await page.waitForTimeout(3500);
  report.start.key = { before, after: await audioState(page) };
  await page.close();
}

// 2. Canvas click, then the walker poses.
{
  const page = await open('scene=modern&control=first');
  const box = await page.locator('canvas').first().boundingBox();
  const before = await audioState(page);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(3500);
  report.start.click = {
    before,
    after: await audioState(page),
    pointerLocked: await page.evaluate(() => document.pointerLockElement === document.querySelector('canvas')),
  };

  // Drop the walker from above so it lands on the ground, then read where it stands.
  const stand = async (x, z, dropY) => {
    await page.evaluate(([x, y, z]) => window.__FP__.setPose(x, y, z, 0, 0), [x, dropY, z]);
    await page.waitForTimeout(900);
    return page.evaluate(() => window.__FP__.getState());
  };
  const face = (st, yaw) => page.evaluate(([x, y, z, yaw]) => window.__FP__.setPose(x, y, z, yaw, 0), [st.x, st.y, st.z, yaw]);

  for (const t of TESTS) {
    const src = (await page.evaluate(() => window.__A.state())).sources[t.source].pos;
    const anchor = t.at ?? [src[0], src[2]];
    if (t.kind === 'event') await page.evaluate((n) => window.__A.toneOn(n), t.source);
    const row = async (label, x, z, side, dropY = 3.2) => {
      let st = await stand(x, z, dropY);
      // The source direction in the walker's frame: right = (cos yaw, -sin yaw).
      const ux = src[0] - st.x, uz = src[2] - st.z;
      const yawRight = Math.atan2(-uz, ux);
      await face(st, side === 'left' ? yawRight + Math.PI : side === 'right' ? yawRight : yawRight + Math.PI / 2);
      await page.waitForTimeout(1200);
      st = await page.evaluate(() => window.__FP__.getState());
      const m = await measure(page, 4000, [t.source, 'master']);
      const v = m.rows[t.source];
      const out = {
        source: t.source, pose: label, feet: [st.x, st.y, st.z], dist: +v.d.toFixed(2),
        gain: +v.gain.toFixed(4), distGain: +v.distGain.toFixed(4), netDb: amp(v.gain * v.distGain), cutoff: Math.round(v.cutoff),
        masterRms: db(m.rows.master.l), busMaster: +m.bus.master.toFixed(3),
      };
      if (t.kind === 'bed') Object.assign(out, { L: db(v.l), R: db(v.r) });
      else Object.assign(out, { L: median(v.tl), R: median(v.tr) });
      out.LminusR = +(out.L - out.R).toFixed(1);
      report.walker.push(out);
    };
    await row('far', t.far[0], t.far[1], 'ahead');
    await row('3.5 away', anchor[0] + t.dir[0] * 3.5, anchor[1] + t.dir[1] * 3.5, 'ahead');
    await row('next to', anchor[0] + t.dir[0] * 0.3, anchor[1] + t.dir[1] * 0.3, 'ahead', t.nearDrop);
    await row('on right', anchor[0] + t.dir[0] * 1.6, anchor[1] + t.dir[1] * 1.6, 'right');
    await row('on left', anchor[0] + t.dir[0] * 1.6, anchor[1] + t.dir[1] * 1.6, 'left');
    await page.evaluate(() => window.__A.toneOff());
  }
  await page.close();
}

// 3. Orbit reference: computed values at fixed presets. The sky bird flies, so it is left out.
for (const scene of ['modern', 'classic']) {
  const page = await open(`scene=${scene}`);
  report.orbit[scene] = {};
  for (const key of ['1', '5', '3']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(6000);
    const m = await measure(page, scene === 'modern' ? 8000 : 200, ['master']);
    const st = await page.evaluate(() => window.__A.state());
    delete st.sources.birdSky;
    const r4 = (x) => +x.toFixed(4);
    report.orbit[scene]['preset' + key] = {
      masterRms: db(m.rows.master.l),
      bus: Object.fromEntries(Object.entries(st.bus).map(([k, v]) => [k, r4(v)])),
      sources: Object.fromEntries(Object.entries(st.sources).map(([k, v]) => [k, { ref: r4(v.ref), rolloff: r4(v.rolloff), pos: v.pos.map(r4), gain: r4(v.gain), distGain: r4(v.distGain), cutoff: Math.round(v.cutoff) }])),
    };
  }
  await page.close();
}

await browser.close();
server.close();
fs.writeFileSync(outFile, JSON.stringify(report, null, 1));

console.log('start by key  :', JSON.stringify(report.start.key));
console.log('start by click:', JSON.stringify(report.start.click));
console.log('\nwalker (beds: RMS dBFS per ear; sheep: 1 kHz tone bin dB per ear; netDb = source gain x distance gain)');
console.log('source       pose       dist  gain    distGain  netDb  cutoff      L      R   L-R  masterRms');
for (const r of report.walker) {
  console.log(
    r.source.padEnd(12), r.pose.padEnd(9), String(r.dist).padStart(5), String(r.gain).padStart(7), String(r.distGain).padStart(8),
    String(r.netDb).padStart(6), String(r.cutoff).padStart(6), String(r.L).padStart(7), String(r.R).padStart(6), String(r.LminusR).padStart(5), String(r.masterRms).padStart(9)
  );
}
console.log('\norbit master RMS (modern):', Object.entries(report.orbit.modern).map(([k, v]) => `${k} ${v.masterRms}`).join('  '));
console.log('orbit bus (modern preset5):', JSON.stringify(report.orbit.modern.preset5.bus));
console.log('errors:', errors.length ? errors : 'none');
console.log('wrote', outFile);
