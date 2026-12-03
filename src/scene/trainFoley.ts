/**
 * Synthesised sound of the small narrow-gauge steam train.
 *
 * Every sound here is a physical event shaped in code, not a filtered noise bed:
 * - A chuff is one exhaust beat: a burst of steam eddies blasted up the chimney. Each eddy is a
 *   sub-millisecond pressure grain; the train of grains rings the chimney's own air modes (a short
 *   open pipe, so a mid-pitched, quick "chuff") plus a softer blast-pipe hiss that dies first.
 * - A rail clack is one axle dropping over a rail joint: two contacts a few milliseconds apart
 *   (off the trailing rail end, onto the next), ringing the rail's bending modes, the wheel's tyre
 *   and a short sleeper knock.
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
 * last steam leaves the chimney. The grains ring the chimney air column (fundamental ~330-400 Hz,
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
  // Chimney: a short flared pipe. Its modes sit a little off integer ratios.
  const f0 = 330 + 70 * rand();
  addMode(out, grainsBody, f0, 3.2, 1.0, sr);
  addMode(out, grainsBody, f0 * 2.06, 4.0, 0.62, sr);
  addMode(out, grainsBody, f0 * 3.1, 4.5, 0.36, sr);
  // Smokebox volume: a low, heavily damped puff under the pipe modes.
  addMode(out, grainsBody, 175 + 30 * rand(), 1.1, 0.45, sr);
  // Blast-pipe hiss: broad, damped, gone by the time the body rings out.
  addMode(out, grainsHiss, 1500 + 500 * rand(), 0.9, 0.34, sr);
  addMode(out, grainsHiss, 2700 + 500 * rand(), 1.3, 0.16, sr);

  filterInPlace(out, biquad('hp', 120, 0.707, sr));
  filterInPlace(out, biquad('lp', 4200, 0.707, sr));
  filterInPlace(out, biquad('lp', 5600, 0.6, sr));
  return finish(out, 0.9, sr);
}

/** Chuff variants baked. */
export const CHUFF_VARIANTS = 8;

/**
 * One axle over a rail joint: the wheel leaves the trailing rail end and strikes the next rail
 * 3-6 ms later, so each clack is a double contact ("cl-ack"), the second one harder. Each contact
 * is a ~0.2 ms half-sine force (steel on steel) that rings the rail's bending modes (inharmonic, damped by the
 * fastenings), the wheel tyre (a few bright, weak, long modes) and the sleeper (a short knock).
 * Output peaks at 0.9.
 */
export function renderRailClack(seed: number, sr: number): Float32Array {
  const rand = mulberry32(seed * 2246822519 + 3);
  const dur = 0.32;
  const n = Math.ceil(dur * sr);
  const force = new Float32Array(n);
  const gap = 0.003 + 0.003 * rand();
  const hits: Array<[number, number]> = [[0.004, 0.55 + 0.15 * rand()], [0.004 + gap, 1]];
  for (const [at, amp] of hits) {
    const len = Math.max(3, Math.round((0.00018 + 0.00012 * rand()) * sr));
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
  const rail: Array<[number, number, number]> = [[690, 30, 0.7], [1240, 40, 1.0], [1980, 45, 0.75], [2870, 48, 0.45]];
  for (const [f, q, g] of rail) addMode(out, force, f * k * (0.97 + 0.06 * rand()), q, g * q, sr);
  // Wheel tyre: brighter, weaker, a little longer.
  const tyre = 2300 + 400 * rand();
  addMode(out, force, tyre, 70, 0.12 * 70, sr);
  addMode(out, force, tyre * 1.52, 80, 0.06 * 80, sr);
  // Sleeper knock: the clack's weight, short and damped.
  addMode(out, force, 210 + 50 * rand(), 3.0, 1.6 * 3, sr);

  filterInPlace(out, biquad('hp', 140, 0.707, sr));
  filterInPlace(out, biquad('lp', 4600, 0.707, sr));
  filterInPlace(out, biquad('lp', 6000, 0.6, sr));
  return finish(out, 0.9, sr);
}

/** Rail clack variants baked. */
export const CLACK_VARIANTS = 8;
