/**
 * 100% Procedural Cozy Ambient Music Engine (Web Audio API — zero external audio files!).
 *
 * Tuned quietly behind the 3D nature & steam soundscape so river, birds, wind & steam always lead:
 *
 * 1. Pastoral Countryside Score (`classic` / `modern` — D Major, ~68 BPM 6/8 rubato):
 *    - Soft Felt Upright Piano, gentle Solo Violin with breathing rests, and Warm Cello Anchor.
 *
 * 2. Whisper-Soft Ambient Train Score (`train` — A Major, ultra-sparse ~5.6 s phrasing):
 *    - Distant Felt Upright Piano: 2-3 slow, long-ringing warm notes per phrase separated by
 *      generous 5-11 second stretches of pure uninterrupted nature & steam silence.
 *    - Faint Twilight Celesta Chime: an occasional single soft reverberated bell note in A Major,
 *      harmonically aligned with the locomotive's A-major brass whistle (440/554/659 Hz).
 */

import {
  float32ToMonoAudioBuffer,
  float32ToStereoAudioBuffer,
  getPrebakedAudioAsync,
} from './audioPrebake';
import { createAudioContext, fadeParam } from './audioContext';
import type { PrebakedAudioRaw } from './audioSynth';
import type { SceneVariant } from './params';

export interface CozyMusicSystem {
  prepare: (existingCtx?: AudioContext) => Promise<void>;
  start: (existingCtx?: AudioContext) => Promise<void>;
  toggleMute: () => boolean;
  isMuted: () => boolean;
  isStarted: () => boolean;
  /** Call every animation frame to schedule upcoming piano, violin, and cello notes sample-accurately. */
  update: () => void;
  dispose: () => void;
}

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function makeRng(seedInit: number) {
  let s = seedInit | 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) | 0;
    return (s >>> 0) / 4294967296;
  };
}

interface ChordDef {
  root: number;       // Cello bass MIDI
  piano: number[];    // Warm open-voiced felt piano chord notes
  melodyPool: number[]; // Lyrical D-major / pastoral violin target notes
}

// Two 4-bar pastoral progressions in D Major (warm, nostalgic, sunlit countryside feel)
const PROGRESSION: ChordDef[] = [
  // Section A: Sunlit Shire-like warmth (Dmaj9 -> Bm11 -> Gmaj9 -> A6sus4)
  { root: 50, piano: [50, 57, 61, 64, 66], melodyPool: [69, 73, 74, 76, 78, 81] }, // Dmaj9
  { root: 47, piano: [47, 54, 57, 62, 64], melodyPool: [69, 71, 74, 76, 78] },     // Bm11
  { root: 43, piano: [43, 50, 54, 59, 62], melodyPool: [67, 71, 74, 76, 78] },     // Gmaj9
  { root: 45, piano: [45, 52, 57, 61, 64], melodyPool: [69, 73, 74, 76] },         // A6/9
  // Section B: Tender reflective lift (Em9 -> D/F# -> Gmaj7 -> Asus4 -> A)
  { root: 40, piano: [40, 47, 55, 59, 62], melodyPool: [67, 71, 74, 76, 79] },     // Em9
  { root: 42, piano: [42, 50, 57, 62, 66], melodyPool: [69, 74, 76, 78] },         // D/F#
  { root: 43, piano: [43, 50, 59, 62, 66], melodyPool: [71, 74, 76, 78, 81] },     // Gmaj7
  { root: 45, piano: [45, 52, 57, 62, 64], melodyPool: [69, 73, 74, 76] },         // Asus4
];

// Gentle, lyrical 6/8 pastoral violin phrase templates (beat offsets in 0..6, durations, scale degree step)
const VIOLIN_PHRASES: Array<Array<{ beat: number; dur: number; step: number; vel: number }>> = [
  [
    { beat: 0.5, dur: 2.2, step: 2, vel: 0.68 },
    { beat: 2.8, dur: 1.4, step: 3, vel: 0.78 },
    { beat: 4.3, dur: 2.1, step: 1, vel: 0.62 },
  ],
  [
    { beat: 0.0, dur: 1.8, step: 1, vel: 0.64 },
    { beat: 1.9, dur: 1.2, step: 2, vel: 0.72 },
    { beat: 3.2, dur: 2.8, step: 4, vel: 0.80 },
  ],
  [
    { beat: 1.0, dur: 2.4, step: 3, vel: 0.72 },
    { beat: 3.5, dur: 2.6, step: 0, vel: 0.58 },
  ],
  [
    { beat: 0.5, dur: 1.5, step: 0, vel: 0.60 },
    { beat: 2.1, dur: 1.5, step: 2, vel: 0.72 },
    { beat: 3.7, dur: 2.3, step: 3, vel: 0.66 },
  ],
];

// ---------------------------------------------------------------------------
// Train Scene — Whisper-Soft Ultra-Sparse Ambient Felt Piano & Faint Chimes (A Major)
// Generous silent breathing bars so the river, birds, breeze & soft steam always lead.
// ---------------------------------------------------------------------------
interface AmbientPhrase {
  /** null = pure nature silence bar (let waterfalls, birds & steam breathe uninterrupted!) */
  notes: Array<{ beat: number; dur: number; midi: number; vel: number }> | null;
  /** Optional single faint distant celesta chime drifting in reverb */
  chime?: { beat: number; midi: number; vel: number };
}

// 12-bar meditative A-major cycle (~67 seconds total; 5 full silent bars + 7 ultra-sparse drifting bars)
const TRAIN_AMBIENT_CYCLE: AmbientPhrase[] = [
  // 0: Warm open A-major fifth + major 9th drifting gently out of silence
  {
    notes: [
      { beat: 0.2, dur: 3.6, midi: 57, vel: 0.34 }, // A3
      { beat: 1.4, dur: 3.4, midi: 64, vel: 0.32 }, // E4
      { beat: 2.5, dur: 3.2, midi: 71, vel: 0.28 }, // B4
    ],
  },
  // 1: Pure nature silence — let the river, birds & steam breathe
  { notes: null },
  // 2: Soft F#m9 sigh
  {
    notes: [
      { beat: 0.3, dur: 3.6, midi: 54, vel: 0.30 }, // F#3
      { beat: 1.7, dur: 3.4, midi: 61, vel: 0.30 }, // C#4
      { beat: 2.8, dur: 3.0, midi: 68, vel: 0.26 }, // G#4
    ],
    chime: { beat: 3.1, midi: 81, vel: 0.26 }, // single faint A5 bell
  },
  // 3: Tender Dmaj9 resonance
  {
    notes: [
      { beat: 0.4, dur: 3.8, midi: 50, vel: 0.32 }, // D3
      { beat: 1.8, dur: 3.4, midi: 61, vel: 0.28 }, // C#4
      { beat: 2.9, dur: 3.2, midi: 66, vel: 0.26 }, // F#4
    ],
  },
  // 4: Pure nature silence
  { notes: null },
  // 5: Pure nature silence (long open 11-second nature window!)
  { notes: null },
  // 6: Gentle C#m7 float
  {
    notes: [
      { beat: 0.2, dur: 3.6, midi: 61, vel: 0.30 }, // C#4
      { beat: 1.6, dur: 3.4, midi: 64, vel: 0.28 }, // E4
      { beat: 2.8, dur: 3.2, midi: 71, vel: 0.26 }, // B4
    ],
  },
  // 7: Soft Bm9 resting note
  {
    notes: [
      { beat: 0.5, dur: 3.6, midi: 59, vel: 0.30 }, // B3
      { beat: 2.0, dur: 3.4, midi: 66, vel: 0.26 }, // F#4
    ],
    chime: { beat: 2.6, midi: 85, vel: 0.24 }, // single faint C#6 bell
  },
  // 8: Pure nature silence
  { notes: null },
  // 9: Warm D/E suspension
  {
    notes: [
      { beat: 0.3, dur: 3.8, midi: 52, vel: 0.30 }, // E3
      { beat: 1.5, dur: 3.4, midi: 62, vel: 0.28 }, // D4
      { beat: 2.7, dur: 3.2, midi: 69, vel: 0.28 }, // A4
    ],
  },
  // 10: Quiet Amaj7 home arrival (in harmony with A-major whistle!)
  {
    notes: [
      { beat: 0.2, dur: 4.0, midi: 57, vel: 0.32 }, // A3
      { beat: 1.8, dur: 3.6, midi: 64, vel: 0.28 }, // E4
    ],
    chime: { beat: 2.9, midi: 88, vel: 0.22 }, // faint distant E6 chime
  },
  // 11: Pure nature silence
  { notes: null },
];

export function createCozyMusic(variant: SceneVariant = 'classic'): CozyMusicSystem {
  const isTrainAmbient = variant === 'train';
  let ctx: AudioContext | null = null;
  let ownsCtx = false;
  let musicMaster: GainNode | null = null;
  let dryBus: GainNode | null = null;
  let wetBus: GainNode | null = null;
  let hammerBuf: AudioBuffer | null = null;

  let started = false;
  let muted = false;
  let disposed = false;

  // Lookahead scheduler state
  let nextBarTime = 0;
  let barIndex = 0;
  let lastViolinMidi = 74; // D5
  const rng = makeRng(isTrainAmbient ? 202684 : 202612);

  // Classic/Modern: 68 BPM pastoral 6/8 bar (~4.56 s per 6-beat bar)
  // Train:          slow, spacious ambient phrasing (~5.6 s per 4-beat bar with frequent silent bars)
  const BEAT_SEC = isTrainAmbient ? 1.4 : 0.76;
  const BEATS_PER_BAR = isTrainAmbient ? 4 : 6;
  const BAR_SEC = BEAT_SEC * BEATS_PER_BAR;
  // Tucked gently FAR behind the 3D river, waterfalls, birds & steam so nature always stays front and center!
  const TARGET_GAIN = isTrainAmbient ? 0.15 : 0.20;
  // Music enters softly well after the nature beds have opened
  const ENTRY_DELAY_SEC = isTrainAmbient ? 2.4 : 1.5;
  const ENTRY_SWELL_SEC = 3.8;
  const MUTE_OUT_SEC = 0.3;
  const MUTE_IN_SEC = 0.6;

  let busBuilt = false;
  let startPromise: Promise<void> | null = null;

  function buildBus(audioCtx: AudioContext, raw: PrebakedAudioRaw) {
    hammerBuf = float32ToMonoAudioBuffer(audioCtx, raw.hammerNoise, raw.sampleRate);

    const warmLP = audioCtx.createBiquadFilter();
    warmLP.type = 'lowpass';
    // Soft, muted velvet top roll-off so music blends into valley air and never distracts from nature
    warmLP.frequency.value = isTrainAmbient ? 2800 : 3400;
    warmLP.Q.value = 0.45;

    const comp = audioCtx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 16;
    comp.ratio.value = 3.0;
    comp.attack.value = 0.02;
    comp.release.value = 0.25;

    musicMaster = audioCtx.createGain();
    musicMaster.gain.value = 0; // silent until start()

    // Deeper hall reverb ratio on train ambient so notes feel soft and distant behind the nature bed
    dryBus = audioCtx.createGain();
    dryBus.gain.value = isTrainAmbient ? 0.36 : 0.52;

    wetBus = audioCtx.createGain();
    wetBus.gain.value = isTrainAmbient ? 0.72 : 0.56;

    const reverb = audioCtx.createConvolver();
    reverb.buffer = float32ToStereoAudioBuffer(audioCtx, raw.hallReverbL, raw.hallReverbR, raw.sampleRate);

    dryBus.connect(warmLP);
    wetBus.connect(reverb);
    reverb.connect(warmLP);
    warmLP.connect(musicMaster);
    musicMaster.connect(comp);
    comp.connect(audioCtx.destination);
  }

  /** Plays a single warm, intimate felt-upright piano note with hammer thump & natural harmonic decay. */
  function scheduleFeltPiano(audioCtx: AudioContext, midi: number, tStart: number, dur: number, vel: number) {
    if (!dryBus || !wetBus || !hammerBuf) return;
    const f0 = midiToHz(midi);

    // Slight stereo spread across keyboard (bass gently left, treble gently right)
    const pan = audioCtx.createStereoPanner ? audioCtx.createStereoPanner() : null;
    if (pan) {
      pan.pan.value = Math.max(-0.42, Math.min(0.42, (midi - 62) * 0.025));
    }

    // Dynamic velocity-driven felt low-pass filter (opens softly on strike, mellows as string rings!)
    const lp = audioCtx.createBiquadFilter();
    lp.type = 'lowpass';
    const openHz = Math.min(2600, f0 * (2.6 + vel * 2.4));
    const tailHz = Math.max(260, f0 * 1.45);
    lp.frequency.setValueAtTime(openHz, tStart);
    lp.frequency.exponentialRampToValueAtTime(tailHz, tStart + Math.min(dur, 2.4));
    lp.Q.value = 0.65;

    const env = audioCtx.createGain();
    const peak = 0.145 * vel * (midi < 54 ? 0.92 : 1.0);
    env.gain.setValueAtTime(0.0001, tStart);
    env.gain.linearRampToValueAtTime(peak, tStart + 0.016);
    env.gain.exponentialRampToValueAtTime(peak * 0.42, tStart + Math.min(0.65, dur * 0.4));
    env.gain.exponentialRampToValueAtTime(0.0001, tStart + dur);

    // Partial 1: Fundamental warm triangle-sine blend (two slightly detuned unison strings!)
    const o1 = audioCtx.createOscillator();
    o1.type = 'triangle';
    o1.frequency.setValueAtTime(f0, tStart);

    const o1b = audioCtx.createOscillator();
    o1b.type = 'sine';
    o1b.frequency.setValueAtTime(f0 * 1.0014, tStart); // subtle piano unison chorus warmth!
    const g1b = audioCtx.createGain();
    g1b.gain.value = 0.62;

    // Partial 2: Gentle 2nd harmonic with natural string inharmonicity (dies faster than fundamental!)
    const o2 = audioCtx.createOscillator();
    o2.type = 'sine';
    o2.frequency.setValueAtTime(f0 * 2.0022, tStart);
    const g2 = audioCtx.createGain();
    g2.gain.setValueAtTime(0.24 * vel, tStart);
    g2.gain.exponentialRampToValueAtTime(0.0001, tStart + dur * 0.52);

    // Partial 3: Whisper-soft 3rd harmonic sparkle on strike
    const o3 = audioCtx.createOscillator();
    o3.type = 'sine';
    o3.frequency.setValueAtTime(f0 * 3.0045, tStart);
    const g3 = audioCtx.createGain();
    g3.gain.setValueAtTime(0.075 * vel, tStart);
    g3.gain.exponentialRampToValueAtTime(0.0001, tStart + dur * 0.24);

    // Soft felt hammer thump right at note onset
    const hammer = audioCtx.createBufferSource();
    hammer.buffer = hammerBuf;
    const hGain = audioCtx.createGain();
    hGain.gain.value = 0.08 * vel;

    o1.connect(lp);
    o1b.connect(g1b); g1b.connect(lp);
    o2.connect(g2); g2.connect(lp);
    o3.connect(g3); g3.connect(lp);
    hammer.connect(hGain); hGain.connect(lp);

    lp.connect(env);
    if (pan) {
      env.connect(pan);
      pan.connect(dryBus);
      pan.connect(wetBus);
    } else {
      env.connect(dryBus);
      env.connect(wetBus);
    }

    const stopAt = tStart + dur + 0.08;
    o1.start(tStart); o1.stop(stopAt);
    o1b.start(tStart); o1b.stop(stopAt);
    o2.start(tStart); o2.stop(tStart + dur * 0.56);
    o3.start(tStart); o3.stop(tStart + dur * 0.28);
    hammer.start(tStart);
  }

  /** Plays a warm, expressive solo violin note with wooden-body formants, bow swell & delayed vibrato! */
  function scheduleSoloViolin(
    audioCtx: AudioContext,
    midi: number,
    prevMidi: number | null,
    tStart: number,
    dur: number,
    vel: number
  ) {
    if (!dryBus || !wetBus) return;
    const fTarget = midiToHz(midi);
    const fStart = prevMidi !== null && Math.abs(midi - prevMidi) <= 4
      ? midiToHz(prevMidi) * 0.35 + fTarget * 0.65
      : fTarget * 0.992;

    const pan = audioCtx.createStereoPanner ? audioCtx.createStereoPanner() : null;
    if (pan) pan.pan.value = 0.22; // Solo violin gently right-of-center like a small cozy chamber room

    // Dual slightly detuned bowed sawtooth strings
    const s1 = audioCtx.createOscillator();
    s1.type = 'sawtooth';
    s1.frequency.setValueAtTime(fStart, tStart);
    s1.frequency.exponentialRampToValueAtTime(fTarget, tStart + 0.09);

    const s2 = audioCtx.createOscillator();
    s2.type = 'sawtooth';
    s2.frequency.setValueAtTime(fStart * 1.0022, tStart);
    s2.frequency.exponentialRampToValueAtTime(fTarget * 1.0022, tStart + 0.09);

    // Delayed natural human violin vibrato (~5.1 Hz blooming gently after 0.32 s!)
    const vib = audioCtx.createOscillator();
    vib.type = 'sine';
    vib.frequency.value = 4.9 + rng() * 0.5;
    const vibDepth = audioCtx.createGain();
    vibDepth.gain.setValueAtTime(0.0001, tStart);
    vibDepth.gain.setValueAtTime(0.0001, tStart + 0.28);
    vibDepth.gain.linearRampToValueAtTime(
      fTarget * 0.0058,
      Math.max(tStart + 0.36, tStart + Math.min(dur * 0.65, 0.85))
    );
    vib.connect(vibDepth);
    vibDepth.connect(s1.frequency);
    vibDepth.connect(s2.frequency);

    // Dual acoustic wooden violin-body formants (eliminates harsh electronic sawtooth buzz!)
    const body1 = audioCtx.createBiquadFilter();
    body1.type = 'bandpass';
    body1.frequency.value = 470;
    body1.Q.value = 1.6;

    const body2 = audioCtx.createBiquadFilter();
    body2.type = 'bandpass';
    body2.frequency.value = 1180;
    body2.Q.value = 1.9;

    const bodyLP = audioCtx.createBiquadFilter();
    bodyLP.type = 'lowpass';
    bodyLP.frequency.setValueAtTime(1650 + vel * 650, tStart);
    bodyLP.Q.value = 0.6;

    // Expressive slow bow-swell envelope
    const env = audioCtx.createGain();
    const att = Math.min(0.55, dur * 0.32);
    const rel = Math.min(0.85, dur * 0.38);
    const peak = 0.088 * vel;
    env.gain.setValueAtTime(0.0001, tStart);
    env.gain.linearRampToValueAtTime(peak, tStart + att);
    env.gain.setValueAtTime(peak * 0.88, Math.max(tStart + att + 0.02, tStart + dur - rel));
    env.gain.exponentialRampToValueAtTime(0.0001, tStart + dur);

    const mixIn = audioCtx.createGain();
    mixIn.gain.value = 0.5;
    s1.connect(mixIn);
    s2.connect(mixIn);

    mixIn.connect(body1);
    mixIn.connect(body2);
    body1.connect(bodyLP);
    body2.connect(bodyLP);
    bodyLP.connect(env);

    // Send slightly more violin into the lush warm hall reverb for singing lyricism
    const vWet = audioCtx.createGain();
    vWet.gain.value = 1.35;
    if (pan) {
      env.connect(pan);
      pan.connect(dryBus);
      pan.connect(vWet);
      vWet.connect(wetBus);
    } else {
      env.connect(dryBus);
      env.connect(vWet);
      vWet.connect(wetBus);
    }

    const stopAt = tStart + dur + 0.12;
    s1.start(tStart); s1.stop(stopAt);
    s2.start(tStart); s2.stop(stopAt);
    vib.start(tStart); vib.stop(stopAt);
  }

  /** Plays a soft, velvety bowed cello root anchor on bar downbeats. */
  function scheduleWarmCello(audioCtx: AudioContext, midi: number, tStart: number, dur: number) {
    if (!dryBus || !wetBus) return;
    const f0 = midiToHz(midi - 12); // rich low cello register (D2–B2)

    const osc = audioCtx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(f0, tStart);

    const sub = audioCtx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(f0, tStart);

    const lp = audioCtx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 280;
    lp.Q.value = 0.7;

    const env = audioCtx.createGain();
    env.gain.setValueAtTime(0.0001, tStart);
    env.gain.linearRampToValueAtTime(0.055, tStart + 0.95);
    env.gain.setValueAtTime(0.048, tStart + dur - 1.0);
    env.gain.exponentialRampToValueAtTime(0.0001, tStart + dur);

    const sawG = audioCtx.createGain();
    sawG.gain.value = 0.45;
    osc.connect(sawG); sawG.connect(lp);
    sub.connect(lp);
    lp.connect(env);
    env.connect(dryBus);
    env.connect(wetBus);

    const stopAt = tStart + dur + 0.12;
    osc.start(tStart); osc.stop(stopAt);
    sub.start(tStart); sub.stop(stopAt);
  }

  /** Plays a single faint, reverberant celesta bell chime floating softly behind nature. */
  function scheduleCelesta(
    audioCtx: AudioContext,
    midi: number,
    tStart: number,
    dur: number,
    vel: number,
    panVal: number
  ) {
    if (!dryBus || !wetBus || !hammerBuf) return;
    const f0 = midiToHz(midi);

    const pan = audioCtx.createStereoPanner ? audioCtx.createStereoPanner() : null;
    if (pan) pan.pan.value = Math.max(-0.45, Math.min(0.45, panVal));

    const o1 = audioCtx.createOscillator();
    o1.type = 'sine';
    o1.frequency.setValueAtTime(f0, tStart);

    const o2 = audioCtx.createOscillator();
    o2.type = 'sine';
    o2.frequency.setValueAtTime(f0 * 2.001, tStart);
    const g2 = audioCtx.createGain();
    g2.gain.setValueAtTime(0.16 * vel, tStart);
    g2.gain.exponentialRampToValueAtTime(0.0001, tStart + dur * 0.40);

    const env = audioCtx.createGain();
    const peak = 0.055 * vel;
    env.gain.setValueAtTime(0.0001, tStart);
    env.gain.linearRampToValueAtTime(peak, tStart + 0.012);
    env.gain.exponentialRampToValueAtTime(peak * 0.36, tStart + Math.min(0.45, dur * 0.28));
    env.gain.exponentialRampToValueAtTime(0.0001, tStart + dur);

    o1.connect(env);
    o2.connect(g2); g2.connect(env);

    // Mostly wet reverb so the chime sounds distant and dreamlike, never sharp!
    const cDry = audioCtx.createGain();
    cDry.gain.value = 0.42;
    const cWet = audioCtx.createGain();
    cWet.gain.value = 1.85;
    if (pan) {
      env.connect(pan);
      pan.connect(cDry); cDry.connect(dryBus);
      pan.connect(cWet); cWet.connect(wetBus);
    } else {
      env.connect(cDry); cDry.connect(dryBus);
      env.connect(cWet); cWet.connect(wetBus);
    }

    const stopAt = tStart + dur + 0.08;
    o1.start(tStart); o1.stop(stopAt);
    o2.start(tStart); o2.stop(tStart + dur * 0.44);
  }

  /** Schedules one slow, ultra-sparse ambient bar for `?scene=train` (mostly silence + drifting felt piano). */
  function scheduleTrainAmbientBar(audioCtx: AudioContext, tBar: number, idx: number) {
    const phrase = TRAIN_AMBIENT_CYCLE[idx % TRAIN_AMBIENT_CYCLE.length];
    if (!phrase.notes) return; // Pure open nature & steam silence!

    const nowGuard = audioCtx.currentTime + 0.01;
    // Occasionally skip an extra bar on later cycles so the ambient flow stays organic and never loops stiffly
    if (idx >= TRAIN_AMBIENT_CYCLE.length && rng() < 0.22) return;

    for (let i = 0; i < phrase.notes.length; i++) {
      const n = phrase.notes[i];
      // Sometimes let the final note dissolve into silence for extra breathing room
      if (i === phrase.notes.length - 1 && rng() < 0.25) continue;
      const rubato = (rng() - 0.5) * 0.14;
      const tNote = Math.max(nowGuard, tBar + n.beat * BEAT_SEC + rubato);
      scheduleFeltPiano(
        audioCtx,
        n.midi,
        tNote,
        n.dur * BEAT_SEC,
        n.vel * (0.85 + rng() * 0.24)
      );
    }

    if (phrase.chime && rng() < 0.72) {
      const c = phrase.chime;
      const tChime = Math.max(nowGuard, tBar + c.beat * BEAT_SEC + (rng() - 0.5) * 0.12);
      scheduleCelesta(
        audioCtx,
        c.midi,
        tChime,
        BEAT_SEC * 2.8,
        c.vel * (0.85 + rng() * 0.22),
        (rng() - 0.5) * 0.55
      );
    }
  }

  /** Schedules one full 6-beat pastoral bar (felt piano arpeggio + cello anchor + lyrical violin phrases). */
  function scheduleBar(audioCtx: AudioContext, tBar: number, idx: number) {
    const chord = PROGRESSION[idx % PROGRESSION.length];

    // 1. Soft warm cello downbeat anchor (plays 3 out of 4 bars so harmony breathes)
    if (idx % 4 !== 2) {
      scheduleWarmCello(audioCtx, chord.root, tBar + 0.04, BAR_SEC * 0.96);
    }

    // 2. Gentle felt upright piano broken waltz/pastoral accompaniment with subtle human rubato
    const p = chord.piano;
    const pattern: Array<[number, number, number, number]> = [
      // [beatOffset, noteIdx, durBeats, vel]
      [0.00, 0, 3.8, 0.74],
      [0.98, 1, 3.0, 0.56],
      [1.98, 2, 2.8, 0.62],
      [3.02, 3, 2.9, 0.58],
      [4.04, 2, 2.4, 0.50],
      [5.02, 4, 2.5, 0.54],
    ];
    for (let i = 0; i < pattern.length; i++) {
      const [beatOff, nIdx, durB, baseVel] = pattern[i];
      // Occasional tender sparse bar drops the 5th note so piano breathes naturally
      if (i === 4 && rng() < 0.35) continue;
      const rubato = (rng() - 0.5) * 0.035;
      const tNote = tBar + beatOff * BEAT_SEC + rubato;
      const midi = p[nIdx % p.length];
      const vel = baseVel * (0.86 + rng() * 0.24);
      scheduleFeltPiano(audioCtx, midi, Math.max(audioCtx.currentTime + 0.01, tNote), durB * BEAT_SEC, vel);
    }
    // Delicate upper piano sparkle grace note on alternate bars
    if (idx % 2 === 1 && rng() < 0.72) {
      const topNote = chord.melodyPool[Math.floor(rng() * chord.melodyPool.length)];
      scheduleFeltPiano(
        audioCtx,
        topNote,
        tBar + (2.5 + rng() * 1.5) * BEAT_SEC,
        2.6 * BEAT_SEC,
        0.46 + rng() * 0.14
      );
    }

    // 3. Lyrical Solo Violin enters gently on ~60% of bars with natural 1–2 bar breathing silences!
    const playViolin = idx >= 1 && (idx % 4 === 1 || idx % 4 === 2 || (idx % 4 === 3 && rng() < 0.55));
    if (playViolin) {
      const phrase = VIOLIN_PHRASES[(idx + Math.floor(rng() * 2)) % VIOLIN_PHRASES.length];
      let prevN: number | null = null;
      for (let k = 0; k < phrase.length; k++) {
        const note = phrase[k];
        const pool = chord.melodyPool;
        // Pick smooth stepwise melodic target closest to previous violin note
        let chosen = pool[note.step % pool.length];
        if (k === 0 && Math.abs(chosen - lastViolinMidi) > 7) {
          chosen = pool.reduce((best, cand) =>
            Math.abs(cand - lastViolinMidi) < Math.abs(best - lastViolinMidi) ? cand : best
          , pool[0]);
        }
        const tNote = tBar + note.beat * BEAT_SEC + (rng() - 0.5) * 0.04;
        scheduleSoloViolin(
          audioCtx,
          chosen,
          prevN,
          Math.max(audioCtx.currentTime + 0.02, tNote),
          note.dur * BEAT_SEC,
          note.vel * (0.88 + rng() * 0.20)
        );
        prevN = chosen;
        lastViolinMidi = chosen;
      }
    }
  }

  let preparePromise: Promise<void> | null = null;

  async function prepare(existingCtx?: AudioContext): Promise<void> {
    if (disposed || busBuilt) return;
    if (preparePromise) return preparePromise;
    preparePromise = (async () => {
      if (!ctx) {
        if (existingCtx) {
          ctx = existingCtx;
          ownsCtx = false;
        } else {
          ctx = createAudioContext();
          if (!ctx) return;
          ownsCtx = true;
          if (ctx.state === 'running') {
            try { await ctx.suspend(); } catch { /* ignore */ }
          }
        }
      }
      const raw = await getPrebakedAudioAsync();
      if (disposed || !ctx || busBuilt) return;
      busBuilt = true;
      buildBus(ctx, raw);
    })();
    try {
      await preparePromise;
    } finally {
      preparePromise = null;
    }
  }

  async function start(existingCtx?: AudioContext): Promise<void> {
    if (disposed) return;
    if (startPromise) return startPromise;

    if (!ctx) {
      if (existingCtx) {
        ctx = existingCtx;
        ownsCtx = false;
      } else {
        ctx = createAudioContext();
        if (!ctx) return;
        ownsCtx = true;
      }
    }
    const resumeP = ctx.state === 'suspended' ? ctx.resume() : Promise.resolve();

    startPromise = (async () => {
      if (!busBuilt) {
        const raw = await getPrebakedAudioAsync();
        await resumeP;
        if (disposed || !ctx) return;
        if (!busBuilt) {
          busBuilt = true;
          buildBus(ctx, raw);
        }
      } else {
        await resumeP;
      }
      if (disposed || !ctx) return;
      // First bar lands as the swell begins, so the phrase opens instead of being cut in mid-way.
      nextBarTime = ctx.currentTime + ENTRY_DELAY_SEC;
      started = true;
      if (!muted && musicMaster) fadeParam(ctx, musicMaster.gain, TARGET_GAIN, ENTRY_SWELL_SEC, ENTRY_DELAY_SEC);
    })();

    try {
      await startPromise;
    } finally {
      startPromise = null;
    }
  }

  function toggleMute(): boolean {
    muted = !muted;
    if (ctx && musicMaster) {
      fadeParam(ctx, musicMaster.gain, muted ? 0 : TARGET_GAIN, muted ? MUTE_OUT_SEC : MUTE_IN_SEC);
    }
    return muted;
  }

  function update(): void {
    if (!started || !ctx || ctx.state !== 'running' || muted) return;
    const lookahead = ctx.currentTime + 1.4;
    if (nextBarTime < ctx.currentTime - 0.15) {
      nextBarTime = ctx.currentTime + 0.15;
    }
    while (nextBarTime < lookahead) {
      if (isTrainAmbient) {
        scheduleTrainAmbientBar(ctx, nextBarTime, barIndex);
      } else {
        scheduleBar(ctx, nextBarTime, barIndex);
      }
      nextBarTime += BAR_SEC;
      barIndex++;
    }
  }

  function dispose(): void {
    disposed = true;
    if (ownsCtx && ctx) {
      void ctx.close();
    }
    ctx = null;
  }

  return {
    prepare,
    start,
    toggleMute,
    isMuted: () => muted,
    isStarted: () => started,
    update,
    dispose,
  };
}
