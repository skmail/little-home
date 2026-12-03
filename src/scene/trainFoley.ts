/**
 * Cozy Storybook / Ghibli Steam Train Sound Engine.
 *
 * Designed for warm, soothing, non-fatiguing listening (ZERO harsh metallic ticking or screeching!):
 * - Chuffs: soft, pillowy raised-cosine steam breaths shaped from continuous silky pink noise
 *   through warm boiler & chimney air formants (~135-620 Hz, LP 1150 Hz).
 * - Rail joints: muffled low-frequency carriage weight swells ("ba-boom", 75-280 Hz, LP 520 Hz)
 *   carrying warm wooden-trestle & hollow iron-viaduct resonance.
 * - Whistle: nostalgic mellow 3-chime brass chord (warm A-major ~440-660 Hz) with gentle
 *   steam-pressure pitch scoop and silky decay across the valley.
 * - Rolling & steam beds: continuous velvety brown/pink rumble and soft boiler whisper (zero spiky grains).
 */

const TAU = Math.PI * 2;

/** Deterministic 32-bit PRNG so every variant is the same each session. */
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

/** Smooth continuous pink-ish noise (Paul Kellet 3-stage filter — silky, zero impulse spikes!). */
function makePinkNoise(n: number, rand: () => number): Float32Array {
  const out = new Float32Array(n);
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < n; i++) {
    const w = rand() * 2 - 1;
    b0 = 0.997 * b0 + w * 0.0299;
    b1 = 0.985 * b1 + w * 0.0325;
    b2 = 0.950 * b2 + w * 0.0482;
    out[i] = b0 + b1 + b2 + w * 0.04;
  }
  return out;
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
/**
 * One soft, pillowy Ghibli steam breath ("shhhh-whooof"): continuous silky pink noise shaped by
 * a plush raised-cosine breath envelope (45 ms swell-in, 180 ms warm exhale) through deep boiler
 * & chimney air formants. Zero impulse grains -> zero ticking or crackling! Output peaks at 0.9.
 */
export function renderChuff(seed: number, sr: number): Float32Array {
  const rand = mulberry32(seed * 2654435761 + 7);
  const dur = 0.44;
  const n = Math.ceil(dur * sr);
  const pink = makePinkNoise(n, rand);
  const bodySrc = new Float32Array(n);
  const airSrc = new Float32Array(n);

  const rise = 0.042 + 0.012 * rand();
  const fall = 0.105 + 0.025 * rand();
  const tail = 0.165 + 0.030 * rand();
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const e = t < rise
      ? Math.sin((t / rise) * Math.PI * 0.5) ** 2
      : 0.62 * Math.exp(-(t - rise) / fall) + 0.38 * Math.exp(-(t - rise) / tail);
    const airE = t < rise
      ? Math.sin((t / rise) * Math.PI * 0.5)
      : Math.exp(-(t - rise) / (fall * 0.85));
    bodySrc[i] = pink[i] * e;
    airSrc[i] = pink[i] * airE;
  }

  const out = new Float32Array(n);
  // Warm, plush boiler chest + hollow chimney breath + silky velvet steam cloud (zero high-freq hiss!)
  const f0 = 240 + 36 * rand();
  addMode(out, bodySrc, 125 + 18 * rand(), 1.2, 0.95, sr);
  addMode(out, bodySrc, f0, 1.7, 1.0, sr);
  addMode(out, airSrc, 560 + 95 * rand(), 0.9, 0.52, sr);
  addMode(out, airSrc, 920 + 130 * rand(), 1.0, 0.18, sr);

  filterInPlace(out, biquad('hp', 65, 0.707, sr));
  filterInPlace(out, biquad('lp', 1150, 0.707, sr));
  filterInPlace(out, biquad('lp', 1800, 0.6, sr));
  return finish(out, 0.9, sr);
}

/** Chuff variants baked. */
export const CHUFF_VARIANTS = 8;

/** What the rails stand on where the axle crosses the joint (the tunnel floor is ground). */
export type ClackDeck = 'ground' | 'timber' | 'iron';
export const CLACK_DECKS: readonly ClackDeck[] = ['ground', 'timber', 'iron'];

/**
 * One soft, muffled carriage sway over a rail joint ("ba-boom"): smooth low-frequency Gaussian
 * weight pulses (zero sharp clicks or high-Q metallic ringing!) resonating gently in ballast,
 * warm wooden trestle timbers, or deep hollow iron viaduct girders. Output peaks at 0.9.
 */
export function renderRailClack(seed: number, deck: ClackDeck, sr: number): Float32Array {
  const rand = mulberry32(seed * 2246822519 + (deck === 'ground' ? 3 : deck === 'timber' ? 5 : 11));
  const dur = deck === 'iron' ? 0.42 : 0.34;
  const n = Math.ceil(dur * sr);
  const pink = makePinkNoise(n, rand);
  const swell = new Float32Array(n);

  // Soft paired low-end bogie weight thump (14 ms smooth rounded pillows — ZERO sharp tick!)
  const gap = 0.055 + 0.018 * rand();
  const hits: Array<[number, number]> = [[0.016, 0.68 + 0.12 * rand()], [0.016 + gap, 1.0]];
  for (const [at, amp] of hits) {
    const half = Math.round((0.011 + 0.004 * rand()) * sr);
    const center = Math.floor(at * sr);
    for (let k = -half; k <= half; k++) {
      const idx = center + k;
      if (idx < 0 || idx >= n) continue;
      const w = 0.5 * (1 + Math.cos((Math.PI * k) / half));
      swell[idx] += amp * w * w * (0.65 + 0.35 * pink[idx]);
    }
  }

  const out = new Float32Array(n);
  if (deck === 'ground') {
    addMode(out, swell, 88 + 14 * rand(), 1.6, 1.2, sr);
    addMode(out, swell, 165 + 22 * rand(), 2.0, 0.75, sr);
  } else if (deck === 'timber') {
    // Cozy hollow wooden-bridge thump
    addMode(out, swell, 98 + 16 * rand(), 2.2, 1.25, sr);
    addMode(out, swell, 195 + 25 * rand(), 2.8, 0.85, sr);
    addMode(out, swell, 310 + 30 * rand(), 3.0, 0.32, sr);
  } else {
    // Warm, dreamy deep iron-viaduct hum
    addMode(out, swell, 108 + 14 * rand(), 4.5, 1.15, sr);
    addMode(out, swell, 192 + 20 * rand(), 5.5, 0.90, sr);
    addMode(out, swell, 295 + 25 * rand(), 6.0, 0.42, sr);
  }

  filterInPlace(out, biquad('hp', 48, 0.707, sr));
  filterInPlace(out, biquad('lp', deck === 'iron' ? 560 : 460, 0.707, sr));
  return finish(out, 0.9, sr);
}

/** Rail clack variants baked per deck. */
export const CLACK_VARIANTS = 8;

/**
 * Dreamy nostalgic Ghibli 3-chime brass steam whistle: warm A-major triad (~440, 554, 659 Hz)
 * blooming softly as the steam valve opens, floating with gentle vibrato and a silky breathy
 * release across the valley. Output peaks at 0.9.
 */
export function renderWhistle(seed: number, sr: number): Float32Array {
  const rand = mulberry32(seed * 3266489917 + 13);
  return blowWhistle(rand, 1.25 + 0.35 * rand(), 0.18, 0.52, sr);
}

/** Whistle variants baked. */
export const WHISTLE_VARIANTS = 3;

/**
 * One gentle short brass toot (warning to a walker on the line): warm and polite, never shrill.
 */
export function renderWhistlePeep(seed: number, sr: number): Float32Array {
  const rand = mulberry32(seed * 2246822519 + 29);
  return blowWhistle(rand, 0.16 + 0.05 * rand(), 0.08, 0.16, sr);
}

/** Peep variants baked. */
export const PEEP_VARIANTS = 3;

/** One warm nostalgic multi-chime brass whistle blow. */
function blowWhistle(rand: () => number, hold: number, open: number, close: number, sr: number): Float32Array {
  const dur = open + hold + close + 0.55;
  const n = Math.ceil(dur * sr);
  const out = new Float32Array(n);
  // Warm nostalgic heritage brass triad (A4 - C#5 - E5, ~440 / 554 / 659 Hz — rich & cozy!)
  const base = 440 * (0.98 + 0.04 * rand());
  const chimes = [1.0, 1.2599, 1.4983];
  const pink = makePinkNoise(n, rand);
  const jet = new Float32Array(n);
  const valve = (t: number) =>
    t < open
      ? Math.sin((t / open) * Math.PI * 0.5) ** 2
      : t < open + hold
        ? 1
        : t < open + hold + close
          ? Math.cos(((t - open - hold) / close) * Math.PI * 0.5) ** 2
          : 0;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const v = valve(t);
    jet[i] = pink[i] * v * (t < open ? 1.4 : 0.85);
  }
  for (let c = 0; c < chimes.length; c++) {
    const f0 = base * chimes[c] * (1 + 0.003 * (rand() - 0.5));
    const lvl = [1.0, 0.72, 0.58][c];
    const vibHz = 3.6 + 1.2 * rand();
    let ph = rand() * TAU;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const v = valve(t);
      if (v <= 0 && t > open) continue;
      // Loving steam-pressure pitch glide up on onset and soft sigh down on release
      const scoop = t < open + 0.05 ? -0.055 * (1 - t / (open + 0.05)) ** 2 : 0;
      const sag = t > open + hold ? -0.032 * Math.min(1, (t - open - hold) / close) : 0;
      const f = f0 * (1 + scoop + sag + 0.0022 * Math.sin(TAU * vibHz * t));
      ph += (TAU * f) / sr;
      const speak = Math.min(1, Math.max(0, (t - 0.04) / 0.09));
      const a = v * speak * lvl;
      // Warm flute-like brass chime (mostly pure fundamental + gentle 2nd harmonic warmth)
      out[i] += a * (Math.sin(ph) + 0.11 * Math.sin(2 * ph + 0.3) + 0.025 * Math.sin(3 * ph + 0.9));
    }
    addMode(out, jet, f0, 28, 0.22 * lvl, sr);
  }
  // Soft velvety steam breath cushion
  addMode(out, jet, 980, 1.1, 0.14, sr);
  filterInPlace(out, biquad('hp', 180, 0.707, sr));
  filterInPlace(out, biquad('lp', 1850, 0.707, sr));
  return finish(out, 0.9, sr);
}

/**
 * Soft velvety steam brake sigh (continuous pink noise shaped smoothly, zero harsh static).
 */
export function renderBrakeHiss(seed: number, sr: number): Float32Array {
  const rand = mulberry32(seed * 1597334677 + 41);
  const dur = 2.2;
  const n = Math.ceil(dur * sr);
  const pink = makePinkNoise(n, rand);
  const jet = new Float32Array(n);
  const fall = 0.55 + 0.12 * rand();
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const rise = Math.min(1, t / 0.18);
    const env = rise * rise * (3 - 2 * rise) * (0.35 + 0.65 * Math.exp(-t / 0.30)) * Math.exp(-Math.max(0, t - 0.30) / fall);
    jet[i] = pink[i] * env;
  }
  const out = new Float32Array(n);
  addMode(out, jet, 540 * (0.95 + 0.1 * rand()), 1.1, 1.0, sr);
  addMode(out, jet, 1020 * (0.95 + 0.1 * rand()), 1.3, 0.45, sr);
  filterInPlace(out, biquad('hp', 220, 0.707, sr));
  filterInPlace(out, biquad('lp', 1450, 0.707, sr));
  return finish(out, 0.9, sr);
}

/** Brake hiss variants baked. */
export const BRAKE_VARIANTS = 2;

/** Soft muffled mechanical coupling murmur (kept silent in Cozy Storybook mix via CLANK_GAIN = 0). */
export function renderRodClank(seed: number, sr: number): Float32Array {
  const rand = mulberry32(seed * 668265263 + 29);
  const n = Math.ceil(0.16 * sr);
  const out = makePinkNoise(n, rand);
  for (let i = 0; i < n; i++) {
    const t = i / n;
    out[i] *= Math.sin(t * Math.PI) ** 2;
  }
  filterInPlace(out, biquad('lp', 420, 0.707, sr));
  return finish(out, 0.5, sr);
}

/** Rod clank variants baked. */
export const CLANK_VARIANTS = 6;

/** Soft curve whisper (kept silent in Cozy Storybook mix via SQUEAK_GAIN = 0). */
export function renderSqueak(seed: number, sr: number): Float32Array {
  const rand = mulberry32(seed * 1597334677 + 31);
  const n = Math.ceil(0.45 * sr);
  const out = makePinkNoise(n, rand);
  for (let i = 0; i < n; i++) out[i] *= Math.sin((i / n) * Math.PI) ** 2;
  filterInPlace(out, biquad('bp', 780, 3.0, sr));
  return finish(out, 0.5, sr);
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
/**
 * Cozy warm storybook rolling bed: continuous silky pink/brown rumble with gentle carriage sway
 * (zero impulse grain buzz!). Deep ballad-like wooden trestle & hollow iron viaduct warmth.
 */
export function* rollLoopSteps(deck: ClackDeck, sr: number): Generator<void, Float32Array> {
  const rand = mulberry32(deck === 'ground' ? 101 : deck === 'timber' ? 103 : 107);
  const n = Math.round(BED_LOOP_SEC * sr);
  const src = makePinkNoise(n, rand);
  const ph = [rand() * TAU, rand() * TAU, rand() * TAU];
  for (let i = 0; i < n; i++) {
    const u = i / n;
    // Gentle sleepy carriage rocking sway (1, 2, 4 cycles per 6 s loop)
    const sway = 1 + 0.24 * Math.sin(TAU * u + ph[0]) + 0.14 * Math.sin(TAU * 2 * u + ph[1]) + 0.08 * Math.sin(TAU * 4 * u + ph[2]);
    src[i] *= sway;
  }
  yield;
  const out = new Float32Array(n);
  const modes: Array<[number, number, number]> = [
    [92 + 12 * rand(), 1.2, 1.0],
    [185 + 20 * rand(), 1.4, 0.72],
    [340 + 35 * rand(), 1.3, 0.28],
  ];
  if (deck === 'timber') modes.push([128, 2.6, 0.65], [225, 3.2, 0.35]);
  else if (deck === 'iron') modes.push([118, 5.5, 0.72], [215, 6.5, 0.50], [335, 6.0, 0.22]);
  for (const [f, q, g] of modes) {
    addModeLooped(out, src, f, q, g, sr);
    yield;
  }
  filterLooped(out, biquad('hp', 48, 0.707, sr));
  yield;
  filterLooped(out, biquad('lp', deck === 'iron' ? 760 : 580, 0.707, sr));
  yield;
  filterLooped(out, biquad('lp', 1100, 0.6, sr));
  return toRms(out, 0.25);
}

/**
 * Silky warm kettle/boiler steam whisper (continuous pink noise with slow cozy breathing, zero hiss harshness).
 */
export function* steamHissLoopSteps(sr: number): Generator<void, Float32Array> {
  const rand = mulberry32(211);
  const n = Math.round(BED_LOOP_SEC * sr);
  const src = makePinkNoise(n, rand);
  const ph = [rand() * TAU, rand() * TAU, rand() * TAU];
  for (let i = 0; i < n; i++) {
    const u = i / n;
    const breathe = 1 + 0.30 * Math.sin(TAU * 2 * u + ph[0]) + 0.18 * Math.sin(TAU * 3 * u + ph[1]) + 0.10 * Math.sin(TAU * 5 * u + ph[2]);
    src[i] *= breathe;
  }
  yield;
  const out = new Float32Array(n);
  for (const [f, q, g] of [[520, 1.0, 0.95], [920, 1.2, 0.45]] as const) {
    addModeLooped(out, src, f, q, g, sr);
    yield;
  }
  filterLooped(out, biquad('hp', 220, 0.707, sr));
  yield;
  filterLooped(out, biquad('lp', 1350, 0.707, sr));
  yield;
  filterLooped(out, biquad('lp', 1900, 0.6, sr));
  return toRms(out, 0.25);
}
