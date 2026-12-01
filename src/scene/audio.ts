import * as THREE from 'three';
import { LAYOUT } from './layout';
import { WIND_UNIFORMS } from './wind';

/**
 * 100% Procedural 3D Spatialized Physical-Acoustics Audio Engine (Web Audio API — zero external files!).
 *
 * Physical sound synthesis (zero harsh raw white-noise static!):
 *   - Waterfalls: 3-layer hydrodynamic model — deep pillowy basin swell + granular tumbling cascade
 *     bursts + soft aerated mist & physical Minnaert water bubbles (smooth silky roll-off above 5.2 kHz).
 *   - Babbling Brook: Dense physical Minnaert upward-chirping resonant water bubbles (f ~ 3.26 / r)
 *     layered over gentle stone-lip liquid gurgles.
 *   - Forest Wind & Trees: Calm-to-gust organic breathing breeze (multi-sine asymmetric gusts with
 *     quiet lulls) driving a warm low pine-bough sigh + granular micro-enveloped leaf rustles.
 *   - Watermill Wheel: Liquid paddle dips (bubble bursts + damped splash) & mellow oak axle creaks.
 *   - Birds, Sheep & Hearth: Melodic songbird/swallow/thrush phrases, formant sheep bleats, cozy fire.
 *
 * Every source uses HRTF 3D spatialization + distance-driven air-absorption clarity filtering:
 * zooming closer naturally reveals intimate high-frequency texture & clarity.
 */

export interface SpatialAudioSystem {
  start: () => Promise<void>;
  toggleMute: () => boolean;
  isMuted: () => boolean;
  isStarted: () => boolean;
  getContext: () => AudioContext | null;
  update: (camera: THREE.Camera, time: number, dt: number) => void;
  dispose: () => void;
}

interface SpatialSource {
  panner: PannerNode;
  clarityLP: BiquadFilterNode;
  gain: GainNode;
  baseGain: number;
  pos: THREE.Vector3;
  minCutoff: number;
  maxCutoff: number;
  nearDist: number;
  farDist: number;
}

interface AcousticBuffers {
  waterRumble: AudioBuffer;
  waterCascadeA: AudioBuffer;
  waterCascadeB: AudioBuffer;
  minnaertBubbles: AudioBuffer;
  leafRustle: AudioBuffer;
  pineWhisper: AudioBuffer;
  crackleNoise: AudioBuffer;
}

function makeRng(seedInit: number) {
  let s = seedInit | 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) | 0;
    return ((s >>> 0) / 4294967296);
  };
}

/** Applies a smooth equal-power cosine loop crossfade over the last `xfSamples` into the start. */
function makeSeamlessLoop(data: Float32Array, xfSamples: number): void {
  const len = data.length;
  for (let i = 0; i < xfSamples; i++) {
    const t = i / xfSamples;
    const wIn = Math.sin(t * Math.PI * 0.5);
    const wOut = Math.cos(t * Math.PI * 0.5);
    data[i] = data[i] * wIn + data[len - xfSamples + i] * wOut;
  }
}

/** One-pole low-pass + DC blocker pass in-place to guarantee warm, zero-click buffers. */
function filterBufferWarm(data: Float32Array, sr: number, lpHz: number, hpHz = 28): void {
  const lpAlpha = 1 - Math.exp((-2 * Math.PI * lpHz) / sr);
  const hpR = Math.exp((-2 * Math.PI * hpHz) / sr);
  let lp1 = 0;
  let lp2 = 0;
  let prevIn = 0;
  let prevHp = 0;
  for (let i = 0; i < data.length; i++) {
    const x = data[i];
    // 1st-order DC / sub-rumble blocker
    const hp = x - prevIn + hpR * prevHp;
    prevIn = x;
    prevHp = hp;
    // Smooth 2-pole (12 dB/oct) warm low-pass
    lp1 += (hp - lp1) * lpAlpha;
    lp2 += (lp1 - lp2) * lpAlpha;
    data[i] = lp2;
  }
}

/** Normalizes peak smoothly to target ceiling (prevents clipping & compressor pumping). */
function normalizeBuffer(data: Float32Array, targetPeak: number): void {
  let maxAbs = 1e-6;
  for (let i = 0; i < data.length; i++) {
    const a = Math.abs(data[i]);
    if (a > maxAbs) maxAbs = a;
  }
  const scale = targetPeak / maxAbs;
  for (let i = 0; i < data.length; i++) data[i] *= scale;
}

/**
 * Generates decorrelated, physically modeled 9-second acoustic buffers once on audio start (~35 ms):
 * - ZERO harsh flat white noise
 * - Granular tumbling water splashes + physical Minnaert chirping bubbles
 * - Granular rustling leaves + silky low-passed pine breeze
 */
function createAcousticBuffers(ctx: AudioContext): AcousticBuffers {
  const sr = ctx.sampleRate;
  const durSec = 6;
  const len = sr * durSec;
  const xf = Math.floor(sr * 0.5);

  // 1. Deep Pillowy Waterfall Basin Swell (rolling low-end hydrodynamic turbulence, 35–240 Hz)
  const waterRumble = ctx.createBuffer(1, len, sr);
  {
    const d = waterRumble.getChannelData(0);
    const rng = makeRng(10139);
    let b = 0;
    let eddy = 0;
    for (let i = 0; i < len; i++) {
      const w = rng() * 2 - 1;
      b = (b + 0.018 * w) / 1.018;
      // Slow irregular pressure eddy modulation (so the plunge pool gently churns & breathes!)
      eddy = eddy * 0.9997 + (rng() * 2 - 1) * 0.0008;
      const swell = 0.72 + 0.35 * Math.sin((i / sr) * 0.85 + eddy * 40.0) * 0.5 + eddy * 14.0;
      d[i] = b * Math.max(0.35, Math.min(1.35, swell));
    }
    filterBufferWarm(d, sr, 240, 38);
    makeSeamlessLoop(d, xf);
    normalizeBuffer(d, 0.78);
  }

  // 2 & 3. Granular Tumbling Waterfall Cascade Sheets (two independent decorrelated buffers!)
  // Built from ~2,600 overlapping Hanning-windowed filtered liquid splash bursts — sounds like
  // real churning, cascading water rather than continuous flat radio static!
  const buildGranularCascade = (seed: number, lpHz: number) => {
    const buf = ctx.createBuffer(1, len, sr);
    const d = buf.getChannelData(0);
    const rng = makeRng(seed);

    // Subtle warm pink underbed (very quiet, softly rolled off)
    let p0 = 0, p1 = 0, p2 = 0, p3 = 0;
    for (let i = 0; i < len; i++) {
      const w = rng() * 2 - 1;
      p0 = 0.997 * p0 + w * 0.05;
      p1 = 0.985 * p1 + w * 0.08;
      p2 = 0.940 * p2 + w * 0.14;
      p3 = 0.780 * p3 + w * 0.22;
      d[i] = (p0 + p1 + p2 + p3) * 0.14;
    }

    // Stamp 1,450 overlapping soft tumbling liquid splash grains (28–125 ms each)
    const numGrains = 1450;
    for (let g = 0; g < numGrains; g++) {
      const start = Math.floor(rng() * len);
      const gLen = Math.floor((0.028 + rng() * 0.11) * sr);
      const amp = 0.12 + rng() * 0.26;
      // Each grain has its own resonant liquid band (260 Hz – 2600 Hz)
      const fCut = 260 + Math.pow(rng(), 1.65) * 2400;
      const alpha = 1 - Math.exp((-2 * Math.PI * fCut) / sr);
      const hpR = Math.exp((-2 * Math.PI * (fCut * 0.42)) / sr);
      let lp = 0;
      let prevX = 0;
      let prevHp = 0;
      const invLen = 1 / gLen;
      for (let k = 0; k < gLen; k++) {
        const t = k * invLen;
        // Asymmetric liquid splash envelope (soft quick rise, natural rolling tail)
        const env = Math.sin(Math.pow(t, 0.72) * Math.PI);
        const w = rng() * 2 - 1;
        const hp = w - prevX + hpR * prevHp;
        prevX = w;
        prevHp = hp;
        lp += (hp - lp) * alpha;
        const idx = (start + k) % len;
        d[idx] += lp * env * amp;
      }
    }

    // Sprinkle 260 subtle submerged waterfall plunge bubbles right into the cascade body!
    for (let b = 0; b < 260; b++) {
      const start = Math.floor(rng() * len);
      const f0 = 320 + Math.pow(rng(), 1.8) * 1450;
      const bLen = Math.floor((0.016 + rng() * 0.036) * sr);
      const amp = 0.045 + rng() * 0.075;
      const tau = bLen * 0.32;
      let phase = 0;
      for (let k = 0; k < bLen; k++) {
        const env = (k < 48 ? k / 48 : 1) * Math.exp(-k / tau);
        const freq = f0 * (1 + 0.22 * (1 - Math.exp(-k / (tau * 0.9))));
        phase += (2 * Math.PI * freq) / sr;
        d[(start + k) % len] += Math.sin(phase) * env * amp;
      }
    }

    filterBufferWarm(d, sr, lpHz, 120);
    makeSeamlessLoop(d, xf);
    normalizeBuffer(d, 0.76);
    return buf;
  };

  const waterCascadeA = buildGranularCascade(21401, 3400);
  const waterCascadeB = buildGranularCascade(33911, 2950);

  // 4. Physical Minnaert Resonant Water Bubbles & Brook Sparkle (1,800 overlapping liquid droplets!)
  // This is the acoustic signature that makes a stream/waterfall unmistakably LIQUID & REFRESHING!
  const minnaertBubbles = ctx.createBuffer(1, len, sr);
  {
    const d = minnaertBubbles.getChannelData(0);
    const rng = makeRng(47809);
    const numBubbles = 1150;
    for (let b = 0; b < numBubbles; b++) {
      const start = Math.floor(rng() * len);
      // Natural log-distributed bubble sizes (larger warm gulps 420–950 Hz + delicate crisp droplets 1100–3400 Hz)
      const f0 = 420 * Math.pow(8.2, rng());
      const decaySec = Math.max(0.008, Math.min(0.052, 26 / f0)) * (0.75 + rng() * 0.65);
      const bLen = Math.floor(decaySec * 3.4 * sr);
      const amp = (0.08 + rng() * 0.22) * (f0 > 2200 ? 0.62 : 1.0);
      const chirpAmt = 0.16 + rng() * 0.24; // upward Minnaert pitch glide as bubble rises to surface!
      const tau = decaySec * sr;
      const att = Math.max(12, Math.floor(0.0014 * sr));
      let phase = 0;
      for (let k = 0; k < bLen; k++) {
        const env = (k < att ? k / att : 1) * Math.exp(-k / tau);
        const freq = f0 * (1 + chirpAmt * (1 - Math.exp(-k / (tau * 0.85))));
        phase += (2 * Math.PI * freq) / sr;
        d[(start + k) % len] += Math.sin(phase) * env * amp;
      }
    }
    filterBufferWarm(d, sr, 4600, 260);
    makeSeamlessLoop(d, xf);
    normalizeBuffer(d, 0.72);
  }

  // 5. Realistic Deciduous Oak Leaf-Flutter & Patter (organic 2.5–6.5 Hz leafy swish-patter waves, ZERO harsh static!)
  const leafRustle = ctx.createBuffer(1, len, sr);
  {
    const d = leafRustle.getChannelData(0);
    const rng = makeRng(58217);
    // Layer 220 overlapping organic leafy flutter waves (each wave = 0.25–0.75 s flutter-modulated soft brush)
    for (let wv = 0; wv < 220; wv++) {
      const start = Math.floor(rng() * len);
      const wLen = Math.floor((0.24 + rng() * 0.52) * sr);
      const flutterHz = 2.6 + rng() * 4.2; // natural leaf-on-leaf flutter cadence!
      const flutterPh = rng() * Math.PI * 2;
      const amp = 0.08 + rng() * 0.14;
      const lpHz = 1150 + rng() * 1450; // warm leafy mid-highs (500–2600 Hz), zero harsh hiss!
      const hpHz = 440 + rng() * 480;
      const lpA = 1 - Math.exp((-2 * Math.PI * lpHz) / sr);
      const hpR = Math.exp((-2 * Math.PI * hpHz) / sr);
      let lp = 0;
      let prevX = 0;
      let prevHp = 0;
      const invLen = 1 / wLen;
      for (let k = 0; k < wLen; k++) {
        const t = k * invLen;
        const env = Math.sin(t * Math.PI);
        // Flutter modulation gives unmistakable organic leafy shimmer instead of continuous static!
        const flutter = 0.42 + 0.58 * Math.pow(0.5 + 0.5 * Math.sin((k / sr) * flutterHz * Math.PI * 2 + flutterPh), 1.6);
        const w = rng() * 2 - 1;
        const hp = w - prevX + hpR * prevHp;
        prevX = w;
        prevHp = hp;
        lp += (hp - lp) * lpA;
        d[(start + k) % len] += lp * env * env * flutter * amp;
      }
    }
    filterBufferWarm(d, sr, 2650, 380);
    makeSeamlessLoop(d, xf);
    normalizeBuffer(d, 0.64);
  }

  // 6. Silky Whispering Pine-Needle Sigh ("Psithurism", 220–980 Hz warm airy breath through conifer needles)
  const pineWhisper = ctx.createBuffer(1, len, sr);
  {
    const d = pineWhisper.getChannelData(0);
    const rng = makeRng(69403);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < len; i++) {
      const w = rng() * 2 - 1;
      b0 = 0.994 * b0 + w * 0.045;
      b1 = 0.970 * b1 + w * 0.075;
      b2 = 0.905 * b2 + w * 0.115;
      // Gentle slow organic needle-comb undulation
      const comb = 0.65 + 0.35 * Math.sin((i / sr) * 1.45 + b0 * 6.0);
      d[i] = (b0 + b1 + b2) * comb;
    }
    filterBufferWarm(d, sr, 920, 180);
    makeSeamlessLoop(d, xf);
    normalizeBuffer(d, 0.66);
  }

  // 7. Short clean buffer for hearth wood crackles & wooden paddle accents
  const crackleNoise = ctx.createBuffer(1, sr * 3, sr);
  {
    const d = crackleNoise.getChannelData(0);
    const rng = makeRng(79109);
    let p = 0;
    for (let i = 0; i < d.length; i++) {
      p = 0.86 * p + (rng() * 2 - 1) * 0.25;
      d[i] = p;
    }
    filterBufferWarm(d, sr, 4400, 180);
    normalizeBuffer(d, 0.75);
  }

  return {
    waterRumble,
    waterCascadeA,
    waterCascadeB,
    minnaertBubbles,
    leafRustle,
    pineWhisper,
    crackleNoise,
  };
}

/** Synthesizes a warm, smooth 1.1 s outdoor valley acoustic impulse response (silky high-frequency air roll-off). */
function createValleyReverbIR(ctx: AudioContext): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * 1.1);
  const ir = ctx.createBuffer(2, len, sr);
  const rng = makeRng(918273);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    let lp1 = 0;
    let lp2 = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const decay = Math.pow(1 - t, 3.0) * (i < sr * 0.022 ? i / (sr * 0.022) : 1);
      const damp = 0.16 + 0.36 * (1 - t);
      lp1 = lp1 * (1 - damp) + (rng() * 2 - 1) * damp;
      lp2 = lp2 * (1 - damp) + lp1 * damp;
      d[i] = lp2 * decay * 0.38;
    }
  }
  return ir;
}

export function createSpatialAudio(): SpatialAudioSystem {
  const SFX_MASTER_MAX_GAIN = 0.576; // 0.72 * 0.80 (20% reduction across all non-music SFX)
  let ctx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let wetBus: GainNode | null = null;
  let started = false;
  let muted = false;
  let disposed = false;

  const sources: SpatialSource[] = [];
  const runningNodes: AudioScheduledSourceNode[] = [];

  // Live organically modulated nodes
  let lowerFallGain: GainNode | null = null;
  let upperFallGain: GainNode | null = null;
  interface TreeGroveVoice {
    spatial: SpatialSource;
    pineGain: GainNode;
    leafGain: GainNode;
    pineFilter: BiquadFilterNode;
    pineMix: number;
    leafMix: number;
    phaseOff: number;
  }
  const treeGroves: TreeGroveVoice[] = [];
  let castleWindGain: GainNode | null = null;
  let millSpatial: SpatialSource | null = null;
  let hearthSpatial: SpatialSource | null = null;
  const sheepPastures: SpatialSource[] = [];
  let birdSkySpatial: SpatialSource | null = null;
  let birdForestSpatial: SpatialSource | null = null;
  let birdCastleSpatial: SpatialSource | null = null;

  // Event timers (anchored cleanly to actual `time` on first active update frame!)
  let timersPrimed = false;
  let nextWheelSplash = 0;
  let wheelTickCount = 0;
  let nextHearthCrackle = 0;
  let nextTreeCreak = 2.6;
  let nextSheepBleat = 3.2;
  let nextSheepBell = 1.8;
  let wasNearSheep = false;
  let nextBirdChirp = 1.1;
  const nextRand = makeRng(4242);

  // Zero-alloc camera vectors
  const camPos = new THREE.Vector3();
  const camFwd = new THREE.Vector3();
  const camUp = new THREE.Vector3();

  function makeSpatialSource(
    audioCtx: AudioContext,
    x: number,
    y: number,
    z: number,
    opts: {
      refDistance: number;
      rolloff: number;
      baseGain: number;
      minCutoff: number;
      maxCutoff: number;
      nearDist: number;
      farDist: number;
      reverbSend?: number;
    }
  ): SpatialSource {
    const panner = audioCtx.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = opts.refDistance;
    panner.maxDistance = 65;
    panner.rolloffFactor = opts.rolloff;
    panner.coneInnerAngle = 360;
    panner.coneOuterAngle = 360;
    panner.positionX.value = x;
    panner.positionY.value = y;
    panner.positionZ.value = z;

    // Distance-driven air-absorption clarity filter: zooming closer smoothly opens high frequencies!
    const clarityLP = audioCtx.createBiquadFilter();
    clarityLP.type = 'lowpass';
    clarityLP.frequency.value = opts.minCutoff;
    clarityLP.Q.value = 0.50;

    const gain = audioCtx.createGain();
    gain.gain.value = opts.baseGain;

    clarityLP.connect(gain);
    gain.connect(panner);
    panner.connect(masterGain!);

    if (wetBus && (opts.reverbSend ?? 0) > 0) {
      const send = audioCtx.createGain();
      send.gain.value = opts.reverbSend!;
      panner.connect(send);
      send.connect(wetBus);
    }

    const src: SpatialSource = {
      panner,
      clarityLP,
      gain,
      baseGain: opts.baseGain,
      pos: new THREE.Vector3(x, y, z),
      minCutoff: opts.minCutoff,
      maxCutoff: opts.maxCutoff,
      nearDist: opts.nearDist,
      farDist: opts.farDist,
    };
    sources.push(src);
    return src;
  }

  function startLoop(audioCtx: AudioContext, buffer: AudioBuffer, offsetSec: number, dest: AudioNode, playbackRate = 1.0) {
    const src = audioCtx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.playbackRate.value = playbackRate;
    src.connect(dest);
    src.start(0, offsetSec % buffer.duration);
    runningNodes.push(src);
    return src;
  }

  /** Synthesizes a liquid wooden waterwheel paddle dip (Minnaert bubble burst + soft splash + mellow oak creak). */
  function triggerWheelPulse(audioCtx: AudioContext, dest: AudioNode, splashBuf: AudioBuffer, doCreak: boolean) {
    const now = audioCtx.currentTime;

    // 1. Soft hollow liquid paddle splash
    const nSrc = audioCtx.createBufferSource();
    nSrc.buffer = splashBuf;
    const bp = audioCtx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(440 + nextRand() * 180, now);
    bp.frequency.exponentialRampToValueAtTime(210, now + 0.24);
    bp.Q.value = 1.1;
    const g = audioCtx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.18 + nextRand() * 0.06, now + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.30);
    nSrc.connect(bp);
    bp.connect(g);
    g.connect(dest);
    nSrc.start(now, nextRand() * 2.2);
    nSrc.stop(now + 0.34);

    // 2. Cluster of 3 crisp Minnaert water droplets dripping off the lifting paddle!
    for (let d = 0; d < 3; d++) {
      const t0 = now + 0.03 + d * (0.045 + nextRand() * 0.04);
      const f0 = 620 + nextRand() * 1100;
      const osc = audioCtx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f0, t0);
      osc.frequency.exponentialRampToValueAtTime(f0 * 1.28, t0 + 0.038);
      const dg = audioCtx.createGain();
      dg.gain.setValueAtTime(0.0001, t0);
      dg.gain.linearRampToValueAtTime(0.045 + nextRand() * 0.025, t0 + 0.003);
      dg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.045);
      osc.connect(dg);
      dg.connect(dest);
      osc.start(t0);
      osc.stop(t0 + 0.055);
    }

    // 3. Mellow damped wooden timber axle creak every few paddles
    if (doCreak) {
      const osc = audioCtx.createOscillator();
      osc.type = 'triangle';
      const baseF = 112 + nextRand() * 28;
      osc.frequency.setValueAtTime(baseF, now);
      osc.frequency.exponentialRampToValueAtTime(baseF * 0.80, now + 0.28);

      const woodBody = audioCtx.createBiquadFilter();
      woodBody.type = 'bandpass';
      woodBody.frequency.value = 260 + nextRand() * 90;
      woodBody.Q.value = 3.2;

      const cg = audioCtx.createGain();
      cg.gain.setValueAtTime(0.0001, now);
      cg.gain.linearRampToValueAtTime(0.055, now + 0.07);
      cg.gain.exponentialRampToValueAtTime(0.0001, now + 0.32);

      osc.connect(woodBody);
      woodBody.connect(cg);
      cg.connect(dest);
      osc.start(now);
      osc.stop(now + 0.36);
    }
  }

  /** Synthesizes a subtle, warm wooden tree-bough sway creak + soft leafy rustle puff (audible up close in the trees!). */
  function triggerTreeBoughCreak(audioCtx: AudioContext, dest: AudioNode, leafBuf: AudioBuffer) {
    const now = audioCtx.currentTime;
    // 1. Mellow low timber flex groan (78–145 Hz damped wood body resonance)
    const dur = 0.42 + nextRand() * 0.36;
    const baseF = 82 + nextRand() * 58;
    const osc = audioCtx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(baseF, now);
    osc.frequency.exponentialRampToValueAtTime(baseF * (0.76 + nextRand() * 0.14), now + dur);

    // Subtle bark stick-slip micro-shudder
    const vib = audioCtx.createOscillator();
    vib.type = 'sine';
    vib.frequency.value = 18 + nextRand() * 14;
    const vibG = audioCtx.createGain();
    vibG.gain.value = 4.5;
    vib.connect(vibG);
    vibG.connect(osc.frequency);

    const woodRes = audioCtx.createBiquadFilter();
    woodRes.type = 'bandpass';
    woodRes.frequency.value = 195 + nextRand() * 110;
    woodRes.Q.value = 3.0;

    const cg = audioCtx.createGain();
    cg.gain.setValueAtTime(0.0001, now);
    cg.gain.linearRampToValueAtTime(0.075 + nextRand() * 0.035, now + dur * 0.28);
    cg.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    osc.connect(woodRes);
    woodRes.connect(cg);
    cg.connect(dest);
    osc.start(now);
    vib.start(now);
    osc.stop(now + dur + 0.04);
    vib.stop(now + dur + 0.04);

    // 2. Accompanied by a brief localized canopy leaf-flutter wave right overhead
    const lSrc = audioCtx.createBufferSource();
    lSrc.buffer = leafBuf;
    const lDur = 0.55 + nextRand() * 0.45;
    const lg = audioCtx.createGain();
    lg.gain.setValueAtTime(0.0001, now);
    lg.gain.linearRampToValueAtTime(0.18, now + lDur * 0.35);
    lg.gain.exponentialRampToValueAtTime(0.0001, now + lDur);
    lSrc.connect(lg);
    lg.connect(dest);
    lSrc.start(now, nextRand() * 4.5);
    lSrc.stop(now + lDur + 0.04);
  }

  /** Synthesizes a cozy, warm hearth wood-fire snap/crackle. */
  function triggerHearthCrackle(audioCtx: AudioContext, dest: AudioNode, noiseBuf: AudioBuffer) {
    const now = audioCtx.currentTime;
    const nSrc = audioCtx.createBufferSource();
    nSrc.buffer = noiseBuf;
    const bp = audioCtx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1500 + nextRand() * 2200;
    bp.Q.value = 2.0;
    const dur = 0.010 + nextRand() * 0.022;
    const g = audioCtx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.11 + nextRand() * 0.12, now + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    nSrc.connect(bp);
    bp.connect(g);
    g.connect(dest);
    nSrc.start(now, nextRand() * 2.5);
    nSrc.stop(now + dur + 0.01);
  }

  /**
   * Synthesizes an authentic hand-forged alpine bronze/iron sheep bell (Treichel):
   *   - Warm hollow bronze register (680–940 Hz — rich pastoral clang, NEVER a shrill phone ping!)
   *   - 8 physical modal sine partials including hollow shell hum (0.58x), forged oval-bell beating
   *     doublet (1.00x + 1.012x), soulful minor-third tierce (1.19x), fifth (1.56x), nominal (2.04x)
   *     & fast-decaying metallic strike partials (3.18x, 4.32x)
   *   - Crisp 8 ms iron clapper knock + natural grazing double-swing rhythm ("klong... klink")!
   */
  function triggerSheepBell(
    audioCtx: AudioContext,
    dest: AudioNode,
    clapperBuf: AudioBuffer | null,
    startDelay = 0,
    doubleSwing = true,
    pitchBias = 1.0
  ) {
    const t0 = audioCtx.currentTime + startDelay;
    const baseF = (700 + nextRand() * 220) * pitchBias;
    const strikes = doubleSwing && nextRand() < 0.72 ? 2 : 1;

    // Warm hollow bell-chamber filter removes any brittle digital edge while keeping crisp bronze ring
    const bellTone = audioCtx.createBiquadFilter();
    bellTone.type = 'lowpass';
    bellTone.frequency.value = 4400;
    bellTone.Q.value = 0.7;
    bellTone.connect(dest);

    for (let s = 0; s < strikes; s++) {
      const ts = t0 + (s === 0 ? 0 : 0.19 + nextRand() * 0.11);
      const gainScale = s === 0 ? 1.0 : (0.52 + nextRand() * 0.22);
      const decay = 0.58 + nextRand() * 0.24;

      // Physical forged bronze sheep-bell modal series: [freqRatio, relAmp, decayMul]
      const modes: Array<[number, number, number]> = [
        [0.58, 0.042, 1.15], // warm hollow shell hum
        [1.00, 0.088, 1.00], // prime mode A
        [1.012, 0.068, 0.96], // prime mode B (oval forged-bell natural acoustic shimmer beat!)
        [1.19, 0.048, 0.82], // pastoral minor-third tierce
        [1.56, 0.032, 0.64], // hollow fifth
        [2.04, 0.028, 0.48], // nominal ring
        [3.18, 0.016, 0.22], // metallic clapper ring transient
        [4.32, 0.010, 0.14], // bright bronze strike sparkle
      ];

      for (const [ratio, amp, dMul] of modes) {
        const osc = audioCtx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(baseF * ratio * (0.996 + nextRand() * 0.008), ts);
        const dur = decay * dMul;
        const g = audioCtx.createGain();
        g.gain.setValueAtTime(0.0001, ts);
        g.gain.linearRampToValueAtTime(amp * gainScale, ts + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0001, ts + dur);
        osc.connect(g);
        g.connect(bellTone);
        osc.start(ts);
        osc.stop(ts + dur + 0.03);
      }

      // Physical iron clapper knock against the inside of the bronze bell wall
      if (clapperBuf) {
        const tap = audioCtx.createBufferSource();
        tap.buffer = clapperBuf;
        const bp = audioCtx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = baseF * 2.55;
        bp.Q.value = 3.8;
        const tg = audioCtx.createGain();
        tg.gain.setValueAtTime(0.0001, ts);
        tg.gain.linearRampToValueAtTime(0.14 * gainScale, ts + 0.002);
        tg.gain.exponentialRampToValueAtTime(0.0001, ts + 0.022);
        tap.connect(bp);
        bp.connect(tg);
        tg.connect(bellTone);
        tap.start(ts, nextRand() * 1.5);
        tap.stop(ts + 0.03);
      }
    }
  }

  /**
   * Synthesizes TWO distinct physical sheep voices:
   *   - voice === 0 (Adult Ewe): Warm, deeper pastoral "Baaaa-aaah" (132–162 Hz), slow organic
   *     pitch+amplitude tremor (12 Hz), mouth-opening formant sweep + warm chest resonance.
   *   - voice === 1 (Young Sheep / Lamb): Brighter, nimble playful "Meeeh-eh!" (225–275 Hz),
   *     livelier bleat quiver (16.5 Hz) & higher nasal vocal formants.
   * Includes natural breath onset, synced AM/FM vocal-cord quiver & optional call-and-response!
   */
  function triggerSingleSheepVoice(
    audioCtx: AudioContext,
    dest: AudioNode,
    breathBuf: AudioBuffer | null,
    voice: 0 | 1,
    startDelay = 0
  ) {
    const t0 = audioCtx.currentTime + startDelay;
    const isYoung = voice === 1;
    const dur = isYoung ? (0.44 + nextRand() * 0.20) : (0.68 + nextRand() * 0.34);
    const pitch = isYoung ? (220 + nextRand() * 48) : (134 + nextRand() * 28);
    const tremHz = isYoung ? (15.0 + nextRand() * 2.8) : (11.8 + nextRand() * 2.2);

    // Glottal vocal-cord source (sawtooth + warm triangle body)
    const osc = audioCtx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(pitch * (isYoung ? 0.92 : 0.86), t0);
    osc.frequency.linearRampToValueAtTime(pitch * (isYoung ? 1.09 : 1.06), t0 + 0.08);
    osc.frequency.linearRampToValueAtTime(pitch * (isYoung ? 1.02 : 0.98), t0 + dur * 0.55);
    osc.frequency.exponentialRampToValueAtTime(pitch * (isYoung ? 0.86 : 0.78), t0 + dur);

    const sub = audioCtx.createOscillator();
    sub.type = 'triangle';
    sub.frequency.setValueAtTime(pitch * 0.88, t0);
    sub.frequency.linearRampToValueAtTime(pitch * 1.05, t0 + 0.08);
    sub.frequency.exponentialRampToValueAtTime(pitch * 0.80, t0 + dur);
    const subG = audioCtx.createGain();
    subG.gain.value = 0.38;

    // Synced vocal-cord FM pitch quiver + AM loudness bleat tremor (the real acoustic signature of a sheep!)
    const vib = audioCtx.createOscillator();
    vib.type = 'sine';
    vib.frequency.value = tremHz;
    const vibFreqG = audioCtx.createGain();
    vibFreqG.gain.value = isYoung ? 13.5 : 10.5;
    vib.connect(vibFreqG);
    vibFreqG.connect(osc.frequency);
    vibFreqG.connect(sub.frequency);

    // "B-" lip-opening plosive articulation filter (snaps open from 240 Hz -> 3400 Hz in 42 ms so it says "BAAA"!)
    const lipOpen = audioCtx.createBiquadFilter();
    lipOpen.type = 'lowpass';
    lipOpen.frequency.setValueAtTime(240, t0);
    lipOpen.frequency.exponentialRampToValueAtTime(isYoung ? 3600 : 3100, t0 + 0.045);
    lipOpen.frequency.setValueAtTime(isYoung ? 3400 : 2800, t0 + dur * 0.72);
    lipOpen.frequency.exponentialRampToValueAtTime(950, t0 + dur);
    lipOpen.Q.value = 0.85;

    // Dynamic mouth-opening vocal-tract formant filters ("b-AAAA-aaah" / "b-EEEH-eh")
    const fChest = audioCtx.createBiquadFilter();
    fChest.type = 'bandpass';
    fChest.frequency.setValueAtTime(isYoung ? 410 : 285, t0);
    fChest.Q.value = 2.5;

    const f1 = audioCtx.createBiquadFilter();
    f1.type = 'bandpass';
    const f1Start = isYoung ? 640 : 460;
    const f1Peak  = isYoung ? 880 : 710;
    f1.frequency.setValueAtTime(f1Start, t0);
    f1.frequency.linearRampToValueAtTime(f1Peak, t0 + 0.075);
    f1.frequency.linearRampToValueAtTime(f1Peak * 0.86, t0 + dur);
    f1.Q.value = isYoung ? 4.2 : 3.8;

    const f2 = audioCtx.createBiquadFilter();
    f2.type = 'bandpass';
    const f2Start = isYoung ? 1520 : 1140;
    const f2Peak  = isYoung ? 1880 : 1460;
    f2.frequency.setValueAtTime(f2Start, t0);
    f2.frequency.linearRampToValueAtTime(f2Peak, t0 + 0.085);
    f2.frequency.linearRampToValueAtTime(f2Peak * 0.88, t0 + dur);
    f2.Q.value = isYoung ? 5.0 : 4.6;

    const f3 = audioCtx.createBiquadFilter();
    f3.type = 'bandpass';
    f3.frequency.setValueAtTime(isYoung ? 2760 : 2320, t0);
    f3.Q.value = 5.2;
    const f3G = audioCtx.createGain();
    f3G.gain.value = isYoung ? 0.52 : 0.36;

    // Natural bleat loudness envelope with synced AM tremor modulation
    const amNode = audioCtx.createGain();
    amNode.gain.value = 0.82;
    const vibAmpG = audioCtx.createGain();
    vibAmpG.gain.value = 0.26;
    vib.connect(vibAmpG);
    vibAmpG.connect(amNode.gain);

    const env = audioCtx.createGain();
    const peak = isYoung ? 0.25 : 0.28;
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(peak, t0 + 0.042);
    env.gain.setValueAtTime(peak * 0.88, t0 + dur * 0.66);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    const sourceMix = audioCtx.createGain();
    sourceMix.gain.value = 1.0;
    osc.connect(sourceMix);
    sub.connect(subG); subG.connect(sourceMix);

    // Subtle soft lung breath puff at bleat onset (eliminates synthetic "oscillator click"!)
    if (breathBuf) {
      const bSrc = audioCtx.createBufferSource();
      bSrc.buffer = breathBuf;
      const bLp = audioCtx.createBiquadFilter();
      bLp.type = 'bandpass';
      bLp.frequency.value = isYoung ? 1600 : 1100;
      bLp.Q.value = 1.4;
      const bG = audioCtx.createGain();
      bG.gain.setValueAtTime(0.0001, t0);
      bG.gain.linearRampToValueAtTime(0.09, t0 + 0.04);
      bG.gain.exponentialRampToValueAtTime(0.0001, t0 + dur * 0.85);
      bSrc.connect(bLp);
      bLp.connect(bG);
      bG.connect(sourceMix);
      bSrc.start(t0, nextRand() * 1.8);
      bSrc.stop(t0 + dur + 0.02);
    }

    sourceMix.connect(lipOpen);
    lipOpen.connect(fChest);
    lipOpen.connect(f1);
    lipOpen.connect(f2);
    lipOpen.connect(f3);
    fChest.connect(amNode);
    f1.connect(amNode);
    f2.connect(amNode);
    f3.connect(f3G); f3G.connect(amNode);
    amNode.connect(env);
    env.connect(dest);

    osc.start(t0);
    sub.start(t0);
    vib.start(t0);
    osc.stop(t0 + dur + 0.05);
    sub.stop(t0 + dur + 0.05);
    vib.stop(t0 + dur + 0.05);
  }

  /** Plays one of the 2 distinct sheep voices, often with a charming answering reply + bronze bell clang! */
  function triggerSheepBleat(audioCtx: AudioContext, dest: AudioNode, clapperBuf: AudioBuffer | null) {
    const firstVoice: 0 | 1 = nextRand() < 0.56 ? 0 : 1;
    triggerSingleSheepVoice(audioCtx, dest, clapperBuf, firstVoice, 0);

    // Subtle bronze bell head-lift ring alongside the first sheep
    if (nextRand() < 0.82) {
      triggerSheepBell(audioCtx, dest, clapperBuf, 0.14 + nextRand() * 0.24, false, firstVoice === 1 ? 1.14 : 0.94);
    }

    // 48% of the time, the OTHER sheep answers back in a charming pastoral call-and-response duet!
    if (nextRand() < 0.48) {
      const replyVoice: 0 | 1 = firstVoice === 0 ? 1 : 0;
      const replyDelay = 0.72 + nextRand() * 0.55;
      triggerSingleSheepVoice(audioCtx, dest, clapperBuf, replyVoice, replyDelay);
      if (nextRand() < 0.65) {
        triggerSheepBell(audioCtx, dest, clapperBuf, replyDelay + 0.18, false, replyVoice === 1 ? 1.14 : 0.94);
      }
    }
  }

  /** Synthesizes melodic woodland songbird phrases, thrush trills & agile swallow chirps! */
  function triggerBirdSong(audioCtx: AudioContext, dest: AudioNode, isSwallow: boolean) {
    const now = audioCtx.currentTime;
    const notes = isSwallow ? (3 + Math.floor(nextRand() * 3)) : (2 + Math.floor(nextRand() * 3));
    let cursor = now;

    for (let n = 0; n < notes; n++) {
      const noteDur = isSwallow ? (0.055 + nextRand() * 0.045) : (0.095 + nextRand() * 0.085);
      const f0 = isSwallow ? (3100 + nextRand() * 1300) : (2250 + nextRand() * 1150);
      const f1 = f0 * (nextRand() > 0.45 ? (1.18 + nextRand() * 0.24) : (0.76 + nextRand() * 0.14));

      const osc = audioCtx.createOscillator();
      osc.type = isSwallow ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(f0, cursor);
      osc.frequency.exponentialRampToValueAtTime(f1, cursor + noteDur * 0.68);
      if (!isSwallow && nextRand() > 0.4) {
        osc.frequency.exponentialRampToValueAtTime(f0 * 1.08, cursor + noteDur);
      }

      const g = audioCtx.createGain();
      g.gain.setValueAtTime(0.0001, cursor);
      g.gain.linearRampToValueAtTime(isSwallow ? 0.085 : 0.105, cursor + noteDur * 0.22);
      g.gain.exponentialRampToValueAtTime(0.0001, cursor + noteDur);

      osc.connect(g);
      g.connect(dest);
      osc.start(cursor);
      osc.stop(cursor + noteDur + 0.02);

      cursor += noteDur + (isSwallow ? 0.035 : 0.065) + nextRand() * 0.055;
    }
  }

  let buffers: AcousticBuffers | null = null;

  function buildGraph(audioCtx: AudioContext) {
    buffers = createAcousticBuffers(audioCtx);

    // Master smooth air-taming shelf + clamped soft-knee limiter (keeps close-ups velvety & NEVER noisy!)
    const airTamer = audioCtx.createBiquadFilter();
    airTamer.type = 'highshelf';
    airTamer.frequency.value = 3200;
    airTamer.gain.value = -5.5;

    const limiter = audioCtx.createDynamicsCompressor();
    limiter.threshold.value = -12;
    limiter.knee.value = 14;
    limiter.ratio.value = 6.0;
    limiter.attack.value = 0.008;
    limiter.release.value = 0.18;

    masterGain = audioCtx.createGain();
    masterGain.gain.setValueAtTime(0.0001, audioCtx.currentTime);
    masterGain.gain.linearRampToValueAtTime(SFX_MASTER_MAX_GAIN, audioCtx.currentTime + 0.9);

    wetBus = audioCtx.createGain();
    wetBus.gain.value = 0.18;
    const reverb = audioCtx.createConvolver();
    reverb.buffer = createValleyReverbIR(audioCtx);
    wetBus.connect(reverb);
    reverb.connect(masterGain);

    masterGain.connect(airTamer);
    airTamer.connect(limiter);
    limiter.connect(audioCtx.destination);

    // --- 1. LOWER WATERFALL & PLUNGE POOL (0.45, 0.72, 4.70) ---
    // Clamped, soothing liquid cascade + Minnaert bubbles (smooth ceiling <= 3.4 kHz -> never noisy up close!)
    const lowerFall = makeSpatialSource(audioCtx, 0.45, 0.72, 4.70, {
      refDistance: 3.4,
      rolloff: 1.45,
      baseGain: 0.28,
      minCutoff: 820,
      maxCutoff: 3400,
      nearDist: 3.0,
      farDist: 26.0,
      reverbSend: 0.14,
    });
    lowerFallGain = audioCtx.createGain();
    lowerFallGain.gain.value = 1.0;
    lowerFallGain.connect(lowerFall.clarityLP);

    const lfRumbleG = audioCtx.createGain();
    lfRumbleG.gain.value = 0.48;
    lfRumbleG.connect(lowerFallGain);
    startLoop(audioCtx, buffers.waterRumble, 0.4, lfRumbleG, 0.94);

    const lfBodyG = audioCtx.createGain();
    lfBodyG.gain.value = 0.36;
    lfBodyG.connect(lowerFallGain);
    startLoop(audioCtx, buffers.waterCascadeA, 1.3, lfBodyG, 0.98);

    const lfBubbleG = audioCtx.createGain();
    lfBubbleG.gain.value = 0.42;
    lfBubbleG.connect(lowerFallGain);
    startLoop(audioCtx, buffers.minnaertBubbles, 0.8, lfBubbleG, 1.04);

    // --- 2. UPPER WATERFALL & RAPIDS (2.95, 1.32, -4.45) ---
    const upperFall = makeSpatialSource(audioCtx, 2.95, 1.32, -4.45, {
      refDistance: 3.2,
      rolloff: 1.48,
      baseGain: 0.24,
      minCutoff: 780,
      maxCutoff: 3200,
      nearDist: 3.2,
      farDist: 28.0,
      reverbSend: 0.16,
    });
    upperFallGain = audioCtx.createGain();
    upperFallGain.gain.value = 1.0;
    upperFallGain.connect(upperFall.clarityLP);

    const ufRumbleG = audioCtx.createGain();
    ufRumbleG.gain.value = 0.42;
    ufRumbleG.connect(upperFallGain);
    startLoop(audioCtx, buffers.waterRumble, 3.1, ufRumbleG, 1.06);

    const ufBodyG = audioCtx.createGain();
    ufBodyG.gain.value = 0.34;
    ufBodyG.connect(upperFallGain);
    startLoop(audioCtx, buffers.waterCascadeB, 2.2, ufBodyG, 1.02);

    const ufBubbleG = audioCtx.createGain();
    ufBubbleG.gain.value = 0.36;
    ufBubbleG.connect(upperFallGain);
    startLoop(audioCtx, buffers.minnaertBubbles, 3.8, ufBubbleG, 0.96);

    // --- 3. BABBLING RIVER & STONE BRIDGE STREAM (0.95, 0.65, 2.25) ---
    const brook = makeSpatialSource(audioCtx, 0.95, 0.65, 2.25, {
      refDistance: 3.0,
      rolloff: 1.48,
      baseGain: 0.30,
      minCutoff: 1050,
      maxCutoff: 4200,
      nearDist: 2.6,
      farDist: 22.0,
      reverbSend: 0.12,
    });
    const bkBubbleG = audioCtx.createGain();
    bkBubbleG.gain.value = 0.68;
    bkBubbleG.connect(brook.clarityLP);
    startLoop(audioCtx, buffers.minnaertBubbles, 1.9, bkBubbleG, 1.0);

    const bkFlowLP = audioCtx.createBiquadFilter();
    bkFlowLP.type = 'lowpass';
    bkFlowLP.frequency.value = 980;
    const bkFlowG = audioCtx.createGain();
    bkFlowG.gain.value = 0.20;
    bkFlowLP.connect(bkFlowG);
    bkFlowG.connect(brook.clarityLP);
    startLoop(audioCtx, buffers.waterCascadeB, 4.1, bkFlowLP, 1.08);

    // --- 4. WOODEN WATERMILL WHEEL & MILLPOND (-0.75, 1.15, -0.22) ---
    millSpatial = makeSpatialSource(audioCtx, -0.75, 1.15, -0.22, {
      refDistance: 2.6,
      rolloff: 1.55,
      baseGain: 0.42,
      minCutoff: 950,
      maxCutoff: 4600,
      nearDist: 2.2,
      farDist: 18.0,
      reverbSend: 0.14,
    });
    const flumeG = audioCtx.createGain();
    flumeG.gain.value = 0.22;
    flumeG.connect(millSpatial.clarityLP);
    startLoop(audioCtx, buffers.minnaertBubbles, 4.7, flumeG, 0.88);

    // --- 5. THREE POSITIONAL FOREST TREE GROVES (Pines Front-Left, Tall Pines Back-Left, Oaks Back-Center!) ---
    // Zooming into ANY grove brings out intimate pine-needle whispers, fluttering oak leaves & swaying wood creaks!
    const groveSpecs: Array<{ x: number; y: number; z: number; pineRate: number; leafRate: number; pineMix: number; leafMix: number; phase: number }> = [
      { x: -5.5, y: 2.4, z:  1.1, pineRate: 0.96, leafRate: 1.04, pineMix: 0.46, leafMix: 0.34, phase: 0.0 },  // Front-left pine grove
      { x: -4.4, y: 3.1, z: -3.8, pineRate: 0.88, leafRate: 0.94, pineMix: 0.50, leafMix: 0.38, phase: 1.85 }, // Tall back-left pine & oak ridge
      { x: -0.9, y: 2.8, z: -5.0, pineRate: 1.05, leafRate: 0.98, pineMix: 0.28, leafMix: 0.54, phase: 3.4 },  // Back-center oak canopy
    ];
    for (let g = 0; g < groveSpecs.length; g++) {
      const gs = groveSpecs[g];
      const sp = makeSpatialSource(audioCtx, gs.x, gs.y, gs.z, {
        refDistance: 2.9,
        rolloff: 1.55,
        baseGain: 0.34,
        minCutoff: 700,
        maxCutoff: 3000,
        nearDist: 2.2,
        farDist: 19.0,
        reverbSend: 0.20,
      });

      const pineFilter = audioCtx.createBiquadFilter();
      pineFilter.type = 'bandpass';
      pineFilter.frequency.value = 520;
      pineFilter.Q.value = 0.95;
      const pineGain = audioCtx.createGain();
      pineGain.gain.value = 0.06;
      pineFilter.connect(pineGain);
      pineGain.connect(sp.clarityLP);
      startLoop(audioCtx, buffers.pineWhisper, g * 1.9 + 0.3, pineFilter, gs.pineRate);

      const leafGain = audioCtx.createGain();
      leafGain.gain.value = 0.05;
      leafGain.connect(sp.clarityLP);
      startLoop(audioCtx, buffers.leafRustle, g * 2.1 + 0.7, leafGain, gs.leafRate);

      treeGroves.push({ spatial: sp, pineGain, leafGain, pineFilter, pineMix: gs.pineMix, leafMix: gs.leafMix, phaseOff: gs.phase });
    }

    // --- 6. COTTAGE HEARTH & WARM CHIMNEY CRACKLE (-3.1, 1.5, 0.2) ---
    hearthSpatial = makeSpatialSource(audioCtx, -3.1, 1.5, 0.2, {
      refDistance: 2.2,
      rolloff: 1.65,
      baseGain: 0.40,
      minCutoff: 950,
      maxCutoff: 7500,
      nearDist: 2.2,
      farDist: 18.0,
      reverbSend: 0.10,
    });
    const hearthLow = audioCtx.createBiquadFilter();
    hearthLow.type = 'lowpass';
    hearthLow.frequency.value = 130;
    const hearthLowG = audioCtx.createGain();
    hearthLowG.gain.value = 0.22;
    hearthLow.connect(hearthLowG);
    hearthLowG.connect(hearthSpatial.clarityLP);
    startLoop(audioCtx, buffers.waterRumble, 6.2, hearthLow, 0.72);

    // --- 7. RUINED CASTLE ARCH BREEZE (6.3, 3.2, -1.0) ---
    // Ultra-subtle hollow stone air draft that breathes gently only on gusts (never whines!)
    const castleAir = makeSpatialSource(audioCtx, LAYOUT.castle.x, 3.2, LAYOUT.castle.z, {
      refDistance: 2.6,
      rolloff: 1.55,
      baseGain: 0.14,
      minCutoff: 700,
      maxCutoff: 3400,
      nearDist: 2.6,
      farDist: 22.0,
      reverbSend: 0.32,
    });
    castleWindGain = audioCtx.createGain();
    castleWindGain.gain.value = 0.08;
    castleWindGain.connect(castleAir.clarityLP);

    const castleDraft = audioCtx.createBiquadFilter();
    castleDraft.type = 'bandpass';
    castleDraft.frequency.value = 340;
    castleDraft.Q.value = 1.8;
    castleDraft.connect(castleWindGain);
    startLoop(audioCtx, buffers.pineWhisper, 4.1, castleDraft, 0.85);

    // --- 8. ALL 3 SHEEP PASTURES (exact flock positions from life.ts!) & SOARING BIRDS ---
    const sheepLocations: Array<[number, number, number]> = [
      [6.25, 1.45, 2.40], // Castle sunlit pasture pair ([5.8, 2.55] & [6.7, 2.25])
      [3.70, 1.25, 5.30], // Front-right wildflower meadow sheep ([3.7, 5.3])
      [0.55, 1.25, -4.50], // Upper mill meadow pair ([0.65, -5.6] & [0.45, -3.4])
    ];
    for (const [sx, sy, sz] of sheepLocations) {
      sheepPastures.push(makeSpatialSource(audioCtx, sx, sy, sz, {
        refDistance: 3.6,
        rolloff: 1.32,
        baseGain: 0.50,
        minCutoff: 1450,
        maxCutoff: 7600,
        nearDist: 2.2,
        farDist: 24.0,
        reverbSend: 0.24,
      }));
    }

    birdSkySpatial = makeSpatialSource(audioCtx, 0.5, 5.2, -1.5, {
      refDistance: 4.6,
      rolloff: 1.15,
      baseGain: 0.56,
      minCutoff: 2800,
      maxCutoff: 13500,
      nearDist: 4.5,
      farDist: 34.0,
      reverbSend: 0.34,
    });
    birdForestSpatial = makeSpatialSource(audioCtx, -3.8, 3.3, -2.8, {
      refDistance: 3.8,
      rolloff: 1.28,
      baseGain: 0.54,
      minCutoff: 2400,
      maxCutoff: 13000,
      nearDist: 3.5,
      farDist: 30.0,
      reverbSend: 0.32,
    });
    birdCastleSpatial = makeSpatialSource(audioCtx, 5.6, 4.4, -0.8, {
      refDistance: 3.8,
      rolloff: 1.28,
      baseGain: 0.50,
      minCutoff: 2400,
      maxCutoff: 13000,
      nearDist: 3.5,
      farDist: 30.0,
      reverbSend: 0.34,
    });
  }

  async function start(): Promise<void> {
    if (disposed) return;
    if (!ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      ctx = new AudioCtx();
      buildGraph(ctx);
    }
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    started = true;
    if (!muted && masterGain) {
      const now = ctx.currentTime;
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setTargetAtTime(SFX_MASTER_MAX_GAIN, now, 0.25);
    }
  }

  function toggleMute(): boolean {
    muted = !muted;
    if (ctx && masterGain) {
      const now = ctx.currentTime;
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setTargetAtTime(muted ? 0.0001 : SFX_MASTER_MAX_GAIN, now, 0.14);
    }
    return muted;
  }

  function update(camera: THREE.Camera, time: number, _dt: number): void {
    if (!started || !ctx || ctx.state !== 'running' || muted) return;

    if (!timersPrimed) {
      timersPrimed = true;
      nextWheelSplash = time + 0.4;
      nextHearthCrackle = time + 0.3;
      nextTreeCreak = time + 2.2;
      nextSheepBell = time + 1.5;
      nextSheepBleat = time + 3.0;
      nextBirdChirp = time + 0.9;
    }

    // 1. Sync 3D AudioListener pose to active Three.js camera
    camera.getWorldPosition(camPos);
    camera.getWorldDirection(camFwd);
    camUp.set(0, 1, 0).applyQuaternion(camera.quaternion).normalize();

    const listener = ctx.listener;
    const now = ctx.currentTime;
    if (listener.positionX) {
      listener.positionX.setTargetAtTime(camPos.x, now, 0.02);
      listener.positionY.setTargetAtTime(camPos.y, now, 0.02);
      listener.positionZ.setTargetAtTime(camPos.z, now, 0.02);
      listener.forwardX.setTargetAtTime(camFwd.x, now, 0.02);
      listener.forwardY.setTargetAtTime(camFwd.y, now, 0.02);
      listener.forwardZ.setTargetAtTime(camFwd.z, now, 0.02);
      listener.upX.setTargetAtTime(camUp.x, now, 0.02);
      listener.upY.setTargetAtTime(camUp.y, now, 0.02);
      listener.upZ.setTargetAtTime(camUp.z, now, 0.02);
    } else {
      listener.setPosition(camPos.x, camPos.y, camPos.z);
      listener.setOrientation(camFwd.x, camFwd.y, camFwd.z, camUp.x, camUp.y, camUp.z);
    }

    // 2. Move soaring sky-bird audio source along the exact flock orbit
    if (birdSkySpatial) {
      const ang = time * 0.24 - 0.82;
      const bx = -0.2 + Math.cos(ang) * 5.6;
      const bz = -1.6 + Math.sin(ang) * 3.6;
      const by = 5.15 + Math.sin(ang * 2.0 + 0.5) * 0.52;
      birdSkySpatial.pos.set(bx, by, bz);
      birdSkySpatial.panner.positionX.setTargetAtTime(bx, now, 0.05);
      birdSkySpatial.panner.positionY.setTargetAtTime(by, now, 0.05);
      birdSkySpatial.panner.positionZ.setTargetAtTime(bz, now, 0.05);
    }

    // 3. Dynamic air-absorption clarity + extreme-close-up proximity comfort taming:
    //    Zooming very close smoothly ducks each source (counteracting Web Audio's steep inverse-distance jump)
    //    and adds a gentle global close-zoom cushion so macro inspection stays relaxing & ambient, never blaring!
    const camCenterDist = Math.hypot(camPos.x, camPos.y - 1.2, camPos.z);
    const zoomCushionT = Math.max(0, Math.min(1, (8.2 - camCenterDist) / 5.7));
    const zoomCushionSmooth = zoomCushionT * zoomCushionT * (3 - 2 * zoomCushionT);
    const zoomMasterTrim = 1.0 - zoomCushionSmooth * 0.24; // smooth 1.0 -> 0.76 (-2.4 dB) at extreme diorama macro zoom
    if (masterGain) {
      masterGain.gain.setTargetAtTime(SFX_MASTER_MAX_GAIN * zoomMasterTrim, now, 0.14);
    }

    for (let i = 0; i < sources.length; i++) {
      const s = sources[i];
      const d = camPos.distanceTo(s.pos);
      const t = Math.max(0, Math.min(1, (d - s.nearDist) / Math.max(0.1, s.farDist - s.nearDist)));
      const ratio = s.maxCutoff / s.minCutoff;
      // Softly warm extreme close-ups slightly so water/leaves/hearth stay velvety rather than sharp/hissy
      const extremeCloseT = Math.max(0, Math.min(1, (6.0 - d) / 4.8));
      const closeEase = extremeCloseT * extremeCloseT * (3 - 2 * extremeCloseT);
      const cutoff = (s.maxCutoff / Math.pow(ratio, t * 0.92)) * (1.0 - closeEase * 0.22);
      s.clarityLP.frequency.setTargetAtTime(Math.max(s.minCutoff, cutoff), now, 0.08);

      // Counteract Web Audio inverse-distance +16 dB surge at extreme zoom: smoothly taper down to 0.34x baseGain
      const proximityAtten = 1.0 - closeEase * 0.66;
      s.gain.gain.setTargetAtTime(s.baseGain * proximityAtten, now, 0.10);
    }

    // 4. Subtle natural hydrodynamic breathing on waterfalls (no cyclic loop sensation!)
    const surgeA = 0.90 + 0.10 * Math.sin(time * 0.43) * Math.cos(time * 0.27 + 0.8);
    const surgeB = 0.90 + 0.10 * Math.sin(time * 0.37 + 1.9) * Math.cos(time * 0.51);
    if (lowerFallGain) lowerFallGain.gain.setTargetAtTime(surgeA, now, 0.25);
    if (upperFallGain) upperFallGain.gain.setTargetAtTime(surgeB, now, 0.25);

    // 5. Rolling wave of organic wind gusts sweeping across the 3 positional tree groves!
    const wStr = WIND_UNIFORMS.uWindStrength.value; // 0.72..1.32
    let peakGust = 0;
    for (let g = 0; g < treeGroves.length; g++) {
      const tg = treeGroves[g];
      const gt = time + tg.phaseOff;
      const rawGust =
        0.44 +
        0.34 * Math.sin(gt * 0.23 + 0.5) +
        0.24 * Math.sin(gt * 0.41 + 1.9) +
        0.16 * Math.sin(gt * 0.67 + 3.4);
      const gustEnv = Math.pow(Math.max(0, Math.min(1, rawGust)), 1.9) * Math.max(0.55, wStr * 0.85);
      if (gustEnv > peakGust) peakGust = gustEnv;
      tg.pineGain.gain.setTargetAtTime((0.12 + gustEnv * 0.72) * tg.pineMix, now, 0.24);
      tg.leafGain.gain.setTargetAtTime((0.10 + gustEnv * 0.85) * tg.leafMix, now, 0.18);
      tg.pineFilter.frequency.setTargetAtTime(380 + gustEnv * 360, now, 0.26);
    }
    if (castleWindGain) {
      castleWindGain.gain.setTargetAtTime(0.02 + peakGust * 0.18, now, 0.30);
    }
    // Occasional subtle wooden tree-bough sway creak + canopy leaf flutter in the grove nearest the camera!
    if (treeGroves.length > 0 && buffers && time >= nextTreeCreak) {
      let nearest = treeGroves[0];
      let bestD = camPos.distanceTo(nearest.spatial.pos);
      for (let g = 1; g < treeGroves.length; g++) {
        const d = camPos.distanceTo(treeGroves[g].spatial.pos);
        if (d < bestD) { bestD = d; nearest = treeGroves[g]; }
      }
      if (bestD < 14.0) {
        triggerTreeBoughCreak(ctx, nearest.spatial.clarityLP, buffers.leafRustle);
      }
      nextTreeCreak = time + 2.4 + nextRand() * 3.8;
    }

    // 6. Rhythmic waterwheel liquid paddle dips & occasional mellow oak creaks
    if (millSpatial && buffers && time >= nextWheelSplash) {
      wheelTickCount++;
      triggerWheelPulse(ctx, millSpatial.clarityLP, buffers.crackleNoise, wheelTickCount % 3 === 0);
      nextWheelSplash = time + 0.94 + nextRand() * 0.20;
    }

    // 7. Cozy intermittent cottage hearth fire crackles
    if (hearthSpatial && buffers && time >= nextHearthCrackle) {
      triggerHearthCrackle(ctx, hearthSpatial.clarityLP, buffers.crackleNoise);
      nextHearthCrackle = time + 0.22 + nextRand() * 0.68;
    }

    // 8. Proximity-responsive grazing sheep "Baaa" duets & continuous gentle bronze sheep bells!
    if (sheepPastures.length > 0) {
      let nearestSheep = sheepPastures[0];
      let bestSheepD = camPos.distanceTo(nearestSheep.pos);
      for (let i = 1; i < sheepPastures.length; i++) {
        const d = camPos.distanceTo(sheepPastures[i].pos);
        if (d < bestSheepD) { bestSheepD = d; nearestSheep = sheepPastures[i]; }
      }
      const nearSheep = bestSheepD < 10.5;
      // Moving close to ANY sheep wakes up a gentle grazing bronze bell & "Baaa" within ~0.35–1.1 s!
      if (nearSheep && !wasNearSheep) {
        nextSheepBell = Math.min(nextSheepBell, time + 0.35);
        nextSheepBleat = Math.min(nextSheepBleat, time + 1.15);
      }
      wasNearSheep = nearSheep;

      // Relaxed, organic grazing bronze bell cadence while near a sheep pasture (ambient & pleasant, never spammy!)
      if (time >= nextSheepBell) {
        const target = nearSheep ? nearestSheep : sheepPastures[Math.floor(nextRand() * sheepPastures.length)];
        const bellVoiceBias = nextRand() < 0.55 ? 0.92 : 1.12;
        triggerSheepBell(ctx, target.clarityLP, buffers ? buffers.crackleNoise : null, 0, true, bellVoiceBias);
        nextSheepBell = nearSheep
          ? (time + 2.4 + nextRand() * 2.2)
          : (time + 5.8 + nextRand() * 4.5);
      }

      // Expressive 2-voice sheep "Baaa!" calls & call-and-response duets
      if (time >= nextSheepBleat) {
        const target = nearSheep ? nearestSheep : sheepPastures[Math.floor(nextRand() * sheepPastures.length)];
        triggerSheepBleat(ctx, target.clarityLP, buffers ? buffers.crackleNoise : null);
        nextSheepBleat = nearSheep
          ? (time + 6.5 + nextRand() * 5.0)
          : (time + 11.0 + nextRand() * 7.5);
      }
    }

    // 9. Living birdsong across sky flock, forest canopy & ruined castle
    if (birdSkySpatial && birdForestSpatial && birdCastleSpatial && time >= nextBirdChirp) {
      const r = nextRand();
      if (r < 0.38) {
        triggerBirdSong(ctx, birdSkySpatial.clarityLP, true);
      } else if (r < 0.74) {
        triggerBirdSong(ctx, birdForestSpatial.clarityLP, false);
      } else {
        triggerBirdSong(ctx, birdCastleSpatial.clarityLP, false);
      }
      nextBirdChirp = time + 1.5 + nextRand() * 3.1;
    }
  }

  function dispose(): void {
    disposed = true;
    for (const n of runningNodes) {
      try { n.stop(); } catch { /* already stopped */ }
    }
    runningNodes.length = 0;
    sources.length = 0;
    treeGroves.length = 0;
    sheepPastures.length = 0;
    if (ctx) {
      void ctx.close();
      ctx = null;
    }
  }

  return {
    start,
    toggleMute,
    isMuted: () => muted,
    isStarted: () => started,
    getContext: () => ctx,
    update,
    dispose,
  };
}
