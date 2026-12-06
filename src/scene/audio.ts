import * as THREE from 'three';
import { createTrainAudio } from './audio/trainAudio';
import { createWalkerAudio } from './audio/walkerAudio';
import { createVillageVoices } from './audio/villageVoices';
import { LAYOUT } from './layout';
import type { ControlMode, SceneVariant } from './params';
import { WIND_UNIFORMS } from './wind';
import type { FirstPersonWaterState } from '../firstPerson';
import { FOLIAGE_FAMILIES, FOLIAGE_VARIANTS, renderFoliageEvent, type FoliageFamily, type FoliagePhase } from './foliageFoley';
import { TRAIN_SOUND } from './trainSoundEvents';
import type { FoleyJob } from './foleyWorker';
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

export interface SpatialSource {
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
  let trainAudio: ReturnType<typeof createTrainAudio> | null = null;
  let walkerAudio: ReturnType<typeof createWalkerAudio> | null = null;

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
  const { triggerWheelPulse, triggerHearthCrackle, triggerSheepBell, triggerSheepBleat, triggerBirdSong } = createVillageVoices(nextRand);
  let buffers: AcousticBuffers | null = null;
  let underwaterLP: BiquadFilterNode | null = null;
  let graphBuilt = false;
  let startPromise: Promise<void> | null = null;
  walkerAudio = createWalkerAudio({
    getCtx: () => ctx,
    isStarted: () => started,
    isMuted: () => muted,
    getFoliageBus: () => foliageBus,
    getRustleBank: () => rustleBank,
    getWaterCascadeBuf: () => buffers?.waterCascadeA ?? null,
    getUnderwaterLP: () => underwaterLP,
    getNextRand: nextRand,
  });
  trainAudio = createTrainAudio({
    getCtx: () => ctx,
    isDisposed: () => disposed,
    isWalker: () => isWalker,
    getDryBus: () => dryBus,
    getWetBus: () => wetBus,
    getMasterGain: () => masterGain,
    getCamPos: () => camPos,
    getNextRand: nextRand,
    makeSpatialSource,
    pushRunningNode: (n) => runningNodes.push(n),
    getRefDistanceScale: () => REF_DISTANCE_SCALE,
  });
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

    if (variant === 'train' && dryBus && wetBus) trainAudio?.build(audioCtx);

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
    trainAudio?.drain(now, time);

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
        walkerAudio?.playRustle(fam, 'back', 0.03 + 0.06 * peakGust, nearest.spatial.clarityLP, null);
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
    trainAudio = null;
    walkerAudio = null;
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
    updateFoliageBrush: (t: number) => walkerAudio?.updateFoliageBrush(t),
    updateWaterWading: (w: FirstPersonWaterState, t: number, dt: number) => walkerAudio?.updateWaterWading(w, t, dt),
    dispose,
  };
}
