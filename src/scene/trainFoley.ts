/**
 * Synthesised sound of the small narrow-gauge steam train.
 *
 * Every sound here is a physical event shaped in code, not a filtered noise bed:
 * - A chuff is one exhaust beat: a burst of steam eddies blasted up the chimney. Each eddy is a
 *   sub-millisecond pressure grain; the train of grains rings the chimney's own air modes (a short
 *   open pipe, so a mid-pitched, quick "chuff") plus a softer blast-pipe hiss that dies first.
 * - A rail clack is one axle dropping over a rail joint: two contacts a few milliseconds apart
 *   (off the trailing rail end, onto the next), ringing the rail's bending modes, the wheel's tyre
 *   and what carries the rail (sleeper, timber trestle or iron girders).
 * - The whistle is three chimes blown by steam: pipe tones whose pitch follows the valve pressure.
 * - A rod clank is the side rod tapping its crank pin as the load reverses.
 * - A squeak is the wheel flange sticking and slipping on a tight curve, ringing the tyre.
 * Pure functions, no DOM: the bank is baked once at audio start and measured offline
 * (scratch/train/measure.ts) with the same code.
 */

const TAU = Math.PI * 2;

/** Deterministic 32-bit PRNG so every variant is the same each session (and in the offline probe). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Biquad = [number, number, number, number, number];

/** RBJ band-pass (0 dB peak), low-pass and high-pass coefficients. */
function biquad(type: 'bp' | 'lp' | 'hp', f: number, q: number, sr: number): Biquad {
  const w = (TAU * f) / sr;
  const cw = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  let b0: number, b1: number, b2: number;
  if (type === 'bp') {
    b0 = alpha; b1 = 0; b2 = -alpha;
  } else if (type === 'lp') {
    b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2;
  } else {
    b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2;
  }
  return [b0 / a0, b1 / a0, b2 / a0, (-2 * cw) / a0, (1 - alpha) / a0];
}

function filterInPlace(x: Float32Array, c: Biquad): void {
  const [b0, b1, b2, a1, a2] = c;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const xi = x[i];
    const yi = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = xi; y2 = y1; y1 = yi;
    x[i] = yi;
  }
}

/** Adds `src` through one resonant mode (band-pass at f, quality q) into `out`, scaled by `gain`. */
function addMode(out: Float32Array, src: Float32Array, f: number, q: number, gain: number, sr: number): void {
  if (f >= sr * 0.45) return;
  const [b0, b1, b2, a1, a2] = biquad('bp', f, q, sr);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < src.length; i++) {
    const xi = src[i];
    const yi = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = xi; y2 = y1; y1 = yi;
    out[i] += yi * gain;
  }
}

/** Peak-normalises to `peak` and fades the last 10 ms (filter ring-out only; the event is already over). */
function finish(out: Float32Array, peak: number, sr: number): Float32Array {
  let m = 1e-9;
  for (let i = 0; i < out.length; i++) m = Math.max(m, Math.abs(out[i]));
  const k = peak / m;
  const fade = Math.round(0.01 * sr);
  for (let i = 0; i < out.length; i++) {
    const tail = out.length - i;
    out[i] *= k * (tail < fade ? tail / fade : 1);
  }
  return out;
}

/**
 * One exhaust beat. The blast is a burst of eddy grains whose rate follows the valve opening:
 * a fast rise (~6 ms) and a quick fall as the cylinder empties, with a softer tail as the
 * last steam leaves the chimney. The grains ring the chimney air column (fundamental ~380-450 Hz,
 * odd-ish partials of a short flared pipe) for the "chuff" body, and a broad 1.2-3.2 kHz blast
 * hiss that dies first, so the onset is crisp and the tail is round. Output peaks at 0.9.
 */
export function renderChuff(seed: number, sr: number): Float32Array {
  const rand = mulberry32(seed * 2654435761 + 7);
  const dur = 0.26;
  const n = Math.ceil(dur * sr);
  const grainsBody = new Float32Array(n);
  const grainsHiss = new Float32Array(n);
  const rise = 0.005 + 0.003 * rand();
  const fall = 0.032 + 0.012 * rand();
  const tail = 0.075 + 0.02 * rand();
  // Eddies per second at the peak of the blast: dense enough to be a breath, sparse enough that
  // each grain still has its own contour (grain kurtosis stays above Gaussian noise).
  const rate = 5200;
  let t = -Math.log(1 - rand()) / rate;
  while (t < dur) {
    const e = t < rise
      ? Math.sin((t / rise) * Math.PI * 0.5) ** 2
      : 0.75 * Math.exp(-(t - rise) / fall) + 0.25 * Math.exp(-(t - rise) / tail);
    const i = Math.floor(t * sr);
    if (i < n && rand() < e) {
      const a = (rand() < 0.5 ? -1 : 1) * (0.4 + 0.6 * rand());
      grainsBody[i] += a * e;
      // The hiss is the jet itself: strongest while the valve is wide open.
      const hissEnv = t < rise ? 1 : Math.exp(-(t - rise) / (fall * 0.6));
      grainsHiss[i] += a * hissEnv;
    }
    t += -Math.log(1 - rand()) / rate;
  }

  const out = new Float32Array(n);
  // Chimney: a short flared pipe on a small engine. Its modes sit a little off integer ratios.
  const f0 = 380 + 70 * rand();
  addMode(out, grainsBody, f0, 3.2, 1.0, sr);
  addMode(out, grainsBody, f0 * 2.06, 4.0, 0.62, sr);
  addMode(out, grainsBody, f0 * 3.1, 4.5, 0.36, sr);
  // Smokebox volume: only a trace of a low puff (a full one read as a heavy, woody thump).
  addMode(out, grainsBody, 190 + 30 * rand(), 1.1, 0.12, sr);
  // Blast-pipe hiss: broad, damped, gone by the time the body rings out.
  addMode(out, grainsHiss, 1500 + 500 * rand(), 0.9, 0.2, sr);
  addMode(out, grainsHiss, 2700 + 500 * rand(), 1.3, 0.06, sr);

  filterInPlace(out, biquad('hp', 220, 0.707, sr));
  filterInPlace(out, biquad('lp', 3400, 0.707, sr));
  filterInPlace(out, biquad('lp', 5600, 0.6, sr));
  return finish(out, 0.9, sr);
}

/** Chuff variants baked. */
export const CHUFF_VARIANTS = 8;

/** What the rails stand on where the axle crosses the joint (the tunnel floor is ground). */
export type ClackDeck = 'ground' | 'timber' | 'iron';
export const CLACK_DECKS: readonly ClackDeck[] = ['ground', 'timber', 'iron'];

/**
 * One axle over a rail joint: the wheel leaves the trailing rail end and strikes the next rail
 * 3-6 ms later, so each clack is a double contact ("cl-ack"), the second one harder. Each contact
 * is a ~0.35 ms half-sine force (a worn wheel on a worn rail end) that rings the rail's bending modes (inharmonic,
 * damped by the fastenings), the wheel tyre (a few bright, weak, long modes) and what carries the
 * rail: on ground a short sleeper knock; on a timber trestle a duller, woody knock of the bents
 * and the rail rings less; on the iron viaduct the girders and deck plates ring hollow and low
 * after the strike, and the rail, free of ballast, rings longer. Output peaks at 0.9.
 */
export function renderRailClack(seed: number, deck: ClackDeck, sr: number): Float32Array {
  const rand = mulberry32(seed * 2246822519 + (deck === 'ground' ? 3 : deck === 'timber' ? 5 : 11));
  const dur = deck === 'iron' ? 0.45 : 0.32;
  const n = Math.ceil(dur * sr);
  const force = new Float32Array(n);
  const gap = 0.003 + 0.003 * rand();
  const hits: Array<[number, number]> = [[0.004, 0.55 + 0.15 * rand()], [0.004 + gap, 1]];
  for (const [at, amp] of hits) {
    const len = Math.max(4, Math.round((0.0003 + 0.00015 * rand()) * sr));
    const s = Math.floor(at * sr);
    for (let i = 0; i < len && s + i < n; i++) force[s + i] += amp * Math.sin((Math.PI * i) / len);
  }
  // A little roughness on the contact (scale, burrs on the rail end) so no two clacks are a pure pulse.
  for (let i = 0; i < n; i++) if (force[i] !== 0) force[i] *= 0.85 + 0.3 * rand();

  const out = new Float32Array(n);
  const k = 0.94 + 0.12 * rand();
  // A band-pass's ring amplitude from an impulse falls as 1/Q, so each mode's level is given as
  // its ring level and multiplied back by Q here.
  // Rail bending modes: inharmonic, Q set so the rail rings ~60-120 ms (a tick with a short ring).
  const railQ = deck === 'iron' ? 1.4 : deck === 'timber' ? 0.75 : 1;
  const railG = deck === 'timber' ? 0.55 : 1;
  const rail: Array<[number, number, number]> = [[690, 30, 0.7], [1240, 40, 1.0], [1980, 45, 0.6], [2870, 48, 0.28]];
  for (const [f, q, g] of rail) addMode(out, force, f * k * (0.97 + 0.06 * rand()), q * railQ, g * railG * q * railQ, sr);
  // Wheel tyre: brighter, weaker, a little longer.
  const tyre = 2300 + 400 * rand();
  addMode(out, force, tyre, 70, 0.07 * 70, sr);
  addMode(out, force, tyre * 1.52, 80, 0.03 * 80, sr);
  if (deck === 'ground') {
    // Sleeper knock in ballast: a light weight under the steel, short and damped.
    addMode(out, force, 260 + 50 * rand(), 3.0, 0.6 * 3, sr);
  } else if (deck === 'timber') {
    // Trestle bents and stringers: a soft, dull knock under a damped rail.
    const w = 0.92 + 0.16 * rand();
    const wood: Array<[number, number, number]> = [[290, 8, 0.5], [470, 9, 0.4]];
    for (const [f, q, g] of wood) addMode(out, force, f * w, q, g * q, sr);
  } else {
    // Iron girders and deck plates: a few low, lightly damped plate modes, the hollow ring
    // (~0.18 s to -40 dB at 255 Hz, short enough that the next axle's clack lands on silence);
    // the tie on the girder gives only a light knock.
    const w = 0.94 + 0.12 * rand();
    const girder: Array<[number, number, number]> = [[255, 32, 0.85], [395, 38, 1.05], [610, 42, 0.75], [840, 42, 0.45], [1130, 40, 0.3]];
    for (const [f, q, g] of girder) addMode(out, force, f * w * (0.98 + 0.04 * rand()), q, g * q, sr);
    addMode(out, force, 230 + 40 * rand(), 3.0, 0.6 * 3, sr);
  }

  filterInPlace(out, biquad('hp', 220, 0.707, sr));
  filterInPlace(out, biquad('lp', deck === 'timber' ? 3200 : 3800, 0.707, sr));
  filterInPlace(out, biquad('lp', 6000, 0.6, sr));
  return finish(out, 0.9, sr);
}

/** Rail clack variants baked per deck. */
export const CLACK_VARIANTS = 8;

/**
 * One blow of the little multi-chime whistle: three short pipes sounding a bright chord
 * (~0.9-1.3 kHz). Steam pressure builds as the valve opens, so each chime scoops up into pitch
 * over ~0.12 s behind a breath of steam, holds with the slow beating of pipes never quite in tune,
 * and sags in pitch as the valve closes. Each chime is its pipe tone (fundamental, weak 2nd and 3rd
 * partials) plus the jet's eddies ringing that pipe (a breathy edge). Output peaks at 0.9.
 */
export function renderWhistle(seed: number, sr: number): Float32Array {
  const rand = mulberry32(seed * 3266489917 + 13);
  return blowWhistle(rand, 1.0 + 0.3 * rand(), 0.09, 0.28, sr);
}

/** Whistle variants baked. */
export const WHISTLE_VARIANTS = 3;

/**
 * One short peep of the same whistle, a warning to someone on the line: the valve is snapped open
 * and shut, so the chord barely settles (~0.15 s of tone) before it sags away. Output peaks at 0.9.
 */
export function renderWhistlePeep(seed: number, sr: number): Float32Array {
  const rand = mulberry32(seed * 2246822519 + 29);
  return blowWhistle(rand, 0.1 + 0.04 * rand(), 0.05, 0.09, sr);
}

/** Peep variants baked. */
export const PEEP_VARIANTS = 3;

/** One blow with the valve open `hold` s, opening over `open` s and closing over `close` s. */
function blowWhistle(rand: () => number, hold: number, open: number, close: number, sr: number): Float32Array {
  const dur = open + hold + close + 0.45;
  const n = Math.ceil(dur * sr);
  const out = new Float32Array(n);
  const base = 900 * (0.97 + 0.06 * rand());
  const chimes = [1, 1.19, 1.5];
  const jet = new Float32Array(n);
  // Valve envelope 0..1 and the pressure that sets each chime's pitch.
  const valve = (t: number) => (t < open ? Math.sin((t / open) * Math.PI * 0.5) ** 2 : t < open + hold ? 1 : t < open + hold + close ? Math.cos(((t - open - hold) / close) * Math.PI * 0.5) ** 2 : 0);
  // Jet eddies: dense grains following the valve, a little stronger while it opens.
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const v = valve(t);
    if (v > 0 && rand() < 0.35) jet[i] = (rand() * 2 - 1) * v * (t < 0.15 ? 1.6 : 1);
  }
  for (let c = 0; c < chimes.length; c++) {
    const f0 = base * chimes[c] * (1 + 0.004 * (rand() - 0.5));
    const lvl = [1, 0.8, 0.62][c];
    const vibHz = 4.5 + 2 * rand();
    let ph = rand() * TAU;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const v = valve(t);
      if (v <= 0 && t > open) continue;
      // Pitch follows pressure: up from -6 % as the valve opens, down -4 % as it closes.
      const scoop = t < open + 0.03 ? -0.06 * (1 - t / (open + 0.03)) ** 2 : 0;
      const sag = t > open + hold ? -0.04 * Math.min(1, (t - open - hold) / close) : 0;
      const f = f0 * (1 + scoop + sag + 0.0025 * Math.sin(TAU * vibHz * t));
      ph += (TAU * f) / sr;
      // The tone needs a little pressure before it speaks: it lags the breath by ~30 ms.
      const speak = Math.min(1, Math.max(0, (t - 0.03) / 0.06));
      const a = v * speak * lvl;
      out[i] += a * (Math.sin(ph) + 0.16 * Math.sin(2 * ph + 0.4) + 0.05 * Math.sin(3 * ph + 1.1));
    }
    addMode(out, jet, f0, 60, 0.05 * 60 * lvl, sr);
  }
  // The breath itself: broad and soft, mostly heard in the first instant.
  addMode(out, jet, 2200, 1.2, 0.05, sr);
  filterInPlace(out, biquad('hp', 300, 0.707, sr));
  filterInPlace(out, biquad('lp', 5000, 0.707, sr));
  return finish(out, 0.9, sr);
}

/**
 * The brakes going on: steam let into the brake cylinder and out at the ejector, a jet of fine
 * eddies ringing broad bands around 1-2.5 kHz. It bursts in over ~0.12 s (soft, no click), eases as
 * the pressure equalises, and dies away over ~1.5 s. Kept dark, nothing much above 4 kHz, so it
 * reads as steam, not hiss. Output peaks at 0.9.
 */
export function renderBrakeHiss(seed: number, sr: number): Float32Array {
  const rand = mulberry32(seed * 1597334677 + 41);
  const dur = 2.2;
  const n = Math.ceil(dur * sr);
  const jet = new Float32Array(n);
  const rate = 6000;
  const fall = 0.5 + 0.1 * rand();
  let t = -Math.log(1 - rand()) / rate;
  while (t < dur) {
    const rise = Math.min(1, t / 0.12);
    const env = rise * rise * (3 - 2 * rise) * (0.35 + 0.65 * Math.exp(-t / 0.25)) * Math.exp(-Math.max(0, t - 0.25) / fall);
    jet[Math.floor(t * sr)] += (rand() * 2 - 1) * env;
    t += -Math.log(1 - rand()) / rate;
  }
  const out = new Float32Array(n);
  addMode(out, jet, 1100 * (0.95 + 0.1 * rand()), 1.3, 1.0, sr);
  addMode(out, jet, 2100 * (0.95 + 0.1 * rand()), 1.6, 0.5, sr);
  addMode(out, jet, 650, 1.2, 0.3, sr);
  filterInPlace(out, biquad('hp', 400, 0.707, sr));
  filterInPlace(out, biquad('lp', 3400, 0.707, sr));
  filterInPlace(out, biquad('lp', 4200, 0.6, sr));
  return finish(out, 0.9, sr);
}

/** Brake hiss variants baked. */
export const BRAKE_VARIANTS = 2;

/**
 * A soft side-rod knock: the rod's bushes have a little play, so as the load reverses at each dead
 * centre the rod shifts and taps its crank pin. One soft contact (~0.4 ms) rings small steel
 * parts (a few modes, ~40 ms) over a muffled thunk of the rod's mass. Output peaks at 0.9.
 */
export function renderRodClank(seed: number, sr: number): Float32Array {
  const rand = mulberry32(seed * 668265263 + 29);
  const n = Math.ceil(0.18 * sr);
  const force = new Float32Array(n);
  const len = Math.max(4, Math.round((0.0003 + 0.0002 * rand()) * sr));
  const s0 = Math.floor(0.003 * sr);
  for (let i = 0; i < len; i++) force[s0 + i] = Math.sin((Math.PI * i) / len) * (0.9 + 0.2 * rand());
  const out = new Float32Array(n);
  const k = 0.93 + 0.14 * rand();
  const parts: Array<[number, number, number]> = [[1150, 18, 0.8], [1720, 22, 1.0], [2450, 26, 0.6], [3300, 28, 0.3]];
  for (const [f, q, g] of parts) addMode(out, force, f * k * (0.97 + 0.06 * rand()), q, g * q, sr);
  addMode(out, force, 420 + 60 * rand(), 5, 0.9 * 5, sr);
  filterInPlace(out, biquad('hp', 250, 0.707, sr));
  filterInPlace(out, biquad('lp', 3800, 0.707, sr));
  return finish(out, 0.9, sr);
}

/** Rod clank variants baked. */
export const CLANK_VARIANTS = 6;

/**
 * One flange squeak on a tight curve: the wheel tyre sticks and slips across the railhead, and each
 * slip kicks the tyre's own ring mode, so the squeak is a tone (1.7-2.6 kHz) whose loudness
 * wavers with the stick-slip. It fades in (~0.15 s) and out; no crisp attack. Output peaks at 0.9.
 */
export function renderSqueak(seed: number, sr: number): Float32Array {
  const rand = mulberry32(seed * 1597334677 + 31);
  const rise = 0.14 + 0.06 * rand();
  const hold = 0.2 + 0.35 * rand();
  const fall = 0.18 + 0.08 * rand();
  const body = rise + hold + fall;
  const n = Math.ceil((body / 0.72) * sr);
  const fm = 1700 + 900 * rand();
  const slips = new Float32Array(n);
  // Stick-slip: one slip per tyre cycle with jitter, its strength wandering slowly (the squeak
  // catches, falters, catches again).
  const wobHz = 3 + 4 * rand();
  const wobPh = rand() * TAU;
  let t = 0;
  while (t < body) {
    const e = t < rise ? Math.sin((t / rise) * Math.PI * 0.5) ** 2 : t < rise + hold ? 1 : Math.cos(((t - rise - hold) / fall) * Math.PI * 0.5) ** 2;
    const w = 0.6 + 0.4 * Math.sin(TAU * wobHz * t + wobPh);
    const i = Math.floor(t * sr);
    if (i < n) slips[i] += e * w * (0.8 + 0.4 * rand());
    t += (1 / fm) * (1 + 0.02 * (rand() - 0.5));
  }
  const out = new Float32Array(n);
  addMode(out, slips, fm, 120, 120, sr);
  addMode(out, slips, fm * 1.48, 140, 0.08 * 140, sr);
  filterInPlace(out, biquad('hp', 600, 0.707, sr));
  filterInPlace(out, biquad('lp', 4200, 0.707, sr));
  return finish(out, 0.9, sr);
}

/** Squeak variants baked. */
export const SQUEAK_VARIANTS = 6;

/** Seconds in one bed loop. Every slow modulation completes whole cycles in it, so it loops seamlessly. */
export const BED_LOOP_SEC = 6;

/**
 * Runs a two-pole filter over a looping buffer twice and keeps the second pass, so the filter's
 * state at the loop point is its steady state and the wrap has no seam.
 */
function addModeLooped(out: Float32Array, src: Float32Array, f: number, q: number, gain: number, sr: number): void {
  if (f >= sr * 0.45) return;
  const [b0, b1, b2, a1, a2] = biquad('bp', f, q, sr);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < src.length; i++) {
      const xi = src[i];
      const yi = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = xi; y2 = y1; y1 = yi;
      if (pass === 1) out[i] += yi * gain;
    }
  }
}

function filterLooped(x: Float32Array, c: Biquad): void {
  const [b0, b1, b2, a1, a2] = c;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  const copy = Float32Array.from(x);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < copy.length; i++) {
      const xi = copy[i];
      const yi = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = xi; y2 = y1; y1 = yi;
      if (pass === 1) x[i] = yi;
    }
  }
}

/** Scales to a given RMS (beds are mixed by their steady level, not their peaks). */
function toRms(out: Float32Array, rms: number): Float32Array {
  let e = 0;
  for (let i = 0; i < out.length; i++) e += out[i] * out[i];
  const k = rms / Math.sqrt(e / out.length + 1e-20);
  for (let i = 0; i < out.length; i++) out[i] *= k;
  return out;
}

/**
 * The train rolling, as one seamless loop: the wheels run over the rail's fine roughness, each
 * bump a tiny contact (thousands a second, sizes uneven) that rings the wheel-rail contact band
 * of small light wheels (~0.9-1.6 kHz) over a faint trace of the car bodies. What carries the
 * rails adds a little: a faint knock on the timber trestle, a light hollow drum on the iron
 * viaduct; on ground nothing (the ballast soaks it up). The
 * roughness swells and eases slowly (worn and smooth stretches of rail). RMS 0.25.
 * A generator: each step is one pass (~5 ms), so a bake spreads over background tasks.
 */
export function* rollLoopSteps(deck: ClackDeck, sr: number): Generator<void, Float32Array> {
  const rand = mulberry32(deck === 'ground' ? 101 : deck === 'timber' ? 103 : 107);
  const n = Math.round(BED_LOOP_SEC * sr);
  const bumps = new Float32Array(n);
  const rate = 2600;
  // Slow swell: whole cycles per loop (1, 2 and 5 per 6 s).
  const ph = [rand() * TAU, rand() * TAU, rand() * TAU];
  let t = -Math.log(1 - rand()) / rate;
  while (t < BED_LOOP_SEC) {
    const u = t / BED_LOOP_SEC;
    const swell = 1 + 0.22 * Math.sin(TAU * u + ph[0]) + 0.14 * Math.sin(TAU * 2 * u + ph[1]) + 0.1 * Math.sin(TAU * 5 * u + ph[2]);
    bumps[Math.floor(t * sr) % n] += (rand() < 0.5 ? -1 : 1) * swell * (0.3 + 0.7 * rand() ** 2);
    t += -Math.log(1 - rand()) / rate;
  }
  yield;
  const out = new Float32Array(n);
  // Wheel-rail contact band of small, light wheels, with only a trace of the car bodies under it
  // (a heavy low body read as woody and loud close up).
  const modes: Array<[number, number, number]> = [
    [900 + 80 * rand(), 1.3, 0.6],
    [1500 + 100 * rand(), 1.6, 0.35],
    [240 + 30 * rand(), 1.4, 0.18],
  ];
  if (deck === 'timber') modes.push([320, 4, 0.14]);
  else if (deck === 'iron') modes.push([395, 12, 0.3], [610, 12, 0.3], [840, 12, 0.2]);
  for (const [f, q, g] of modes) {
    addModeLooped(out, bumps, f, q, g, sr);
    yield;
  }
  filterLooped(out, biquad('hp', 200, 0.707, sr));
  yield;
  filterLooped(out, biquad('lp', 2800, 0.707, sr));
  yield;
  filterLooped(out, biquad('lp', 3400, 0.6, sr));
  return toRms(out, 0.25);
}

/**
 * A soft steam hiss from the engine, as one seamless loop: steam escaping past glands and the
 * cylinder drains, a jet of fine eddies ringing broad bands around 1.5-3 kHz, its strength
 * wandering slowly as the leaks breathe. Kept dark (nothing much above 4 kHz) so it reads as
 * steam, not as hiss. RMS 0.25. A generator: each step is one pass (~5 ms).
 */
export function* steamHissLoopSteps(sr: number): Generator<void, Float32Array> {
  const rand = mulberry32(211);
  const n = Math.round(BED_LOOP_SEC * sr);
  const eddies = new Float32Array(n);
  const rate = 7000;
  const ph = [rand() * TAU, rand() * TAU, rand() * TAU];
  let t = -Math.log(1 - rand()) / rate;
  while (t < BED_LOOP_SEC) {
    const u = t / BED_LOOP_SEC;
    const breathe = 1 + 0.35 * Math.sin(TAU * 2 * u + ph[0]) + 0.2 * Math.sin(TAU * 3 * u + ph[1]) + 0.12 * Math.sin(TAU * 7 * u + ph[2]);
    eddies[Math.floor(t * sr) % n] += (rand() * 2 - 1) * breathe;
    t += -Math.log(1 - rand()) / rate;
  }
  yield;
  const out = new Float32Array(n);
  for (const [f, q, g] of [[1500, 1.1, 1.0], [2500, 1.4, 0.55], [800, 1.2, 0.35]] as const) {
    addModeLooped(out, eddies, f, q, g, sr);
    yield;
  }
  filterLooped(out, biquad('hp', 500, 0.707, sr));
  yield;
  filterLooped(out, biquad('lp', 3200, 0.707, sr));
  yield;
  filterLooped(out, biquad('lp', 4200, 0.6, sr));
  return toRms(out, 0.25);
}
