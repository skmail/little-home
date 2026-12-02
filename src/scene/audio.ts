import * as THREE from 'three';
import { LAYOUT } from './layout';
import type { ControlMode, SceneVariant } from './params';
import { WIND_UNIFORMS } from './wind';
import type { FoliageBrushContact } from '../firstPerson';
import {
  float32ToMonoAudioBuffer,
  float32ToStereoAudioBuffer,
  getPrebakedAudioAsync,
} from './audioPrebake';
import { createAudioContext, fadeParam } from './audioContext';
import type { PrebakedAudioRaw } from './audioSynth';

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
  /** Pre-creates the suspended AudioContext + HRTF graph during loading so first user click has 0 ms stall! */
  prepare: () => Promise<void>;
  start: () => Promise<void>;
  toggleMute: () => boolean;
  isMuted: () => boolean;
  isStarted: () => boolean;
  getContext: () => AudioContext | null;
  /** `nightBlend` is the scene's 0 (day) .. 1 (night) blend, so audio follows the visual transition. */
  update: (camera: THREE.Camera, time: number, dt: number, nightBlend: number) => void;
  /** First-person walker foliage push-through foley (per botanical type: grass, fern, flower, reed, bush, pine). */
  updateFoliageBrush: (contact: FoliageBrushContact, time: number, dt: number) => void;
  dispose: () => void;
}

interface SpatialSource {
  panner: PannerNode;
  clarityLP: BiquadFilterNode;
  gain: GainNode;
  baseGain: number;
  /** Level multiplier at full night (1 = unchanged, 0 = silent at night). */
  nightGain: number;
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

function hydrateAcousticBuffers(ctx: AudioContext, raw: PrebakedAudioRaw): AcousticBuffers {
  const sr = raw.sampleRate;
  return {
    waterRumble: float32ToMonoAudioBuffer(ctx, raw.waterRumble, sr),
    waterCascadeA: float32ToMonoAudioBuffer(ctx, raw.waterCascadeA, sr),
    waterCascadeB: float32ToMonoAudioBuffer(ctx, raw.waterCascadeB, sr),
    minnaertBubbles: float32ToMonoAudioBuffer(ctx, raw.minnaertBubbles, sr),
    leafRustle: float32ToMonoAudioBuffer(ctx, raw.leafRustle, sr),
    pineWhisper: float32ToMonoAudioBuffer(ctx, raw.pineWhisper, sr),
    crackleNoise: float32ToMonoAudioBuffer(ctx, raw.crackleNoise, sr),
  };
}

export function createSpatialAudio(
  variant: SceneVariant = 'classic',
  controlMode: ControlMode = 'orbit'
): SpatialAudioSystem {
  const isModern = variant === 'modern';
  // The distances below were tuned for an orbit camera 3-40 units out. A walker stands inside
  // the scene (1 unit is about 3 m), so on foot a source reaches full level at about 1 unit,
  // not at 2-5, and the sheep wake at 10 m, not from across the plate.
  const isWalker = controlMode === 'first';
  const REF_DISTANCE_SCALE = isWalker ? 0.3 : 1;
  const SHEEP_NEAR_DIST = isWalker ? 3.5 : 10.5;
  // Calm-diorama mix (measured with scratch/audio_mix_probe.mjs): effects sit under the music.
  const SFX_MASTER_MAX_GAIN = 0.45;
  // Beds swell in first on the first touch; events are held back until the swell is under way.
  const START_SWELL_SEC = 2.5;
  const MUTE_OUT_SEC = 0.3;
  const MUTE_IN_SEC = 0.6;
  // Far views wash into the valley reverb, close views turn dry and detailed. Power-balanced,
  // normalised so the mid view (wet fraction 0.3) matches the original dry/wet balance.
  const WET_BUS_GAIN = 0.18;
  const WET_FRACTION_NEAR = 0.22;
  const WET_FRACTION_FAR = 0.45;
  const WET_FRACTION_REF = 0.3;
  let ctx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let fadeGain: GainNode | null = null;
  let dryBus: GainNode | null = null;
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

  // First-person per-type botanical brush foley voices (only constructed when isWalker)
  interface FoliageVoice {
    gain: GainNode;
    filter: BiquadFilterNode;
    baseFreq: number;
    maxGain: number;
  }
  let foliageBus: GainNode | null = null;
  let foliageVoices: {
    grass: FoliageVoice;
    fern: FoliageVoice;
    flower: FoliageVoice;
    reed: FoliageVoice;
    bush: FoliageVoice;
    pine: FoliageVoice;
    pineBody: FoliageVoice;
  } | null = null;
  let brushStridePhase = 0;
  let nextBushTwig = 0;
  let nextFernWhip = 0;
  let nextReedClack = 0;
  let nextPineFlex = 0;
  let nextFlowerTick = 0;
  let panSideToggle = 1;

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
      nightGain?: number;
    }
  ): SpatialSource {
    const panner = audioCtx.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = opts.refDistance * REF_DISTANCE_SCALE;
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
    panner.connect(dryBus!);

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
      nightGain: opts.nightGain ?? 1,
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
  let graphBuilt = false;
  let startPromise: Promise<void> | null = null;

  function buildGraph(audioCtx: AudioContext, raw: PrebakedAudioRaw) {
    buffers = hydrateAcousticBuffers(audioCtx, raw);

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

    // masterGain: mix level x zoom trim (written every frame). fadeGain: start swell and mute only,
    // so the per-frame trim never overwrites a fade in flight. Silent until start().
    masterGain = audioCtx.createGain();
    masterGain.gain.value = SFX_MASTER_MAX_GAIN;
    fadeGain = audioCtx.createGain();
    fadeGain.gain.value = 0;

    dryBus = audioCtx.createGain();
    dryBus.connect(masterGain);
    wetBus = audioCtx.createGain();
    wetBus.gain.value = WET_BUS_GAIN;
    const reverb = audioCtx.createConvolver();
    reverb.buffer = float32ToStereoAudioBuffer(audioCtx, raw.valleyReverbL, raw.valleyReverbR, raw.sampleRate);
    wetBus.connect(reverb);
    reverb.connect(masterGain);

    masterGain.connect(fadeGain);
    fadeGain.connect(airTamer);
    airTamer.connect(limiter);
    limiter.connect(audioCtx.destination);

    // --- 1. LOWER WATERFALL & PLUNGE POOL (0.45, 0.72, 4.70) ---
    // Clamped, soothing liquid cascade + Minnaert bubbles (smooth ceiling <= 3.4 kHz -> never noisy up close!)
    const lowerFall = makeSpatialSource(audioCtx, 0.45, 0.72, 4.70, {
      refDistance: 3.4,
      rolloff: 1.45,
      baseGain: 0.16, // -5 dB: loudest bed close up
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
      baseGain: 0.17, // -3 dB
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
      baseGain: 0.17, // -5 dB: bright bubbles tire the ear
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
      baseGain: 0.33, // -2 dB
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
        nightGain: 0.8, // stiller night air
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
      baseGain: 0.32, // -2 dB by day
      minCutoff: 950,
      maxCutoff: 7500,
      nearDist: 2.2,
      farDist: 18.0,
      reverbSend: 0.10,
      nightGain: 1.4, // +3 dB: the fire carries the night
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
    // The modern scene grazes the right-hand pair lower down, at [4.55, 4.15] & [6.65, 3.85].
    // A walker stands beside the animals, so on foot the source sits on that pair; the orbit
    // mix keeps the position it was measured at.
    const rightPasture: [number, number, number] = isModern && isWalker ? [5.60, 1.45, 4.00] : [6.25, 1.45, 2.40];
    const sheepLocations: Array<[number, number, number]> = [
      rightPasture, // Castle sunlit pasture pair ([5.8, 2.55] & [6.7, 2.25])
      [3.70, 1.25, 5.30], // Front-right wildflower meadow sheep ([3.7, 5.3])
      [0.55, 1.25, -4.50], // Upper mill meadow pair ([0.65, -5.6] & [0.45, -3.4])
    ];
    for (const [sx, sy, sz] of sheepLocations) {
      sheepPastures.push(makeSpatialSource(audioCtx, sx, sy, sz, {
        refDistance: 3.6,
        rolloff: 1.32,
        baseGain: 0.35, // -3 dB: bleats and bells stood out
        minCutoff: 1450,
        maxCutoff: 7600,
        nearDist: 2.2,
        farDist: 24.0,
        reverbSend: 0.24,
        nightGain: 0.7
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
      nightGain: 0, // roosting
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
      nightGain: 0, // roosting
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
      nightGain: 0, // roosting
    });

    // --- 9. FIRST-PERSON PER-TYPE VEGETATION BRUSH FOLEY (6 distinct botanical voices!) ---
    if (isWalker && dryBus && wetBus) {
      foliageBus = audioCtx.createGain();
      foliageBus.gain.value = 1.0;
      const folDry = audioCtx.createGain();
      folDry.gain.value = 0.92;
      const folWet = audioCtx.createGain();
      folWet.gain.value = 0.14;
      foliageBus.connect(folDry);
      folDry.connect(dryBus);
      foliageBus.connect(folWet);
      folWet.connect(wetBus);

      const makeBrushBed = (
        buf: AudioBuffer,
        rate: number,
        offset: number,
        bpFreq: number,
        bpQ: number,
        hpFreq: number,
        maxGain: number
      ): FoliageVoice => {
        const hp = audioCtx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = hpFreq;
        const bp = audioCtx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = bpFreq;
        bp.Q.value = bpQ;
        const g = audioCtx.createGain();
        g.gain.value = 0.0001;
        hp.connect(bp);
        bp.connect(g);
        g.connect(foliageBus!);
        startLoop(audioCtx, buf, offset, hp, rate);
        return { gain: g, filter: bp, baseFreq: bpFreq, maxGain };
      };

      foliageVoices = {
        // Silky meadow grass blades swishing at ankle/shin level
        grass: makeBrushBed(buffers.leafRustle, 1.36, 0.3, 2850, 0.92, 1150, 0.32),
        // Wide leathery woodland fern fronds sweeping past
        fern: makeBrushBed(buffers.leafRustle, 0.84, 1.7, 1080, 0.85, 340, 0.44),
        // Delicate wildflower petals & light dry stems
        flower: makeBrushBed(buffers.leafRustle, 1.72, 2.9, 4300, 1.45, 2200, 0.24),
        // Dry hollow riverbank reeds & cattail stalks
        reed: makeBrushBed(buffers.crackleNoise, 1.10, 0.9, 1650, 1.85, 620, 0.36),
        // Dense leafy shrubs & overhanging deciduous limbs
        bush: makeBrushBed(buffers.leafRustle, 0.98, 3.6, 1420, 0.72, 380, 0.46),
        // Prickly spruce/pine needle bristle + deeper springy evergreen bough body
        pine: makeBrushBed(buffers.leafRustle, 1.48, 4.4, 3250, 1.25, 1300, 0.38),
        pineBody: makeBrushBed(buffers.pineWhisper, 1.15, 2.1, 440, 1.75, 140, 0.34),
      };
    }
  }

  let preparePromise: Promise<void> | null = null;

  async function prepare(): Promise<void> {
    if (disposed || graphBuilt) return;
    if (preparePromise) return preparePromise;
    preparePromise = (async () => {
      if (!ctx) {
        ctx = createAudioContext();
        if (!ctx) return;
        // Keep suspended until user interacts (avoids autoplay before first gesture while pre-opening CoreAudio!)
        if (ctx.state === 'running') {
          try { await ctx.suspend(); } catch { /* ignore */ }
        }
      }
      const raw = await getPrebakedAudioAsync();
      if (disposed || !ctx || graphBuilt) return;
      graphBuilt = true;
      buildGraph(ctx, raw);
    })();
    try {
      await preparePromise;
    } finally {
      preparePromise = null;
    }
  }

  async function start(): Promise<void> {
    if (disposed) return;
    if (startPromise) return startPromise;

    // Create & unlock AudioContext synchronously inside the user gesture (required by iPadOS Safari!)
    if (!ctx) {
      ctx = createAudioContext();
      if (!ctx) return;
    }
    const resumeP = ctx.state === 'suspended' ? ctx.resume() : Promise.resolve();

    startPromise = (async () => {
      if (!graphBuilt) {
        const raw = await getPrebakedAudioAsync();
        await resumeP;
        if (disposed || !ctx) return;
        if (!graphBuilt) {
          graphBuilt = true;
          buildGraph(ctx, raw);
        }
      } else {
        await resumeP;
      }
      if (disposed || !ctx) return;
      started = true;
      if (!muted && fadeGain) fadeParam(ctx, fadeGain.gain, 1, START_SWELL_SEC);
    })();

    try {
      await startPromise;
    } finally {
      startPromise = null;
    }
  }

  function toggleMute(): boolean {
    muted = !muted;
    if (ctx && fadeGain) {
      fadeParam(ctx, fadeGain.gain, muted ? 0 : 1, muted ? MUTE_OUT_SEC : MUTE_IN_SEC);
    }
    // update() skips while muted, so every event timer falls due; re-prime them so unmuting
    // does not fire a bell, bleat, bird and creak in the same frame.
    if (!muted) timersPrimed = false;
    return muted;
  }

  function update(camera: THREE.Camera, time: number, _dt: number, nightBlend: number): void {
    if (!started || !ctx || ctx.state !== 'running' || muted) return;

    // Beds (wheel, hearth) come in with the swell; character events wait until it is half up.
    if (!timersPrimed) {
      timersPrimed = true;
      nextWheelSplash = time + 0.4;
      nextHearthCrackle = time + 0.3;
      nextTreeCreak = time + 2.6;
      nextSheepBell = time + 2.2;
      nextSheepBleat = time + 3.6;
      nextBirdChirp = time + 1.6;
    }
    const night = Math.max(0, Math.min(1, nightBlend));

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
    //    On foot the distance to the plate centre is not a zoom: the walker is always at the close
    //    end, so the cushion and the dry mix hold there and do not drift as he crosses the plate.
    const camCenterDist = isWalker ? 0 : Math.hypot(camPos.x, camPos.y - 1.2, camPos.z);
    const zoomCushionT = Math.max(0, Math.min(1, (8.2 - camCenterDist) / 5.7));
    const zoomCushionSmooth = zoomCushionT * zoomCushionT * (3 - 2 * zoomCushionT);
    const zoomMasterTrim = 1.0 - zoomCushionSmooth * 0.24; // smooth 1.0 -> 0.76 (-2.4 dB) at extreme diorama macro zoom
    if (masterGain) {
      masterGain.gain.setTargetAtTime(SFX_MASTER_MAX_GAIN * zoomMasterTrim, now, 0.14);
    }
    // Near = dry detail, far = valley wash. Power-balanced so total loudness holds while the
    // character shifts; slow time constant so a preset flight glides instead of stepping.
    if (dryBus && wetBus) {
      const farT = Math.max(0, Math.min(1, (camCenterDist - 5.0) / 11.0));
      const farEase = farT * farT * (3 - 2 * farT);
      const wetFraction = WET_FRACTION_NEAR + (WET_FRACTION_FAR - WET_FRACTION_NEAR) * farEase;
      dryBus.gain.setTargetAtTime(Math.sqrt((1 - wetFraction) / (1 - WET_FRACTION_REF)), now, 0.35);
      wetBus.gain.setTargetAtTime(WET_BUS_GAIN * Math.sqrt(wetFraction / WET_FRACTION_REF), now, 0.35);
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
      // Orbit only: at macro zoom every source is inside its reference distance at once. On foot
      // the taper would turn a source down as the walker comes up to it.
      const proximityAtten = isWalker ? 1.0 : 1.0 - closeEase * 0.66;
      // Power-interpolate between the day and night level, so a fade-out is -3 dB at mid-dusk.
      const dayNight = Math.sqrt((1 - night) + night * s.nightGain * s.nightGain);
      s.gain.gain.setTargetAtTime(s.baseGain * proximityAtten * dayNight, now, 0.10);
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
    if (!isModern && millSpatial && buffers && time >= nextWheelSplash) {
      wheelTickCount++;
      triggerWheelPulse(ctx, millSpatial.clarityLP, buffers.crackleNoise, wheelTickCount % 3 === 0);
      nextWheelSplash = time + 0.94 + nextRand() * 0.20;
    }

    // 7. Cozy intermittent cottage hearth fire crackles
    if (!isModern && hearthSpatial && buffers && time >= nextHearthCrackle) {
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
      const nearSheep = bestSheepD < SHEEP_NEAR_DIST;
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
        // Resting flock at night: bells swing half as often.
        nextSheepBell = time + (1 + night) * (nearSheep ? (2.4 + nextRand() * 2.2) : (5.8 + nextRand() * 4.5));
      }

      // Expressive 2-voice sheep "Baaa!" calls & call-and-response duets
      if (time >= nextSheepBleat) {
        const target = nearSheep ? nearestSheep : sheepPastures[Math.floor(nextRand() * sheepPastures.length)];
        // Sheep rarely call at night: skip in proportion to the night blend.
        if (nextRand() >= night * 0.85) {
          triggerSheepBleat(ctx, target.clarityLP, buffers ? buffers.crackleNoise : null);
        }
        nextSheepBleat = nearSheep
          ? (time + 6.5 + nextRand() * 5.0)
          : (time + 11.0 + nextRand() * 7.5);
      }
    }

    // 9. Living birdsong across sky flock, forest canopy & ruined castle
    // Birds roost at night: songs thin out through dusk (their bus level also fades via nightGain 0).
    if (birdSkySpatial && birdForestSpatial && birdCastleSpatial && time >= nextBirdChirp) {
      const roosting = nextRand() < night;
      const r = nextRand();
      if (roosting) {
        // no song this slot; the timer below still advances
      } else if (r < 0.38) {
        triggerBirdSong(ctx, birdSkySpatial.clarityLP, true);
      } else if (r < 0.74) {
        triggerBirdSong(ctx, birdForestSpatial.clarityLP, false);
      } else {
        triggerBirdSong(ctx, birdCastleSpatial.clarityLP, false);
      }
      nextBirdChirp = time + 1.5 + nextRand() * 3.1;
    }
  }

  /** Triggers a short stereo-panned tactile botanical foley transient (twig snap, reed clack, fern whip, pine bough flex). */
  function triggerFoliageImpulse(
    kind: 'fern' | 'reed' | 'bush' | 'pine' | 'flower',
    strength: number
  ): void {
    if (!ctx || !foliageBus || !buffers) return;
    const t0 = ctx.currentTime;
    panSideToggle = -panSideToggle;
    const pan = ctx.createStereoPanner();
    pan.pan.value = panSideToggle * (0.24 + nextRand() * 0.28);
    pan.connect(foliageBus);

    const amp = Math.max(0.04, Math.min(1.0, strength));

    if (kind === 'fern') {
      // Elastic leathery frond sweep-and-whip chirp
      const src = ctx.createBufferSource();
      src.buffer = buffers.leafRustle;
      src.playbackRate.value = 0.88 + nextRand() * 0.28;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 1.8;
      bp.frequency.setValueAtTime(1550 + nextRand() * 350, t0);
      bp.frequency.exponentialRampToValueAtTime(680, t0 + 0.13);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(0.28 * amp, t0 + 0.022);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
      src.connect(bp);
      bp.connect(env);
      env.connect(pan);
      src.start(t0, nextRand() * Math.max(0.1, buffers.leafRustle.duration - 0.25), 0.18);
    } else if (kind === 'reed') {
      // Hollow woody cattail/sedge stalks knocking together (dual high-Q resonant clicks)
      const freqs = [880 + nextRand() * 190, 1420 + nextRand() * 280];
      for (let i = 0; i < freqs.length; i++) {
        const dtOff = i * (0.018 + nextRand() * 0.028);
        const osc = ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freqs[i], t0 + dtOff);
        osc.frequency.exponentialRampToValueAtTime(freqs[i] * 0.72, t0 + dtOff + 0.045);
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = freqs[i];
        bp.Q.value = 5.5;
        const env = ctx.createGain();
        env.gain.setValueAtTime(0.0001, t0 + dtOff);
        env.gain.linearRampToValueAtTime(0.13 * amp, t0 + dtOff + 0.004);
        env.gain.exponentialRampToValueAtTime(0.0001, t0 + dtOff + 0.055);
        osc.connect(bp);
        bp.connect(env);
        env.connect(pan);
        osc.start(t0 + dtOff);
        osc.stop(t0 + dtOff + 0.065);
      }
    } else if (kind === 'bush') {
      // Crisp tiny dry twig crackle + leafy burst
      const src = ctx.createBufferSource();
      src.buffer = buffers.crackleNoise;
      src.playbackRate.value = 0.9 + nextRand() * 0.45;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2150 + nextRand() * 900;
      bp.Q.value = 2.4;
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(0.24 * amp, t0 + 0.005);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.055);
      src.connect(bp);
      bp.connect(env);
      env.connect(pan);
      src.start(t0, nextRand() * Math.max(0.1, buffers.crackleNoise.duration - 0.12), 0.07);
    } else if (kind === 'pine') {
      // Springy resinous spruce bough flex (warm woody low-mid thump + dry needle shush)
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(240 + nextRand() * 55, t0);
      osc.frequency.exponentialRampToValueAtTime(145, t0 + 0.12);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(0.11 * amp, t0 + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.14);
      osc.connect(env);
      env.connect(pan);
      osc.start(t0);
      osc.stop(t0 + 0.15);

      const src = ctx.createBufferSource();
      src.buffer = buffers.leafRustle;
      src.playbackRate.value = 1.45 + nextRand() * 0.25;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 3400 + nextRand() * 700;
      bp.Q.value = 1.6;
      const nEnv = ctx.createGain();
      nEnv.gain.setValueAtTime(0.0001, t0);
      nEnv.gain.linearRampToValueAtTime(0.22 * amp, t0 + 0.025);
      nEnv.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
      src.connect(bp);
      bp.connect(nEnv);
      nEnv.connect(pan);
      src.start(t0, nextRand() * Math.max(0.1, buffers.leafRustle.duration - 0.25), 0.18);
    } else {
      // Delicate light petal / dry wildflower stem whisper tickle
      const src = ctx.createBufferSource();
      src.buffer = buffers.leafRustle;
      src.playbackRate.value = 1.85 + nextRand() * 0.35;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 4600 + nextRand() * 1100;
      bp.Q.value = 2.2;
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(0.14 * amp, t0 + 0.014);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.09);
      src.connect(bp);
      bp.connect(env);
      env.connect(pan);
      src.start(t0, nextRand() * Math.max(0.1, buffers.leafRustle.duration - 0.16), 0.10);
    }
  }

  function updateFoliageBrush(contact: FoliageBrushContact, time: number, dt: number): void {
    if (!started || !ctx || ctx.state !== 'running' || muted || !foliageVoices) return;
    const now = ctx.currentTime;
    const spd = contact.speed;
    // Smooth speed factor: completely silent when standing still, lively when walking/sprinting!
    const speedFactor = spd < 0.05 ? 0 : Math.min(1.35, Math.pow(spd / 1.35, 0.85));

    // Rhythmic foot-stride cadence modulates grass & flower brush naturally like footsteps parting blades
    brushStridePhase += Math.min(0.05, Math.max(0, dt)) * spd * 4.4;
    const strideMod = 0.62 + 0.38 * Math.abs(Math.sin(brushStridePhase));

    const driveVoice = (v: FoliageVoice, density: number, cadence: number) => {
      const target = Math.max(0.0001, density * speedFactor * cadence * v.maxGain);
      const tau = target > v.gain.gain.value ? 0.055 : 0.20; // crisp push attack, soft elastic rebound release
      v.gain.gain.setTargetAtTime(target, now, tau);
      v.filter.frequency.setTargetAtTime(v.baseFreq * (0.88 + speedFactor * 0.34), now, 0.09);
    };

    driveVoice(foliageVoices.grass, contact.grass, strideMod);
    driveVoice(foliageVoices.fern, contact.fern, 0.78 + 0.22 * strideMod);
    driveVoice(foliageVoices.flower, contact.flower, strideMod);
    driveVoice(foliageVoices.reed, contact.reed, 0.72 + 0.28 * strideMod);
    driveVoice(foliageVoices.bush, contact.bush, 0.85 + 0.15 * strideMod);
    driveVoice(foliageVoices.pine, contact.pine, 0.88 + 0.12 * strideMod);
    driveVoice(foliageVoices.pineBody, contact.pine, 0.90 + 0.10 * strideMod);

    // Rate-limited tactile transient accents per botanical type while actively brushing through!
    if (speedFactor > 0.18) {
      if (contact.fern > 0.22 && time >= nextFernWhip) {
        triggerFoliageImpulse('fern', contact.fern * speedFactor);
        nextFernWhip = time + (0.28 + nextRand() * 0.26) / Math.max(0.6, speedFactor);
      }
      if (contact.reed > 0.20 && time >= nextReedClack) {
        triggerFoliageImpulse('reed', contact.reed * speedFactor);
        nextReedClack = time + (0.22 + nextRand() * 0.24) / Math.max(0.6, speedFactor);
      }
      if (contact.bush > 0.24 && time >= nextBushTwig) {
        triggerFoliageImpulse('bush', contact.bush * speedFactor);
        nextBushTwig = time + (0.34 + nextRand() * 0.42) / Math.max(0.6, speedFactor);
      }
      if (contact.pine > 0.22 && time >= nextPineFlex) {
        triggerFoliageImpulse('pine', contact.pine * speedFactor);
        nextPineFlex = time + (0.36 + nextRand() * 0.38) / Math.max(0.6, speedFactor);
      }
      if (contact.flower > 0.25 && time >= nextFlowerTick) {
        triggerFoliageImpulse('flower', contact.flower * speedFactor);
        nextFlowerTick = time + (0.30 + nextRand() * 0.32) / Math.max(0.6, speedFactor);
      }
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
    foliageVoices = null;
    foliageBus = null;
    if (ctx) {
      void ctx.close();
      ctx = null;
    }
  }

  return {
    prepare,
    start,
    toggleMute,
    isMuted: () => muted,
    isStarted: () => started,
    getContext: () => ctx,
    update,
    updateFoliageBrush,
    dispose,
  };
}
