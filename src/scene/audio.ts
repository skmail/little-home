import * as THREE from 'three';
import { LAYOUT } from './layout';
import { WIND_UNIFORMS } from './wind';

/**
 * 100% Procedural 3D Spatialized Ambient Audio Engine (Web Audio API — zero external audio files!).
 *
 * Every sound source is positioned at its exact 3D landmark via HRTF PannerNodes AND paired with
 * a dynamic distance-driven air-absorption low-pass filter: zooming/dollying closer to any landmark
 * naturally raises both presence and high-frequency clarity (crisp droplets, wooden wheel creaks,
 * rustling pine needles, warm hearth crackles, hollow castle breeze, pastoral sheep & birdsong).
 */

export interface SpatialAudioSystem {
  /** Must be called from a user gesture (click / pointerdown / keydown) to unlock Web Audio. */
  start: () => Promise<void>;
  toggleMute: () => boolean;
  isMuted: () => boolean;
  isStarted: () => boolean;
  /** Syncs 3D AudioListener to camera + updates wind gusts, air-absorption clarity, and wildlife events. */
  update: (camera: THREE.Camera, time: number, dt: number) => void;
  dispose: () => void;
}

interface SpatialSource {
  panner: PannerNode;
  clarityLP: BiquadFilterNode;
  gain: GainNode;
  pos: THREE.Vector3;
  minCutoff: number;
  maxCutoff: number;
  nearDist: number;
  farDist: number;
}

function createNoiseBuffers(ctx: AudioContext) {
  const sr = ctx.sampleRate;
  const len = sr * 4; // 4-second seamless buffers

  // 1. Voss-McCartney Pink Noise (warm waterfall body, wind, foliage)
  const pink = ctx.createBuffer(1, len, sr);
  const pData = pink.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 2147483647) * 2 - 1;
  };
  for (let i = 0; i < len; i++) {
    const w = rand();
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.96900 * b2 + w * 0.1538520;
    b3 = 0.86650 * b3 + w * 0.3104856;
    b4 = 0.55000 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.0168980;
    pData[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
    b6 = w * 0.115926;
  }

  // 2. Smooth Brownian Noise (deep waterfall rumble, hearth glow, low wind)
  const brown = ctx.createBuffer(1, len, sr);
  const bData = brown.getChannelData(0);
  let last = 0;
  for (let i = 0; i < len; i++) {
    const w = rand();
    last = (last + 0.024 * w) / 1.024;
    bData[i] = last * 3.1;
  }

  // 3. Sparkling Water Droplet / Micro-Bubble Noise (crisp high-detail close-up spray!)
  const droplets = ctx.createBuffer(1, len, sr);
  const dData = droplets.getChannelData(0);
  let env = 0;
  for (let i = 0; i < len; i++) {
    if (Math.abs(rand()) > 0.992) env = 0.7 + Math.abs(rand()) * 0.5;
    env *= 0.988;
    dData[i] = rand() * (0.14 + env * 0.95);
  }

  // Crossfade last 2048 samples into start for 100% seamless click-free loops
  const xf = 2048;
  for (const buf of [pData, bData, dData]) {
    for (let i = 0; i < xf; i++) {
      const t = i / xf;
      buf[i] = buf[i] * t + buf[len - xf + i] * (1 - t);
    }
  }

  return { pink, brown, droplets };
}

/** Synthesizes a warm, natural 1.15 s outdoor valley reverb impulse response. */
function createValleyReverbIR(ctx: AudioContext): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * 1.15);
  const ir = ctx.createBuffer(2, len, sr);
  let seed = 918273;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 2147483647) * 2 - 1;
  };
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const decay = Math.pow(1 - t, 2.8) * (i < sr * 0.018 ? i / (sr * 0.018) : 1);
      // Warm air damping in tail
      const damp = 0.25 + 0.55 * (1 - t);
      lp = lp * (1 - damp) + rand() * damp;
      d[i] = lp * decay * 0.42;
    }
  }
  return ir;
}

export function createSpatialAudio(): SpatialAudioSystem {
  let ctx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let wetBus: GainNode | null = null;
  let started = false;
  let muted = false;
  let disposed = false;

  const sources: SpatialSource[] = [];
  const runningNodes: AudioScheduledSourceNode[] = [];

  // Live-modulated nodes
  let windTreeGain: GainNode | null = null;
  let windTreeFreq: BiquadFilterNode | null = null;
  let castleWindGain: GainNode | null = null;
  let castleWindFreq: BiquadFilterNode | null = null;
  let millSpatial: SpatialSource | null = null;
  let hearthSpatial: SpatialSource | null = null;
  let sheepRightSpatial: SpatialSource | null = null;
  let sheepUpperSpatial: SpatialSource | null = null;
  let birdSkySpatial: SpatialSource | null = null;
  let birdForestSpatial: SpatialSource | null = null;
  let birdCastleSpatial: SpatialSource | null = null;

  // Event timers (all scheduled natively in AudioContext time)
  let nextWheelSplash = 0;
  let wheelTickCount = 0;
  let nextHearthCrackle = 0;
  let nextSheepBleat = 3.2;
  let nextBirdChirp = 1.4;
  let eventSeed = 4242;
  const nextRand = () => {
    eventSeed = (eventSeed * 16807) % 2147483647;
    return eventSeed / 2147483647;
  };

  // Zero-alloc camera vectors for listener + distance clarity updates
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

    // Distance-driven air-absorption clarity filter: zooming in opens high frequencies smoothly!
    const clarityLP = audioCtx.createBiquadFilter();
    clarityLP.type = 'lowpass';
    clarityLP.frequency.value = opts.minCutoff;
    clarityLP.Q.value = 0.55;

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

  function startLFO(audioCtx: AudioContext, freq: number, depth: number, param: AudioParam) {
    const osc = audioCtx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const g = audioCtx.createGain();
    g.gain.value = depth;
    osc.connect(g);
    g.connect(param);
    osc.start();
    runningNodes.push(osc);
  }

  /** Synthesizes a localized waterwheel wooden paddle dip splash + subtle weathered oak axle creak. */
  function triggerWheelPulse(audioCtx: AudioContext, dest: AudioNode, noiseBuf: AudioBuffer, doCreak: boolean) {
    const now = audioCtx.currentTime;
    // 1. Wet wooden paddle splash-thump
    const nSrc = audioCtx.createBufferSource();
    nSrc.buffer = noiseBuf;
    const bp = audioCtx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(520 + nextRand() * 240, now);
    bp.frequency.exponentialRampToValueAtTime(240, now + 0.24);
    bp.Q.value = 1.4;
    const g = audioCtx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.26 + nextRand() * 0.08, now + 0.025);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.30);
    nSrc.connect(bp);
    bp.connect(g);
    g.connect(dest);
    nSrc.start(now, nextRand() * 3.0);
    nSrc.stop(now + 0.34);

    // 2. Subtle warm wooden timber axle creak every few paddles
    if (doCreak) {
      const osc = audioCtx.createOscillator();
      osc.type = 'sawtooth';
      const baseF = 118 + nextRand() * 34;
      osc.frequency.setValueAtTime(baseF, now);
      osc.frequency.exponentialRampToValueAtTime(baseF * 0.78, now + 0.28);

      const woodBody = audioCtx.createBiquadFilter();
      woodBody.type = 'bandpass';
      woodBody.frequency.value = 340 + nextRand() * 110;
      woodBody.Q.value = 4.2;

      const cg = audioCtx.createGain();
      cg.gain.setValueAtTime(0.0001, now);
      cg.gain.linearRampToValueAtTime(0.048, now + 0.06);
      cg.gain.exponentialRampToValueAtTime(0.0001, now + 0.32);

      osc.connect(woodBody);
      woodBody.connect(cg);
      cg.connect(dest);
      osc.start(now);
      osc.stop(now + 0.35);
    }
  }

  /** Synthesizes a tiny organic hearth wood-fire snap/crackle. */
  function triggerHearthCrackle(audioCtx: AudioContext, dest: AudioNode, noiseBuf: AudioBuffer) {
    const now = audioCtx.currentTime;
    const nSrc = audioCtx.createBufferSource();
    nSrc.buffer = noiseBuf;
    const hp = audioCtx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.value = 1900 + nextRand() * 3200;
    hp.Q.value = 2.5;
    const dur = 0.008 + nextRand() * 0.022;
    const g = audioCtx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.14 + nextRand() * 0.16, now + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    nSrc.connect(hp);
    hp.connect(g);
    g.connect(dest);
    nSrc.start(now, nextRand() * 3.5);
    nSrc.stop(now + dur + 0.01);
  }

  /** Synthesizes a realistic pastoral sheep bleat via dual vocal-tract formants + vibrato tremor! */
  function triggerSheepBleat(audioCtx: AudioContext, dest: AudioNode) {
    const now = audioCtx.currentTime;
    const dur = 0.48 + nextRand() * 0.34;
    const pitch = 158 + nextRand() * 58; // lamb slightly higher, ewe slightly warmer

    const osc = audioCtx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(pitch * 0.92, now);
    osc.frequency.linearRampToValueAtTime(pitch * 1.06, now + dur * 0.22);
    osc.frequency.exponentialRampToValueAtTime(pitch * 0.84, now + dur);

    // Classic woolly bleat vibrato (~15 Hz tremor)
    const vib = audioCtx.createOscillator();
    vib.type = 'sine';
    vib.frequency.value = 13.5 + nextRand() * 4.5;
    const vibG = audioCtx.createGain();
    vibG.gain.value = 11.0;
    vib.connect(vibG);
    vibG.connect(osc.frequency);

    // Two parallel sheep vocal-tract formants (F1 ~ 680 Hz, F2 ~ 1420 Hz)
    const f1 = audioCtx.createBiquadFilter();
    f1.type = 'bandpass';
    f1.frequency.setValueAtTime(640 + nextRand() * 120, now);
    f1.Q.value = 4.8;

    const f2 = audioCtx.createBiquadFilter();
    f2.type = 'bandpass';
    f2.frequency.setValueAtTime(1380 + nextRand() * 260, now);
    f2.Q.value = 6.0;

    const env = audioCtx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.18, now + 0.06);
    env.gain.setValueAtTime(0.15, now + dur * 0.65);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    osc.connect(f1);
    osc.connect(f2);
    f1.connect(env);
    f2.connect(env);
    env.connect(dest);

    osc.start(now);
    vib.start(now);
    osc.stop(now + dur + 0.04);
    vib.stop(now + dur + 0.04);

    // Occasional delicate pastoral brass sheep-bell chime
    if (nextRand() < 0.38) {
      const bell = audioCtx.createOscillator();
      bell.type = 'sine';
      bell.frequency.value = 1380 + nextRand() * 240;
      const bell2 = audioCtx.createOscillator();
      bell2.type = 'sine';
      bell2.frequency.value = bell.frequency.value * 2.12;
      const bg = audioCtx.createGain();
      const bStart = now + 0.15 + nextRand() * 0.4;
      bg.gain.setValueAtTime(0.0001, bStart);
      bg.gain.linearRampToValueAtTime(0.028, bStart + 0.01);
      bg.gain.exponentialRampToValueAtTime(0.0001, bStart + 0.42);
      bell.connect(bg);
      bell2.connect(bg);
      bg.connect(dest);
      bell.start(bStart);
      bell2.start(bStart);
      bell.stop(bStart + 0.45);
      bell2.stop(bStart + 0.45);
    }
  }

  /** Synthesizes melodic woodland songbird phrases & agile swallow chirps! */
  function triggerBirdSong(audioCtx: AudioContext, dest: AudioNode, isSwallow: boolean) {
    const now = audioCtx.currentTime;
    const notes = isSwallow ? (3 + Math.floor(nextRand() * 3)) : (2 + Math.floor(nextRand() * 3));
    let cursor = now;

    for (let n = 0; n < notes; n++) {
      const noteDur = isSwallow ? (0.055 + nextRand() * 0.045) : (0.095 + nextRand() * 0.085);
      const f0 = isSwallow ? (3200 + nextRand() * 1400) : (2300 + nextRand() * 1200);
      const f1 = f0 * (nextRand() > 0.45 ? (1.18 + nextRand() * 0.25) : (0.76 + nextRand() * 0.14));

      const osc = audioCtx.createOscillator();
      osc.type = isSwallow ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(f0, cursor);
      osc.frequency.exponentialRampToValueAtTime(f1, cursor + noteDur * 0.68);
      if (!isSwallow && nextRand() > 0.4) {
        osc.frequency.exponentialRampToValueAtTime(f0 * 1.08, cursor + noteDur);
      }

      const g = audioCtx.createGain();
      g.gain.setValueAtTime(0.0001, cursor);
      g.gain.linearRampToValueAtTime(isSwallow ? 0.075 : 0.095, cursor + noteDur * 0.22);
      g.gain.exponentialRampToValueAtTime(0.0001, cursor + noteDur);

      osc.connect(g);
      g.connect(dest);
      osc.start(cursor);
      osc.stop(cursor + noteDur + 0.02);

      cursor += noteDur + (isSwallow ? 0.035 : 0.065) + nextRand() * 0.055;
    }
  }

  let noiseBuffers: { pink: AudioBuffer; brown: AudioBuffer; droplets: AudioBuffer } | null = null;

  function buildGraph(audioCtx: AudioContext) {
    noiseBuffers = createNoiseBuffers(audioCtx);

    // Master chain: DynamicsCompressor + subtle outdoor valley Convolver reverb
    const comp = audioCtx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 18;
    comp.ratio.value = 3.2;
    comp.attack.value = 0.01;
    comp.release.value = 0.18;

    masterGain = audioCtx.createGain();
    masterGain.gain.setValueAtTime(0.0001, audioCtx.currentTime);
    masterGain.gain.linearRampToValueAtTime(0.76, audioCtx.currentTime + 0.9);

    wetBus = audioCtx.createGain();
    wetBus.gain.value = 0.22;
    const reverb = audioCtx.createConvolver();
    reverb.buffer = createValleyReverbIR(audioCtx);
    wetBus.connect(reverb);
    reverb.connect(masterGain);

    masterGain.connect(comp);
    comp.connect(audioCtx.destination);

    // --- 1. LOWER WATERFALL & PLUNGE POOL (0.45, 0.72, 4.70) ---
    const lowerFall = makeSpatialSource(audioCtx, 0.45, 0.72, 4.70, {
      refDistance: 3.4,
      rolloff: 1.32,
      baseGain: 0.42,
      minCutoff: 1450,
      maxCutoff: 11500,
      nearDist: 3.2,
      farDist: 28.0,
      reverbSend: 0.20,
    });
    const lfRumble = audioCtx.createBiquadFilter();
    lfRumble.type = 'lowpass';
    lfRumble.frequency.value = 250;
    lfRumble.connect(lowerFall.clarityLP);
    startLoop(audioCtx, noiseBuffers.brown, 0.2, lfRumble, 0.92);

    const lfBody = audioCtx.createBiquadFilter();
    lfBody.type = 'bandpass';
    lfBody.frequency.value = 720;
    lfBody.Q.value = 0.62;
    lfBody.connect(lowerFall.clarityLP);
    startLFO(audioCtx, 0.17, 130, lfBody.frequency);
    startLoop(audioCtx, noiseBuffers.pink, 1.1, lfBody, 1.0);

    const lfSpray = audioCtx.createBiquadFilter();
    lfSpray.type = 'highpass';
    lfSpray.frequency.value = 2100;
    const lfSprayG = audioCtx.createGain();
    lfSprayG.gain.value = 0.46;
    lfSpray.connect(lfSprayG);
    lfSprayG.connect(lowerFall.clarityLP);
    startLoop(audioCtx, noiseBuffers.droplets, 0.5, lfSpray, 1.05);

    // --- 2. UPPER WATERFALL & RAPIDS (2.95, 1.32, -4.45) ---
    const upperFall = makeSpatialSource(audioCtx, 2.95, 1.32, -4.45, {
      refDistance: 3.2,
      rolloff: 1.35,
      baseGain: 0.36,
      minCutoff: 1350,
      maxCutoff: 10800,
      nearDist: 3.5,
      farDist: 30.0,
      reverbSend: 0.24,
    });
    const ufBody = audioCtx.createBiquadFilter();
    ufBody.type = 'bandpass';
    ufBody.frequency.value = 840;
    ufBody.Q.value = 0.72;
    ufBody.connect(upperFall.clarityLP);
    startLFO(audioCtx, 0.23, 150, ufBody.frequency);
    startLoop(audioCtx, noiseBuffers.pink, 2.4, ufBody, 0.96);

    const ufSpray = audioCtx.createBiquadFilter();
    ufSpray.type = 'highpass';
    ufSpray.frequency.value = 2300;
    const ufSprayG = audioCtx.createGain();
    ufSprayG.gain.value = 0.42;
    ufSpray.connect(ufSprayG);
    ufSprayG.connect(upperFall.clarityLP);
    startLoop(audioCtx, noiseBuffers.droplets, 1.9, ufSpray, 0.98);

    // --- 3. BABBLING RIVER & STONE BRIDGE STREAM (0.95, 0.65, 2.25) ---
    const brook = makeSpatialSource(audioCtx, 0.95, 0.65, 2.25, {
      refDistance: 2.8,
      rolloff: 1.42,
      baseGain: 0.32,
      minCutoff: 1600,
      maxCutoff: 12000,
      nearDist: 2.8,
      farDist: 24.0,
      reverbSend: 0.16,
    });
    const bk1 = audioCtx.createBiquadFilter();
    bk1.type = 'bandpass';
    bk1.frequency.value = 590;
    bk1.Q.value = 2.6;
    bk1.connect(brook.clarityLP);
    startLFO(audioCtx, 0.72, 190, bk1.frequency);
    startLoop(audioCtx, noiseBuffers.pink, 0.7, bk1, 1.0);

    const bk2 = audioCtx.createBiquadFilter();
    bk2.type = 'bandpass';
    bk2.frequency.value = 1280;
    bk2.Q.value = 3.2;
    bk2.connect(brook.clarityLP);
    startLFO(audioCtx, 1.13, 340, bk2.frequency);
    startLoop(audioCtx, noiseBuffers.droplets, 2.8, bk2, 1.02);

    // --- 4. WOODEN WATERMILL WHEEL & MILLRACE (-1.02, 1.25, -0.58) ---
    millSpatial = makeSpatialSource(audioCtx, -1.02, 1.25, -0.58, {
      refDistance: 2.5,
      rolloff: 1.55,
      baseGain: 0.52,
      minCutoff: 1200,
      maxCutoff: 9500,
      nearDist: 2.4,
      farDist: 20.0,
      reverbSend: 0.18,
    });
    // Continuous gentle wooden chute pour under the wheel
    const flumeBP = audioCtx.createBiquadFilter();
    flumeBP.type = 'bandpass';
    flumeBP.frequency.value = 960;
    flumeBP.Q.value = 1.1;
    const flumeG = audioCtx.createGain();
    flumeG.gain.value = 0.22;
    flumeBP.connect(flumeG);
    flumeG.connect(millSpatial.clarityLP);
    startLoop(audioCtx, noiseBuffers.droplets, 0.3, flumeBP, 0.94);

    // --- 5. FOREST PINES, OAKS & WIND GUSTS (-4.2, 2.8, -3.4) ---
    const forestWind = makeSpatialSource(audioCtx, -4.2, 2.8, -3.4, {
      refDistance: 4.8,
      rolloff: 1.18,
      baseGain: 0.36,
      minCutoff: 1500,
      maxCutoff: 8800,
      nearDist: 4.0,
      farDist: 32.0,
      reverbSend: 0.26,
    });
    windTreeGain = audioCtx.createGain();
    windTreeGain.gain.value = 0.55;
    windTreeGain.connect(forestWind.clarityLP);

    windTreeFreq = audioCtx.createBiquadFilter();
    windTreeFreq.type = 'bandpass';
    windTreeFreq.frequency.value = 460;
    windTreeFreq.Q.value = 0.85;
    windTreeFreq.connect(windTreeGain);
    startLFO(audioCtx, 0.11, 115, windTreeFreq.frequency);
    startLoop(audioCtx, noiseBuffers.pink, 1.7, windTreeFreq, 0.85);

    const leafShimmer = audioCtx.createBiquadFilter();
    leafShimmer.type = 'bandpass';
    leafShimmer.frequency.value = 2650;
    leafShimmer.Q.value = 1.3;
    const leafG = audioCtx.createGain();
    leafG.gain.value = 0.24;
    leafShimmer.connect(leafG);
    leafG.connect(windTreeGain);
    startLFO(audioCtx, 0.29, 520, leafShimmer.frequency);
    startLoop(audioCtx, noiseBuffers.pink, 3.1, leafShimmer, 1.12);

    // --- 6. COTTAGE HEARTH & WARM CHIMNEY CRACKLE (-3.1, 1.5, 0.2) ---
    hearthSpatial = makeSpatialSource(audioCtx, -3.1, 1.5, 0.2, {
      refDistance: 2.2,
      rolloff: 1.65,
      baseGain: 0.44,
      minCutoff: 1100,
      maxCutoff: 10500,
      nearDist: 2.2,
      farDist: 18.0,
      reverbSend: 0.12,
    });
    const hearthLow = audioCtx.createBiquadFilter();
    hearthLow.type = 'lowpass';
    hearthLow.frequency.value = 145;
    const hearthLowG = audioCtx.createGain();
    hearthLowG.gain.value = 0.26;
    hearthLow.connect(hearthLowG);
    hearthLowG.connect(hearthSpatial.clarityLP);
    startLoop(audioCtx, noiseBuffers.brown, 2.2, hearthLow, 0.78);

    // --- 7. RUINED CASTLE ARCH BREEZE (6.3, 3.2, -1.0) ---
    const castleAir = makeSpatialSource(audioCtx, LAYOUT.castle.x, 3.2, LAYOUT.castle.z, {
      refDistance: 2.8,
      rolloff: 1.48,
      baseGain: 0.26,
      minCutoff: 1200,
      maxCutoff: 7600,
      nearDist: 2.8,
      farDist: 24.0,
      reverbSend: 0.36,
    });
    castleWindGain = audioCtx.createGain();
    castleWindGain.gain.value = 0.42;
    castleWindGain.connect(castleAir.clarityLP);

    castleWindFreq = audioCtx.createBiquadFilter();
    castleWindFreq.type = 'bandpass';
    castleWindFreq.frequency.value = 540;
    castleWindFreq.Q.value = 5.2;
    castleWindFreq.connect(castleWindGain);
    startLFO(audioCtx, 0.15, 75, castleWindFreq.frequency);
    startLoop(audioCtx, noiseBuffers.pink, 0.9, castleWindFreq, 0.90);

    // --- 8. SHEEP FLOCKS & SOARING BIRDS (event-driven spatial voices!) ---
    sheepRightSpatial = makeSpatialSource(audioCtx, 5.4, 1.3, 3.6, {
      refDistance: 3.4,
      rolloff: 1.40,
      baseGain: 0.56,
      minCutoff: 1600,
      maxCutoff: 9200,
      nearDist: 3.0,
      farDist: 26.0,
      reverbSend: 0.28,
    });
    sheepUpperSpatial = makeSpatialSource(audioCtx, 0.7, 1.2, -5.0, {
      refDistance: 3.4,
      rolloff: 1.40,
      baseGain: 0.50,
      minCutoff: 1500,
      maxCutoff: 9000,
      nearDist: 3.0,
      farDist: 28.0,
      reverbSend: 0.30,
    });

    birdSkySpatial = makeSpatialSource(audioCtx, 0.5, 5.2, -1.5, {
      refDistance: 4.5,
      rolloff: 1.15,
      baseGain: 0.52,
      minCutoff: 2800,
      maxCutoff: 13500,
      nearDist: 4.5,
      farDist: 34.0,
      reverbSend: 0.34,
    });
    birdForestSpatial = makeSpatialSource(audioCtx, -3.8, 3.3, -2.8, {
      refDistance: 3.8,
      rolloff: 1.28,
      baseGain: 0.50,
      minCutoff: 2400,
      maxCutoff: 13000,
      nearDist: 3.5,
      farDist: 30.0,
      reverbSend: 0.32,
    });
    birdCastleSpatial = makeSpatialSource(audioCtx, 5.6, 4.4, -0.8, {
      refDistance: 3.8,
      rolloff: 1.28,
      baseGain: 0.48,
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
      masterGain.gain.setTargetAtTime(0.76, now, 0.25);
    }
  }

  function toggleMute(): boolean {
    muted = !muted;
    if (ctx && masterGain) {
      const now = ctx.currentTime;
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setTargetAtTime(muted ? 0.0001 : 0.76, now, 0.14);
    }
    return muted;
  }

  function update(camera: THREE.Camera, time: number, _dt: number): void {
    if (!started || !ctx || ctx.state !== 'running' || muted) return;

    // 1. Sync 3D AudioListener pose to active Three.js camera (zero allocations!)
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

    // 2. Move soaring sky-bird audio source along the exact flock orbit!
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

    // 3. Dynamic distance-based air-absorption clarity: zooming in smoothly opens high frequencies!
    for (let i = 0; i < sources.length; i++) {
      const s = sources[i];
      const d = camPos.distanceTo(s.pos);
      const t = Math.max(0, Math.min(1, (d - s.nearDist) / Math.max(0.1, s.farDist - s.nearDist)));
      // Smooth exponential cutoff mapping: crisp & bright up close, warm & distant far away!
      const ratio = s.maxCutoff / s.minCutoff;
      const cutoff = s.maxCutoff / Math.pow(ratio, t * 0.92);
      s.clarityLP.frequency.setTargetAtTime(cutoff, now, 0.08);
    }

    // 4. Sync forest pine breeze & ruined castle whistle dynamically to live WIND_UNIFORMS!
    const wStr = WIND_UNIFORMS.uWindStrength.value; // 0.72..1.32
    if (windTreeGain && windTreeFreq) {
      windTreeGain.gain.setTargetAtTime(0.32 + wStr * 0.34, now, 0.15);
      windTreeFreq.frequency.setTargetAtTime(360 + wStr * 190, now, 0.18);
    }
    if (castleWindGain && castleWindFreq) {
      castleWindGain.gain.setTargetAtTime(0.22 + wStr * 0.26, now, 0.15);
      castleWindFreq.frequency.setTargetAtTime(470 + wStr * 110, now, 0.18);
    }

    // 5. Rhythmic waterwheel paddle dips & occasional timber creaks (~1.12 s cadence)
    if (millSpatial && noiseBuffers && time >= nextWheelSplash) {
      wheelTickCount++;
      triggerWheelPulse(ctx, millSpatial.clarityLP, noiseBuffers.pink, wheelTickCount % 3 === 0);
      nextWheelSplash = time + 0.92 + nextRand() * 0.22;
    }

    // 6. Cozy intermittent cottage hearth fire crackles
    if (hearthSpatial && noiseBuffers && time >= nextHearthCrackle) {
      triggerHearthCrackle(ctx, hearthSpatial.clarityLP, noiseBuffers.droplets);
      nextHearthCrackle = time + 0.18 + nextRand() * 0.65;
    }

    // 7. Pastoral grazing sheep bleats (alternating right & upper flocks)
    if (sheepRightSpatial && sheepUpperSpatial && time >= nextSheepBleat) {
      const targetSheep = nextRand() < 0.68 ? sheepRightSpatial : sheepUpperSpatial;
      triggerSheepBleat(ctx, targetSheep.clarityLP);
      nextSheepBleat = time + 6.5 + nextRand() * 8.5;
    }

    // 8. Living birdsong across sky flock, forest canopy & ruined castle!
    if (birdSkySpatial && birdForestSpatial && birdCastleSpatial && time >= nextBirdChirp) {
      const r = nextRand();
      if (r < 0.38) {
        triggerBirdSong(ctx, birdSkySpatial.clarityLP, true);
      } else if (r < 0.74) {
        triggerBirdSong(ctx, birdForestSpatial.clarityLP, false);
      } else {
        triggerBirdSong(ctx, birdCastleSpatial.clarityLP, true);
      }
      nextBirdChirp = time + 2.4 + nextRand() * 4.2;
    }
  }

  function dispose(): void {
    disposed = true;
    for (const node of runningNodes) {
      try {
        node.stop();
      } catch {
        // already stopped
      }
    }
    runningNodes.length = 0;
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
    update,
    dispose,
  };
}
