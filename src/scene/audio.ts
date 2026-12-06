import * as THREE from 'three';
import { LAYOUT } from './layout';
import type { ControlMode, SceneVariant } from './params';
import { WIND_UNIFORMS } from './wind';
import type { FirstPersonWaterState } from '../firstPerson';
import { FOLIAGE_SWINGS, clearSwingSum, emptyFamilySwings, type FamilySwings, type FoliageSwingSum } from '../foliageSprings';
import { FOLIAGE_FAMILIES, FOLIAGE_VARIANTS, renderFoliageEvent, type FoliageFamily, type FoliagePhase } from './foliageFoley';
import type { FoleyJob } from './foleyWorker';
import {
  CHUFF_VARIANTS,
  CLACK_DECKS,
  CLACK_VARIANTS,
  CLANK_VARIANTS,
  SQUEAK_VARIANTS,
  WHISTLE_VARIANTS,
  PEEP_VARIANTS,
  BRAKE_VARIANTS,
  renderChuff,
  renderRailClack,
  rollLoopSteps,
  steamHissLoopSteps,
  renderRodClank,
  renderSqueak,
  renderWhistle,
  renderWhistlePeep,
  renderBrakeHiss,
} from './trainFoley';
import { TRACK_DECK } from './trainTrack';
import { TRAIN_EVENT, TRAIN_EVENT_STRIDE, TRAIN_SOUND } from './trainSoundEvents';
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
  /** First-person walker: plays each plant's own swing (FOLIAGE_SWINGS), panned to the plant. */
  updateFoliageBrush: (time: number) => void;
  /** First-person wading splashes & underwater acoustic low-pass muffling. */
  updateWaterWading: (water: FirstPersonWaterState, time: number, dt: number) => void;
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
  brookBabble: AudioBuffer;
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
    brookBabble: float32ToMonoAudioBuffer(ctx, raw.brookBabble, sr),
    leafRustle: float32ToMonoAudioBuffer(ctx, raw.leafRustle, sr),
    pineWhisper: float32ToMonoAudioBuffer(ctx, raw.pineWhisper, sr),
    crackleNoise: float32ToMonoAudioBuffer(ctx, raw.crackleNoise, sr),
  };
}

// Plant rustle mix: ambient, never dominant (user, 2026-12-03). Measured in its own band (1.5-5 kHz)
// a walk through dense grass lifts the master ~2 dB: just under the bed, never on top of it;
// kinds differ in texture, so levels only even out their loudness. Gap: how often one family may
// start a voice; a voice lasts ~0.6 s, so two or three overlap into one continuous sweep.
const RUSTLE_GAIN: Record<FoliageFamily, number> = { grass: 0.04, fern: 0.05, bush: 0.05, broadleaf: 0.06, spruce: 0.05 };
const RUSTLE_GAP: Record<FoliageFamily, number> = { grass: 0.24, fern: 0.28, bush: 0.26, broadleaf: 0.3, spruce: 0.28 };
const RUSTLE_REF_SPEED = 3.8;
const RUSTLE_MAX_VOICES = 12;
// How far (m) a voice glides the way the leaves travel: pushed aside, then swinging home.
const RUSTLE_PUSH_TRAVEL = 0.45;
const RUSTLE_BACK_TRAVEL = 0.3;

// Cozy Storybook / Ghibli Steam (?scene=train): pillowy slow steam breathing over a warm low
// wooden/iron bridge rumble, nostalgic mellow A-major brass whistle, minimal percussion (zero ticking!).
const CHUFF_GAIN = 0.36;
const CHUFF_BEAT_LEVEL = [1.0, 0.78, 0.90, 0.74];
const CLACK_GAIN = 0.042;
// Steady warm beds under the soft steam breathing: deep bridge/carriage rumble + velvety boiler whisper.
const ROLL_GAIN = 0.115;
const ROLL_ROLLOFF = 0.65;
const HISS_GAIN = 0.032;
const WHISTLE_GAIN = 0.30;
// A polite warm brass toot for a walker on the line.
const PEEP_GAIN = 0.22;
const BRAKE_GAIN = 0.085;
// Silenced in Cozy Storybook direction (no metallic rod ticking or piercing curve squeals!).
const CLANK_GAIN = 0.0;
const SQUEAK_GAIN = 0.0;
const SQUEAK_RATE = 0.0;
// In the tunnel the chimney is heard through rock and out of the portals: the top closes to this
// and the bore's air boom (a peak at the chuff's body) and its echo come up.
const TUNNEL_TOP_HZ = 750;
const TUNNEL_BOOM_DB = 7;
const TUNNEL_BOOM_HZ = 180;
const TUNNEL_WET = 0.6;
// Events are scheduled this far ahead, minus how long ago in the frame they happened, so they
// keep their spacing; the train's step is clamped to 50 ms, so this never clamps to "now".
const TRAIN_LEAD_SEC = 0.06;
// Sound travel: 1 unit is ~3.2 m, so a joint 20 m off is heard ~60 ms late.
const SOUND_SEC_PER_UNIT = 3.2 / 343;
const TRAIN_MAX_VOICES = 24;
// Beyond this a clack is under the beds anyway; no voice is made.
const CLACK_MAX_DIST = 30;

export function createSpatialAudio(
  variant: SceneVariant = 'classic',
  controlMode: ControlMode = 'orbit'
): SpatialAudioSystem {
  const isModern = variant === 'modern' || variant === 'train';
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

  // First-person plant rustle: synthesised swing events (foliageFoley.ts), one bank baked at start.
  let foliageBus: GainNode | null = null;
  let rustleBank: Record<FoliageFamily, Record<FoliagePhase, AudioBuffer[]>> | null = null;
  // Per family and side (left, right of the path): when a voice may next start, and the swings
  // merged while it waits. Per family: the last variant played.
  const rustleNext = Object.fromEntries(FOLIAGE_FAMILIES.map((f) => [f, [0, 0]])) as Record<FoliageFamily, [number, number]>;
  const rustleLast = Object.fromEntries(FOLIAGE_FAMILIES.map((f) => [f, -1])) as Record<FoliageFamily, number>;
  const rustlePending = Object.fromEntries(FOLIAGE_FAMILIES.map((f) => [f, emptyFamilySwings()])) as Record<
    FoliageFamily,
    FamilySwings
  >;
  let rustleVoices = 0;
  let panSideToggle = 1;

  // Steam train: one source rides the chimney (chuffs), clacks get a short-lived panner at the joint.
  let trainBus: GainNode | null = null;
  let locoSpatial: SpatialSource | null = null;
  // Loco voices enter here, pass the tunnel colour, then the chimney source (air absorption, pan).
  let locoIn: GainNode | null = null;
  let locoTunnelLP: BiquadFilterNode | null = null;
  let locoBoom: BiquadFilterNode | null = null;
  let locoTunnelWet: GainNode | null = null;
  // Clacks inside the bore share one boom and echo.
  let tunnelClackBus: GainNode | null = null;
  const chuffBank: AudioBuffer[] = [];
  const clackBanks: AudioBuffer[][] = CLACK_DECKS.map(() => []);
  const whistleBank: AudioBuffer[] = [];
  const peepBank: AudioBuffer[] = [];
  const brakeBank: AudioBuffer[] = [];
  const clankBank: AudioBuffer[] = [];
  const squeakBank: AudioBuffer[] = [];
  let trainVoices = 0;
  let lastChuff = -1;
  let lastClack = -1;
  let lastClank = -1;
  let lastSqueak = -1;
  let nextSqueakAt = 0;
  // Rolling bed: one loop per deck (ground, timber, iron), mixed by the cars nearest the listener.
  let rollSpatial: SpatialSource | null = null;
  const rollDeckGains: GainNode[] = [];
  // The rolling loops, slowed with the train so the rumble falls in pitch as well as level.
  const rollSources: AudioBufferSourceNode[] = [];
  let rollTunnelLP: BiquadFilterNode | null = null;
  let rollBoom: BiquadFilterNode | null = null;
  let rollTunnelWet: GainNode | null = null;
  const rollBeds: Array<AudioBuffer | null> = CLACK_DECKS.map(() => null);
  let hissBed: AudioBuffer | null = null;
  let trainBedsStarted = false;
  const trainAt: [number, number, number, number] = [0, 0, 0, 0];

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
  let underwaterLP: BiquadFilterNode | null = null;
  let wadeStepDist = 0;
  let nextWadeSplash = 0;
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

    underwaterLP = audioCtx.createBiquadFilter();
    underwaterLP.type = 'lowpass';
    underwaterLP.frequency.value = 18000;
    underwaterLP.Q.value = 0.72;

    masterGain.connect(fadeGain);
    fadeGain.connect(underwaterLP);
    underwaterLP.connect(airTamer);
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
    // Babble, not bubbles: the sine bubbles stood out as single "boq" pings at the bridge (user,
    // 2026-12-04). At the bubbles' band level (250 Hz-2 kHz, scratch/audio/water_probe.mjs) the
    // steady babble was "a bit loud": -3 dB under it.
    const bkBabbleG = audioCtx.createGain();
    bkBabbleG.gain.value = 0.48;
    bkBabbleG.connect(brook.clarityLP);
    startLoop(audioCtx, buffers.brookBabble, 1.9, bkBabbleG, 1.0);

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

    // Plant rustle bank: 5 families x push/back x 10 variants, ~390 ms of synthesis in all. A worker
    // renders it (measured 2026-12-04: on the main thread it took ~4 ms out of the first post-load
    // frames for ~1 s); the main thread only wraps each result in an AudioBuffer. Jobs run every
    // family's first variant first, so each can speak early. If the worker fails, the rest bakes
    // here, one sound per task. Groves use the bank too.
    const sr = audioCtx.sampleRate;
    const bank = Object.fromEntries(
      FOLIAGE_FAMILIES.map((f) => [f, { push: [] as AudioBuffer[], back: [] as AudioBuffer[] }]),
    ) as Record<
      FoliageFamily,
      Record<FoliagePhase, AudioBuffer[]>
    >;
    rustleBank = bank;
    const per = FOLIAGE_FAMILIES.length * 2;
    const jobs: FoleyJob[] = [];
    for (let j = 0; j < per * FOLIAGE_VARIANTS; j++) {
      jobs.push({
        family: FOLIAGE_FAMILIES[Math.floor((j % per) / 2)],
        phase: j % 2 === 0 ? 'push' : 'back',
        seed: Math.floor(j / per) + 1,
      });
    }
    let job = 0;
    const take = (samples: Float32Array) => {
      const { family, phase } = jobs[job++];
      bank[family][phase].push(float32ToMonoAudioBuffer(audioCtx, samples, sr));
    };
    const bakeNext = () => {
      if (disposed || rustleBank !== bank || job >= jobs.length) return;
      const { family, phase, seed } = jobs[job];
      take(renderFoliageEvent(family, phase, seed, sr));
      setTimeout(bakeNext, 0);
    };
    let foleyWorker: Worker | null = null;
    try {
      foleyWorker = new Worker(new URL('./foleyWorker.ts', import.meta.url), { type: 'module' });
    } catch {
      foleyWorker = null;
    }
    if (foleyWorker) {
      const w = foleyWorker;
      const fallBack = () => {
        w.terminate();
        bakeNext();
      };
      w.onmessage = (e: MessageEvent<{ index: number; samples: Float32Array }>) => {
        if (disposed || rustleBank !== bank) {
          w.terminate();
          return;
        }
        if (e.data.index !== job) return;
        take(e.data.samples);
        if (job >= jobs.length) w.terminate();
      };
      w.onerror = fallBack;
      w.onmessageerror = fallBack;
      w.postMessage({ sampleRate: sr, jobs });
    } else {
      bakeNext();
    }

    if (variant === 'train' && dryBus && wetBus) buildTrainAudio(audioCtx);

    // --- 9. FIRST-PERSON FOLEY BUS (plant rustle, wading) ---
    if (isWalker && dryBus && wetBus) {
      foliageBus = audioCtx.createGain();
      foliageBus.gain.value = 1.0;
      // Warm gentle low-pass ceiling (4.8 kHz) keeps every brush tactile & natural — never harsh digital hiss!
      const foleyWarmLP = audioCtx.createBiquadFilter();
      foleyWarmLP.type = 'lowpass';
      foleyWarmLP.frequency.value = 4800;
      foleyWarmLP.Q.value = 0.55;

      const folDry = audioCtx.createGain();
      folDry.gain.value = 0.92;
      const folWet = audioCtx.createGain();
      folWet.gain.value = 0.14;
      foliageBus.connect(foleyWarmLP);
      foleyWarmLP.connect(folDry);
      folDry.connect(dryBus);
      foleyWarmLP.connect(folWet);
      folWet.connect(wetBus);

    }
  }

  function buildTrainAudio(audioCtx: AudioContext): void {
    trainBus = audioCtx.createGain();
    const dry = audioCtx.createGain();
    dry.gain.value = 0.9;
    const wet = audioCtx.createGain();
    wet.gain.value = 0.22;
    trainBus.connect(dry);
    dry.connect(dryBus!);
    trainBus.connect(wet);
    wet.connect(wetBus!);
    locoSpatial = makeSpatialSource(audioCtx, TRAIN_SOUND.stackX, TRAIN_SOUND.stackY, TRAIN_SOUND.stackZ, {
      refDistance: 3.0,
      rolloff: 1.0,
      baseGain: 1.0,
      minCutoff: 1800,
      maxCutoff: 9000,
      nearDist: 1.0,
      farDist: 25.0,
      reverbSend: 0.22,
    });
    // makeSpatialSource feeds the shared dry bus; the train's own bus carries the joint voices.
    locoIn = audioCtx.createGain();
    locoTunnelLP = audioCtx.createBiquadFilter();
    locoTunnelLP.type = 'lowpass';
    locoTunnelLP.Q.value = 0.5;
    locoTunnelLP.frequency.value = 20000;
    locoBoom = audioCtx.createBiquadFilter();
    locoBoom.type = 'peaking';
    locoBoom.frequency.value = TUNNEL_BOOM_HZ;
    locoBoom.Q.value = 0.9;
    locoBoom.gain.value = 0;
    locoTunnelWet = audioCtx.createGain();
    locoTunnelWet.gain.value = 0;
    locoIn.connect(locoTunnelLP);
    locoTunnelLP.connect(locoBoom);
    locoBoom.connect(locoSpatial.clarityLP);
    // The bore's echo is taken after the panner, so it fades with distance like the dry sound.
    locoSpatial.panner.connect(locoTunnelWet);
    locoTunnelWet.connect(wetBus!);

    // Rolling source: deck loops -> tunnel colour -> air absorption and pan at the nearest car.
    rollSpatial = makeSpatialSource(audioCtx, TRAIN_SOUND.stackX, TRAIN_SOUND.stackY, TRAIN_SOUND.stackZ, {
      refDistance: 3.0,
      rolloff: ROLL_ROLLOFF,
      baseGain: 1.0,
      minCutoff: 1500,
      maxCutoff: 7000,
      nearDist: 1.0,
      farDist: 25.0,
      reverbSend: 0.22,
    });
    rollTunnelLP = audioCtx.createBiquadFilter();
    rollTunnelLP.type = 'lowpass';
    rollTunnelLP.Q.value = 0.5;
    rollTunnelLP.frequency.value = 20000;
    rollBoom = audioCtx.createBiquadFilter();
    rollBoom.type = 'peaking';
    rollBoom.frequency.value = TUNNEL_BOOM_HZ;
    rollBoom.Q.value = 0.9;
    rollBoom.gain.value = 0;
    rollTunnelWet = audioCtx.createGain();
    rollTunnelWet.gain.value = 0;
    for (let d = 0; d < CLACK_DECKS.length; d++) {
      const g = audioCtx.createGain();
      g.gain.value = 0;
      g.connect(rollTunnelLP);
      rollDeckGains.push(g);
    }
    rollTunnelLP.connect(rollBoom);
    rollBoom.connect(rollSpatial.clarityLP);
    rollSpatial.panner.connect(rollTunnelWet);
    rollTunnelWet.connect(wetBus!);

    tunnelClackBus = audioCtx.createGain();
    const clackBoom = audioCtx.createBiquadFilter();
    clackBoom.type = 'peaking';
    clackBoom.frequency.value = TUNNEL_BOOM_HZ;
    clackBoom.Q.value = 0.9;
    clackBoom.gain.value = TUNNEL_BOOM_DB;
    const clackTunnelWet = audioCtx.createGain();
    clackTunnelWet.gain.value = TUNNEL_WET;
    tunnelClackBus.connect(clackBoom);
    clackBoom.connect(trainBus);
    clackBoom.connect(clackTunnelWet);
    clackTunnelWet.connect(wetBus!);

    // ~1-5 ms a sound: one per task so the first frames after start stay smooth. What plays most
    // often bakes first; the whistle is ~25 s away at the earliest.
    const sr = audioCtx.sampleRate;
    // A job returns true when done; the beds take ~10 steps of ~5 ms each.
    const jobs: Array<() => boolean> = [];
    const once = (f: () => void) => () => (f(), true);
    const stepped = (g: Generator<void, Float32Array>, done: (x: Float32Array) => void) => () => {
      const r = g.next();
      if (r.done) done(r.value);
      return r.done === true;
    };
    for (let v = 0; v < CHUFF_VARIANTS; v++) jobs.push(once(() => chuffBank.push(float32ToMonoAudioBuffer(audioCtx, renderChuff(v + 1, sr), sr))));
    for (let v = 0; v < CLACK_VARIANTS; v++) {
      CLACK_DECKS.forEach((deck, d) => jobs.push(once(() => clackBanks[d].push(float32ToMonoAudioBuffer(audioCtx, renderRailClack(v + 1, deck, sr), sr)))));
    }
    for (let v = 0; v < CLANK_VARIANTS; v++) jobs.push(once(() => clankBank.push(float32ToMonoAudioBuffer(audioCtx, renderRodClank(v + 1, sr), sr))));
    CLACK_DECKS.forEach((deck, d) => jobs.push(stepped(rollLoopSteps(deck, sr), (x) => (rollBeds[d] = float32ToMonoAudioBuffer(audioCtx, x, sr)))));
    jobs.push(stepped(steamHissLoopSteps(sr), (x) => (hissBed = float32ToMonoAudioBuffer(audioCtx, x, sr))));
    for (let v = 0; v < SQUEAK_VARIANTS; v++) jobs.push(once(() => squeakBank.push(float32ToMonoAudioBuffer(audioCtx, renderSqueak(v + 1, sr), sr))));
    for (let v = 0; v < PEEP_VARIANTS; v++) jobs.push(once(() => peepBank.push(float32ToMonoAudioBuffer(audioCtx, renderWhistlePeep(v + 1, sr), sr))));
    for (let v = 0; v < BRAKE_VARIANTS; v++) jobs.push(once(() => brakeBank.push(float32ToMonoAudioBuffer(audioCtx, renderBrakeHiss(v + 1, sr), sr))));
    let job = 0;
    let baking = false;
    const bakeNext = () => {
      baking = !disposed && job < jobs.length;
      if (!baking) return;
      if (jobs[job]()) job++;
      setTimeout(bakeNext, 0);
    };
    // The whistle renders in a worker: on the main thread each variant was one ~100 ms task on a 4x
    // throttled CPU (measured 2026-12-04). If the worker fails, the variants not yet received bake here.
    const whistleOnMain = () => {
      for (let v = whistleBank.length; v < WHISTLE_VARIANTS; v++) jobs.push(once(() => whistleBank.push(float32ToMonoAudioBuffer(audioCtx, renderWhistle(v + 1, sr), sr))));
      if (!baking) bakeNext();
    };
    let whistleWorker: Worker | null = null;
    try {
      whistleWorker = new Worker(new URL('./trainWhistleWorker.ts', import.meta.url), { type: 'module' });
    } catch {
      whistleWorker = null;
    }
    if (whistleWorker) {
      const w = whistleWorker;
      const fallBack = () => {
        w.terminate();
        if (!disposed) whistleOnMain();
      };
      w.onmessage = (e: MessageEvent<{ variant: number; samples: Float32Array }>) => {
        if (disposed) {
          w.terminate();
          return;
        }
        if (e.data.variant !== whistleBank.length) return;
        whistleBank.push(float32ToMonoAudioBuffer(audioCtx, e.data.samples, sr));
        if (whistleBank.length >= WHISTLE_VARIANTS) w.terminate();
      };
      w.onerror = fallBack;
      w.onmessageerror = fallBack;
      w.postMessage({ sampleRate: sr, count: WHISTLE_VARIANTS });
      bakeNext();
    } else {
      whistleOnMain();
    }
  }

  function pickVariant(n: number, last: number): number {
    let v = Math.floor(nextRand() * n);
    if (v === last) v = (v + 1) % n;
    return v;
  }

  /** Plays the train's events of this frame: loco voices into the chimney source, clacks at their joint. */
  function drainTrain(now: number, time: number): void {
    const n = TRAIN_SOUND.n;
    TRAIN_SOUND.n = 0;
    if (!ctx || !trainBus || !locoSpatial || !locoIn || !tunnelClackBus) return;
    const loco = locoSpatial;
    loco.pos.set(TRAIN_SOUND.stackX, TRAIN_SOUND.stackY, TRAIN_SOUND.stackZ);
    loco.panner.positionX.setTargetAtTime(loco.pos.x, now, 0.03);
    loco.panner.positionY.setTargetAtTime(loco.pos.y, now, 0.03);
    loco.panner.positionZ.setTargetAtTime(loco.pos.z, now, 0.03);
    const tun = TRAIN_SOUND.tunnel;
    locoTunnelLP!.frequency.setTargetAtTime(20000 * Math.pow(TUNNEL_TOP_HZ / 20000, tun), now, 0.05);
    locoBoom!.gain.setTargetAtTime(TUNNEL_BOOM_DB * tun, now, 0.05);
    locoTunnelWet!.gain.setTargetAtTime(TUNNEL_WET * tun, now, 0.05);
    updateTrainBeds(now);

    const ev = TRAIN_SOUND.ev;
    for (let i = 0; i < n; i++) {
      const o = i * TRAIN_EVENT_STRIDE;
      const kind = ev[o];
      // A warning peep or the brakes always sound; the busy rolling voices give way at the cap.
      if (trainVoices >= TRAIN_MAX_VOICES && kind !== TRAIN_EVENT.peep && kind !== TRAIN_EVENT.brake) continue;
      const x = ev[o + 2], y = ev[o + 3], z = ev[o + 4];
      const d = Math.hypot(x - camPos.x, y - camPos.y, z - camPos.z);
      const when = now + Math.max(0, TRAIN_LEAD_SEC - ev[o + 1] + d * SOUND_SEC_PER_UNIT);
      if (kind === TRAIN_EVENT.chuff) {
        if (chuffBank.length === 0) continue;
        lastChuff = pickVariant(chuffBank.length, lastChuff);
        playTrainVoice(chuffBank[lastChuff], CHUFF_GAIN * CHUFF_BEAT_LEVEL[ev[o + 5] & 3], when, locoIn, null, false);
      } else if (kind === TRAIN_EVENT.clank) {
        if (CLANK_GAIN <= 0 || clankBank.length === 0) continue;
        lastClank = pickVariant(clankBank.length, lastClank);
        playTrainVoice(clankBank[lastClank], CLANK_GAIN, when, locoIn, null, false);
      } else if (kind === TRAIN_EVENT.whistle) {
        if (whistleBank.length === 0) continue;
        playTrainVoice(whistleBank[Math.floor(nextRand() * whistleBank.length)], WHISTLE_GAIN, when, locoIn, null, false);
      } else if (kind === TRAIN_EVENT.peep) {
        if (peepBank.length === 0) continue;
        playTrainVoice(peepBank[Math.floor(nextRand() * peepBank.length)], PEEP_GAIN, when, locoIn, null, false);
      } else if (kind === TRAIN_EVENT.brake) {
        if (brakeBank.length === 0) continue;
        playTrainVoice(brakeBank[Math.floor(nextRand() * brakeBank.length)], BRAKE_GAIN, when, locoIn, null, false);
      } else if (kind === TRAIN_EVENT.clack) {
        if (d > CLACK_MAX_DIST) continue;
        const deck = ev[o + 5];
        const inBore = deck === TRACK_DECK.tunnel;
        const bank = clackBanks[deck === TRACK_DECK.timber ? 1 : deck === TRACK_DECK.iron ? 2 : 0];
        if (bank.length === 0) continue;
        lastClack = pickVariant(bank.length, lastClack);
        trainAt[0] = x; trainAt[1] = y; trainAt[2] = z; trainAt[3] = d;
        playTrainVoice(bank[lastClack], CLACK_GAIN, when, inBore ? tunnelClackBus : trainBus, trainAt, inBore);
      }
    }

    // Flange squeaks: silenced when SQUEAK_GAIN <= 0 or SQUEAK_RATE <= 0.
    const sq = TRAIN_SOUND.squeal;
    if (sq <= 0 || SQUEAK_GAIN <= 0 || SQUEAK_RATE <= 0 || squeakBank.length === 0) {
      nextSqueakAt = 0;
    } else if (nextSqueakAt === 0) {
      nextSqueakAt = time + 0.3 + nextRand() / (SQUEAK_RATE * sq);
    } else if (time >= nextSqueakAt && trainVoices < TRAIN_MAX_VOICES) {
      trainAt[0] = TRAIN_SOUND.squealX; trainAt[1] = TRAIN_SOUND.squealY; trainAt[2] = TRAIN_SOUND.squealZ;
      trainAt[3] = Math.hypot(trainAt[0] - camPos.x, trainAt[1] - camPos.y, trainAt[2] - camPos.z);
      lastSqueak = pickVariant(squeakBank.length, lastSqueak);
      playTrainVoice(squeakBank[lastSqueak], SQUEAK_GAIN * (0.6 + 0.4 * sq), now + trainAt[3] * SOUND_SEC_PER_UNIT, trainBus, trainAt, false);
      nextSqueakAt = time + (-Math.log(1 - nextRand()) + 0.25) / (SQUEAK_RATE * sq);
    }
  }
  /** Starts the bed loops once baked; then moves the rolling source to the part of the train
   *  nearest the listener and mixes the deck loops by what carries the rails there. */
  function updateTrainBeds(now: number): void {
    if (!ctx || !rollSpatial || !locoIn) return;
    if (!trainBedsStarted) {
      if (!hissBed || rollBeds.some((b) => !b)) return;
      trainBedsStarted = true;
      const loop = (buf: AudioBuffer, dest: AudioNode, gain: number) => {
        const src = ctx!.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        const g = ctx!.createGain();
        g.gain.value = gain;
        src.connect(g);
        g.connect(dest);
        src.start(now, nextRand() * buf.duration);
        runningNodes.push(src);
        return src;
      };
      rollBeds.forEach((b, d) => rollSources.push(loop(b!, rollDeckGains[d], ROLL_GAIN)));
      loop(hissBed, locoIn, HISS_GAIN);
    }
    // Nearest point on the line through the car centres.
    const nc = TRAIN_SOUND.carCount;
    const cp = TRAIN_SOUND.carPos;
    let best = Infinity, bi = 0, bt = 0;
    for (let i = 0; i + 1 < nc; i++) {
      const ax = cp[i * 3], ay = cp[i * 3 + 1], az = cp[i * 3 + 2];
      const dx = cp[i * 3 + 3] - ax, dy = cp[i * 3 + 4] - ay, dz = cp[i * 3 + 5] - az;
      const len2 = dx * dx + dy * dy + dz * dz;
      const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((camPos.x - ax) * dx + (camPos.y - ay) * dy + (camPos.z - az) * dz) / len2)) : 0;
      const px = ax + dx * t - camPos.x, py = ay + dy * t - camPos.y, pz = az + dz * t - camPos.z;
      const d2 = px * px + py * py + pz * pz;
      if (d2 < best) { best = d2; bi = i; bt = t; }
    }
    if (nc < 2) return;
    const o = bi * 3;
    const x = cp[o] + (cp[o + 3] - cp[o]) * bt, y = cp[o + 1] + (cp[o + 4] - cp[o + 1]) * bt, z = cp[o + 2] + (cp[o + 5] - cp[o + 2]) * bt;
    rollSpatial.pos.set(x, y, z);
    rollSpatial.panner.positionX.setTargetAtTime(x, now, 0.05);
    rollSpatial.panner.positionY.setTargetAtTime(y, now, 0.05);
    rollSpatial.panner.positionZ.setTargetAtTime(z, now, 0.05);
    // Deck weights from the two cars either side of that point; the tunnel rolls on ground, muffled.
    let wGround = 0, wTimber = 0, wIron = 0, wTunnel = 0;
    for (let k = 0; k < 2; k++) {
      const w = k === 0 ? 1 - bt : bt;
      const deck = TRAIN_SOUND.carDeck[bi + k];
      if (deck === TRACK_DECK.timber) wTimber += w;
      else if (deck === TRACK_DECK.iron) wIron += w;
      else {
        wGround += w;
        if (deck === TRACK_DECK.tunnel) wTunnel += w;
      }
    }
    // Power-balanced so a crossing from one deck to the next does not dip; the rumble follows the
    // speed down to silence at rest and back up.
    const roll = TRAIN_SOUND.roll;
    rollDeckGains[0].gain.setTargetAtTime(Math.sqrt(wGround) * roll, now, 0.25);
    rollDeckGains[1].gain.setTargetAtTime(Math.sqrt(wTimber) * roll, now, 0.25);
    rollDeckGains[2].gain.setTargetAtTime(Math.sqrt(wIron) * roll, now, 0.25);
    for (const src of rollSources) src.playbackRate.setTargetAtTime(0.7 + 0.3 * roll, now, 0.25);
    rollTunnelLP!.frequency.setTargetAtTime(20000 * Math.pow(TUNNEL_TOP_HZ / 20000, wTunnel), now, 0.25);
    rollBoom!.gain.setTargetAtTime(TUNNEL_BOOM_DB * wTunnel, now, 0.25);
    rollTunnelWet!.gain.setTargetAtTime(TUNNEL_WET * wTunnel, now, 0.25);
  }

  /**
   * One train voice. `at` = [x, y, z, distance] gives it its own panner and air absorption (read at
   * once, so a shared array is fine); `inBore` closes its top as in the tunnel.
   */
  function playTrainVoice(
    buf: AudioBuffer,
    gain: number,
    when: number,
    dest: AudioNode,
    at: [number, number, number, number] | null,
    inBore: boolean,
  ): void {
    const audioCtx = ctx!;
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = 0.97 + nextRand() * 0.06;
    const g = audioCtx.createGain();
    g.gain.value = gain;
    src.connect(g);
    let lp: BiquadFilterNode | null = null;
    let panner: PannerNode | null = null;
    if (at) {
      lp = audioCtx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.Q.value = 0.5;
      // Same air absorption curve as the loco source: 9 kHz close, 1.8 kHz at 25 units.
      const t = Math.max(0, Math.min(1, (at[3] - 1) / 24));
      lp.frequency.value = Math.min(9000 / Math.pow(5, t * 0.92), inBore ? TUNNEL_TOP_HZ : 20000);
      // Orbit only: zoomed right in, the camera is inside every reference distance at once; taper
      // like the fixed sources do, so the joints under the lens are not the loudest thing.
      if (!isWalker) {
        const close = Math.max(0, Math.min(1, (6.0 - at[3]) / 4.8));
        g.gain.value = gain * (1 - close * close * (3 - 2 * close) * 0.66);
      }
      panner = audioCtx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = 3.0 * REF_DISTANCE_SCALE;
      panner.rolloffFactor = 1.0;
      panner.positionX.value = at[0];
      panner.positionY.value = at[1];
      panner.positionZ.value = at[2];
      g.connect(lp);
      lp.connect(panner);
      panner.connect(dest);
    } else {
      g.connect(dest);
    }
    trainVoices++;
    src.onended = () => {
      trainVoices--;
      src.disconnect();
      g.disconnect();
      lp?.disconnect();
      panner?.disconnect();
    };
    src.start(when);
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
    if (!started || !ctx || ctx.state !== 'running' || muted) {
      TRAIN_SOUND.n = 0;
      return;
    }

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
    if (
      Number.isFinite(camPos.x) && Number.isFinite(camPos.y) && Number.isFinite(camPos.z) &&
      Number.isFinite(camFwd.x) && Number.isFinite(camFwd.y) && Number.isFinite(camFwd.z) &&
      Number.isFinite(camUp.x) && Number.isFinite(camUp.y) && Number.isFinite(camUp.z)
    ) {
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
    }
    drainTrain(now, time);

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
    // Now and then the nearest grove's boughs swing home in the gust: a soft, distance-filtered swish.
    if (treeGroves.length > 0 && rustleBank && time >= nextTreeCreak) {
      let nearest = treeGroves[0];
      let bestD = camPos.distanceTo(nearest.spatial.pos);
      for (let g = 1; g < treeGroves.length; g++) {
        const d = camPos.distanceTo(treeGroves[g].spatial.pos);
        if (d < bestD) { bestD = d; nearest = treeGroves[g]; }
      }
      if (bestD < 14.0) {
        const fam: FoliageFamily = nearest.pineMix >= nearest.leafMix ? 'spruce' : 'broadleaf';
        playRustle(fam, 'back', 0.03 + 0.06 * peakGust, nearest.spatial.clarityLP, null);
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

  /**
   * Starts one rustle voice: a random variant (never the last one twice), pitched ±7 % for leaf size.
   * `at` places it at the plant with an HRTF panner that glides the way the leaves travel, so the
   * swish moves past the listener as the plant gives way; null plays it into `dest` as it is (grove chain).
   */
  function playRustle(fam: FoliageFamily, phase: FoliagePhase, gain: number, dest: AudioNode, at: FoliageSwingSum | null): void {
    if (!ctx || !rustleBank || rustleVoices >= RUSTLE_MAX_VOICES) return;
    const bank = rustleBank[fam][phase];
    if (bank.length === 0) return;
    let v = Math.floor(nextRand() * bank.length);
    if (v === rustleLast[fam]) v = (v + 1) % bank.length;
    rustleLast[fam] = v;
    const t0 = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = bank[v];
    const rate = 0.93 + nextRand() * 0.14;
    src.playbackRate.value = rate;
    const g = ctx.createGain();
    g.gain.value = gain;
    src.connect(g);
    let panner: PannerNode | null = null;
    if (at) {
      panner = ctx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = 1;
      panner.rolloffFactor = 1;
      const x = at.x / at.e;
      const z = at.z / at.e;
      panner.positionX.value = x;
      panner.positionY.value = at.y / at.e;
      panner.positionZ.value = z;
      const dl = Math.hypot(at.dx, at.dz);
      if (dl > 1e-6) {
        // Leaves sweep up to ~0.45 m over the push (less on the way home); the glide ends at the
        // swing's fastest point plus a little, then the tail rings where the leaves came to rest.
        const travel = (phase === 'push' ? RUSTLE_PUSH_TRAVEL : RUSTLE_BACK_TRAVEL) / dl;
        const tEnd = t0 + (bank[v].duration / rate) * 0.55;
        panner.positionX.setValueAtTime(x, t0);
        panner.positionZ.setValueAtTime(z, t0);
        panner.positionX.linearRampToValueAtTime(x + at.dx * travel, tEnd);
        panner.positionZ.linearRampToValueAtTime(z + at.dz * travel, tEnd);
      }
      g.connect(panner);
      panner.connect(dest);
    } else {
      g.connect(dest);
    }
    rustleVoices++;
    src.onended = () => {
      rustleVoices--;
      src.disconnect();
      g.disconnect();
      panner?.disconnect();
    };
    src.start(t0);
  }

  /**
   * Drains the plants' swing events. Each family speaks at most once per RUSTLE_GAP on each side of
   * the path; swings that land while it waits are merged (energy summed, position and direction
   * energy-weighted) into the next voice, so a bush of many sprigs is one rustle, louder, not a
   * burst of copies, and plants parted to both sides are two voices moving apart.
   */
  function updateFoliageBrush(time: number): void {
    const live = started && ctx && ctx.state === 'running' && !muted && foliageBus && rustleBank;
    for (const fam of FOLIAGE_FAMILIES) {
      const src = FOLIAGE_SWINGS[fam];
      const pend = rustlePending[fam];
      for (let side = 0; side < 2; side++) {
        for (const ph of ['push', 'back'] as const) {
          const a = src[ph][side];
          if (live && a.n > 0) {
            const b = pend[ph][side];
            b.n += a.n; b.e += a.e; b.x += a.x; b.y += a.y; b.z += a.z; b.dx += a.dx; b.dz += a.dz;
            if (a.max > b.max) b.max = a.max;
          }
          clearSwingSum(a);
        }
        if (!live || time < rustleNext[fam][side]) continue;
        // A push and a return in the same window: the push speaks (it is the louder, driven swing).
        const ph: FoliagePhase = pend.push[side].n > 0 ? 'push' : 'back';
        const p = pend[ph][side];
        if (p.n === 0) continue;
        // Loudness from the merged swing energy, soft-saturating: one grass blade at full swing
        // (~4.5 rad/s) is ~0.7, a crowd of them approaches 1. A return swing is half of that.
        const level = (1 - Math.exp(-Math.sqrt(p.e) / RUSTLE_REF_SPEED)) * (ph === 'push' ? 1 : 0.5);
        playRustle(fam, ph, RUSTLE_GAIN[fam] * level, foliageBus!, p);
        rustleNext[fam][side] = time + RUSTLE_GAP[fam] * (0.85 + 0.3 * nextRand());
        clearSwingSum(pend.push[side]);
        clearSwingSum(pend.back[side]);
      }
    }
  }

  /** Synthesizes a tactile wading slosh + Minnaert water-droplet splash when stepping/landing in water. */
  function triggerWadeSplash(strength: number, isHeavyEntry: boolean): void {
    if (!ctx || !foliageBus || !buffers) return;
    const t0 = ctx.currentTime;
    panSideToggle = -panSideToggle;
    const pan = ctx.createStereoPanner();
    pan.pan.value = isHeavyEntry ? 0 : panSideToggle * (0.14 + nextRand() * 0.20);
    pan.connect(foliageBus);

    // 1. Filtered liquid slosh burst from existing prebaked cascade buffer
    const src = ctx.createBufferSource();
    src.buffer = buffers.waterCascadeA;
    src.playbackRate.value = (isHeavyEntry ? 0.84 : 1.05) + nextRand() * 0.26;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(isHeavyEntry ? 520 : 880, t0);
    bp.frequency.exponentialRampToValueAtTime(isHeavyEntry ? 260 : 420, t0 + (isHeavyEntry ? 0.34 : 0.20));
    bp.Q.value = 1.1;

    const g = ctx.createGain();
    const dur = isHeavyEntry ? 0.38 : 0.22;
    const peak = Math.min(0.45, (isHeavyEntry ? 0.32 : 0.17) * strength);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + 0.022);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    src.connect(bp);
    bp.connect(g);
    g.connect(pan);
    src.start(t0, nextRand() * Math.max(0.1, buffers.waterCascadeA.duration - 0.5), dur + 0.04);

    // 2. Crisp rising Minnaert water-droplet plops
    const dropCount = isHeavyEntry ? 4 : 2;
    for (let i = 0; i < dropCount; i++) {
      const dtOff = 0.025 + i * (0.042 + nextRand() * 0.035);
      const f0 = 540 + nextRand() * 680;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f0, t0 + dtOff);
      osc.frequency.exponentialRampToValueAtTime(f0 * (1.55 + nextRand() * 0.35), t0 + dtOff + 0.055);
      const dg = ctx.createGain();
      dg.gain.setValueAtTime(0.0001, t0 + dtOff);
      dg.gain.linearRampToValueAtTime(0.038 * strength, t0 + dtOff + 0.008);
      dg.gain.exponentialRampToValueAtTime(0.0001, t0 + dtOff + 0.068);
      osc.connect(dg);
      dg.connect(pan);
      osc.start(t0 + dtOff);
      osc.stop(t0 + dtOff + 0.08);
    }
  }

  function updateWaterWading(water: FirstPersonWaterState, time: number, dt: number): void {
    if (!started || !ctx || ctx.state !== 'running' || muted) return;
    const now = ctx.currentTime;
    // Smoothly muffle all world audio into deep aquatic warmth when eyes go underwater!
    if (underwaterLP) {
      const subT = Math.max(0, Math.min(1, (water.eyeSubmerge + 0.015) / 0.065));
      const cutoff = 18000 * Math.pow(420 / 18000, subT);
      underwaterLP.frequency.setTargetAtTime(cutoff, now, 0.06);
    }
    if (!water.inWater) {
      wadeStepDist = 0;
      return;
    }
    if (water.splashImpulse > 0.18) {
      triggerWadeSplash(water.splashImpulse, true);
      nextWadeSplash = time + 0.24;
      wadeStepDist = 0;
      return;
    }
    const safeDt = Math.min(0.05, Math.max(0, dt));
    if (water.speed > 0.18) {
      wadeStepDist += water.speed * safeDt;
      if (wadeStepDist >= 0.42 && time >= nextWadeSplash) {
        wadeStepDist = 0;
        nextWadeSplash = time + 0.24 + nextRand() * 0.08;
        const depthBoost = 0.55 + 0.45 * Math.min(1, water.wadeDepth / 0.35);
        const speedBoost = Math.min(1.2, water.speed / 1.1);
        triggerWadeSplash(depthBoost * speedBoost, false);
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
    rustleBank = null;
    foliageBus = null;
    trainBus = null;
    locoSpatial = null;
    locoIn = null;
    tunnelClackBus = null;
    rollSpatial = null;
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
    updateWaterWading,
    dispose,
  };
}
