/**
 * Synthesised plant rustle for the first-person walker.
 *
 * A rustle is not noise: it is many tiny leaf contacts, each one ringing at the leaf's own
 * resonance. So each event here is a swing envelope (the plant is pushed aside, then settles) that
 * fires sliding contact grains at a rate following the envelope; every grain is a few-millisecond
 * excitation through a two-pole leaf-mode resonator, brighter while the plant moves fastest.
 * Families differ in kind, not in level: grass is a light bright "shhh" of thin blades, ferns pulse
 * as their pinnae pass, bush leaves slide with a few soft flicks, broad leaves slide darker and
 * slower, spruce needles brush dry over a soft bough swish. Pure functions, no DOM: the bank is baked once at audio start and measured offline
 * (scratch/foley/measure.ts) with the same code.
 */

export type FoliageFamily = 'grass' | 'fern' | 'bush' | 'broadleaf' | 'spruce';
export const FOLIAGE_FAMILIES: readonly FoliageFamily[] = ['grass', 'fern', 'bush', 'broadleaf', 'spruce'];

/** 'push': the walker drives the plant aside. 'back': it swings home on its own, softer. */
export type FoliagePhase = 'push' | 'back';

interface GrainLayer {
  /** Contacts per second at the envelope's peak. */
  rate: number;
  /** Resonance band of the leaf mode (Hz). */
  fLo: number;
  fHi: number;
  q: number;
  /** Excitation decay (ms): how long the contact itself scrapes. */
  exLo: number;
  exHi: number;
  /** Second mode at f * ratio (0 = none) and its level. */
  mode2: number;
  mode2Gain: number;
  gain: number;
  /** Pinna flutter: contacts bunch at this rate (Hz) as frond segments pass; 0 = none. */
  flutterHz: number;
}

interface FamilySpec {
  /** Swing envelope: rise to the fastest point, then settle (s). */
  rise: number;
  fall: number;
  layers: GrainLayer[];
  /** Final tone shaping: gentle low cut, and a top that keeps it soft (Hz). */
  hp: number;
  lp: number;
}

// Pushing a plant aside is a sweep, not a footfall: leaves slide along the body (millisecond-long
// sliding contacts at low Q, no crisp ticks), the swish fades in over the push and out over the
// release, and nothing sits low enough to read as a thud (every layer above ~1 kHz).
const SPECS: Record<FoliageFamily, FamilySpec> = {
  // Thin blades sliding over cloth: the lightest, brightest "shhh".
  grass: {
    rise: 0.16, fall: 0.42, hp: 600, lp: 4000,
    layers: [
      { rate: 1600, fLo: 1800, fHi: 3600, q: 1.6, exLo: 1.5, exHi: 4.0, mode2: 0, mode2Gain: 0, gain: 0.6, flutterHz: 0 },
      { rate: 40, fLo: 2200, fHi: 3200, q: 3.0, exLo: 0.6, exHi: 1.2, mode2: 0, mode2Gain: 0, gain: 0.3, flutterHz: 0 },
    ],
  },
  // Frond pinnae combing past: the swish pulses gently (~22 Hz) as segments pass.
  fern: {
    rise: 0.18, fall: 0.45, hp: 450, lp: 3600,
    layers: [
      { rate: 1100, fLo: 1300, fHi: 3000, q: 2.0, exLo: 1.5, exHi: 4.0, mode2: 0, mode2Gain: 0, gain: 0.7, flutterHz: 22 },
    ],
  },
  // Small leaves sliding past each other, with a few soft leaf-edge flicks.
  bush: {
    rise: 0.15, fall: 0.45, hp: 500, lp: 3900,
    layers: [
      { rate: 1200, fLo: 1400, fHi: 3200, q: 2.2, exLo: 1.0, exHi: 3.0, mode2: 0, mode2Gain: 0, gain: 0.65, flutterHz: 0 },
      { rate: 60, fLo: 1800, fHi: 3000, q: 4.0, exLo: 0.5, exHi: 1.0, mode2: 1.6, mode2Gain: 0.4, gain: 0.35, flutterHz: 0 },
    ],
  },
  // Large soft leaves (hosta, ivy): a darker, slower slide of broad surfaces.
  broadleaf: {
    rise: 0.2, fall: 0.5, hp: 380, lp: 3300,
    layers: [
      { rate: 700, fLo: 1000, fHi: 2200, q: 2.2, exLo: 3.0, exHi: 7.0, mode2: 0, mode2Gain: 0, gain: 0.8, flutterHz: 0 },
      { rate: 500, fLo: 1800, fHi: 3200, q: 1.8, exLo: 1.0, exHi: 2.0, mode2: 0, mode2Gain: 0, gain: 0.35, flutterHz: 0 },
    ],
  },
  // Spruce: needles brushing dry over a soft bough swish.
  spruce: {
    rise: 0.18, fall: 0.5, hp: 500, lp: 4100,
    layers: [
      { rate: 1400, fLo: 2200, fHi: 3900, q: 1.5, exLo: 1.0, exHi: 2.5, mode2: 0, mode2Gain: 0, gain: 0.55, flutterHz: 0 },
      { rate: 500, fLo: 1100, fHi: 2000, q: 2.0, exLo: 3.0, exHi: 6.0, mode2: 0, mode2Gain: 0, gain: 0.45, flutterHz: 0 },
    ],
  },
};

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

/** Swing envelope 0..1: smooth rise to the fastest point, then a long soft settle to zero. */
function swingEnv(t: number, rise: number, fall: number): number {
  if (t < 0) return 0;
  if (t < rise) {
    const s = Math.sin((t / rise) * Math.PI * 0.5);
    return s * s;
  }
  const u = (t - rise) / fall;
  if (u >= 1) return 0;
  // exp(-3u) leaves a long quiet "shhh" tail (-19 dB halfway); the (1-u) factor lands it on zero.
  return Math.exp(-3 * u) * (1 - u);
}

/** RBJ band-pass (0 dB peak) and 2nd-order low/high-pass coefficients. */
function biquad(type: 'bp' | 'lp' | 'hp', f: number, q: number, sr: number): [number, number, number, number, number] {
  const w = (2 * Math.PI * f) / sr;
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

function filterInPlace(x: Float32Array, c: [number, number, number, number, number]): void {
  const [b0, b1, b2, a1, a2] = c;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const xi = x[i];
    const yi = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = xi; y2 = y1; y1 = yi;
    x[i] = yi;
  }
}

/** Adds one contact: a decaying noise excitation through a leaf-mode resonator (plus an optional 2nd mode). */
function addGrain(
  out: Float32Array, start: number, sr: number, rand: () => number,
  f: number, q: number, exMs: number, mode2: number, mode2Gain: number, amp: number,
): void {
  const exTau = (exMs / 1000) * sr;
  // Ring time of the resonator (to -60 dB) bounds the grain length.
  const ring = (q / (Math.PI * f)) * 6.9 * sr;
  const len = Math.min(out.length - start, Math.ceil(exTau * 7 + ring));
  if (len <= 4) return;
  const m1 = biquad('bp', f, q, sr);
  const m2 = mode2 > 0 && f * mode2 < sr * 0.4 ? biquad('bp', f * mode2, q * 1.2, sr) : null;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0, z1 = 0, z2 = 0;
  // 0.3 ms attack ramp: a contact starts soft, never as a click.
  const atk = Math.max(2, Math.round(0.0003 * sr));
  for (let i = 0; i < len; i++) {
    const env = (i < atk ? i / atk : 1) * Math.exp(-i / exTau);
    const ex = (rand() * 2 - 1) * env;
    const y = m1[0] * ex + m1[1] * x1 + m1[2] * x2 - m1[3] * y1 - m1[4] * y2;
    y2 = y1; y1 = y;
    let s = y;
    if (m2) {
      const z = m2[0] * ex + m2[1] * x1 + m2[2] * x2 - m2[3] * z1 - m2[4] * z2;
      z2 = z1; z1 = z;
      s += z * mode2Gain;
    }
    x2 = x1; x1 = ex;
    out[start + i] += s * amp;
  }
}

/**
 * Renders one rustle event, shaped "she-sss-shhh": a soft darker onset, brightest where the plant
 * moves fastest, then a long tail that darkens as it settles. A variant is 1-3 overlapping
 * sub-swishes (leaves passing one after another), each with its own timing, level and leaf size.
 * `back` is the plant swinging home on its own: fewer sub-swishes, sparser contacts, so it is softer
 * by nature, not only by gain. Output is peak-normalised to 0.9; runtime gain sets the level.
 */
export function renderFoliageEvent(family: FoliageFamily, phase: FoliagePhase, seed: number, sr: number): Float32Array {
  const spec = SPECS[family];
  const rand = mulberry32(seed * 2654435761 + (phase === 'push' ? 17 : 91));
  const back = phase === 'back';
  const subs = 1 + Math.floor(rand() * (back ? 2 : 3));
  const sub: Array<{ at: number; rise: number; fall: number; gain: number; band: number }> = [];
  let dur = 0;
  for (let k = 0; k < subs; k++) {
    const rise = spec.rise * (back ? 1.2 : 1) * (0.75 + 0.5 * rand());
    const fall = spec.fall * 1.2 * (back ? 0.85 : 1) * (0.75 + 0.5 * rand());
    const at = k === 0 ? 0 : sub[k - 1].at + 0.05 + 0.11 * rand();
    sub.push({ at, rise, fall, gain: k === 0 ? 1 : 0.5 + 0.35 * rand(), band: 0.88 + 0.24 * rand() });
    dur = Math.max(dur, at + rise + fall);
  }
  const out = new Float32Array(Math.ceil((dur + 0.06) * sr));
  // Overlapping sub-swishes share the contact budget, so a cluster is fuller, not denser.
  const density = (back ? 0.5 : 1) / Math.sqrt(subs);

  for (const sw of sub) {
    const swDur = sw.rise + sw.fall;
    for (const L of spec.layers) {
      const rate = L.rate * density;
      const flutterPh = rand() * Math.PI * 2;
      const flutterHz = L.flutterHz * (0.85 + 0.3 * rand());
      // Poisson process at the peak rate, thinned by the envelope (and the flutter comb).
      let t = -Math.log(1 - rand()) / rate;
      while (t < swDur) {
        const e = swingEnv(t, sw.rise, sw.fall);
        let accept = e;
        if (flutterHz > 0) {
          const c = 0.5 + 0.5 * Math.sin(2 * Math.PI * flutterHz * t + flutterPh);
          accept *= 0.35 + 0.65 * c * c;
        }
        if (rand() < accept) {
          // Brightest at the fastest point; the tail darkens as the plant settles.
          const settle = t > sw.rise ? 1 - 0.2 * ((t - sw.rise) / sw.fall) : 1;
          const f = (L.fLo + (L.fHi - L.fLo) * rand()) * sw.band * (0.78 + 0.4 * e) * settle;
          const ex = L.exLo + (L.exHi - L.exLo) * rand();
          // Louder contacts at the fastest point; even sizes keep it a slide, not a crackle.
          const amp = L.gain * sw.gain * Math.sqrt(e) * (0.5 + 0.5 * rand());
          addGrain(out, Math.floor((sw.at + t) * sr), sr, rand, f, L.q, ex, L.mode2, L.mode2Gain, amp);
        }
        t += -Math.log(1 - rand()) / rate;
      }
    }
  }

  filterInPlace(out, biquad('hp', spec.hp, 0.707, sr));
  filterInPlace(out, biquad('lp', spec.lp, 0.707, sr));
  filterInPlace(out, biquad('lp', spec.lp * 1.35, 0.6, sr));

  let peak = 1e-6;
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
  const k = 0.9 / peak;
  // 15 ms tail fade: the envelope is already at zero; this only cleans filter ring-out.
  const fade = Math.round(0.015 * sr);
  for (let i = 0; i < out.length; i++) {
    const tail = out.length - i;
    out[i] *= k * (tail < fade ? tail / fade : 1);
  }
  return out;
}

/** Variants baked per family and phase. */
export const FOLIAGE_VARIANTS = 10;
