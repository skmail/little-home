// Steam train spatial audio subsystem: chuffs, wheel clacks, rolling deck beds, tunnel resonance, whistle & brakes.
import * as THREE from 'three';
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
} from '../trainFoley';
import { TRACK_DECK } from '../trainTrack';
import { TRAIN_EVENT, TRAIN_EVENT_STRIDE, TRAIN_SOUND } from '../trainSoundEvents';
import { float32ToMonoAudioBuffer } from '../audioPrebake';
import type { SpatialSource } from '../audio';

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


export interface TrainAudioHost {
  getCtx: () => AudioContext | null;
  isDisposed: () => boolean;
  isWalker: () => boolean;
  getDryBus: () => GainNode | null;
  getWetBus: () => GainNode | null;
  getMasterGain: () => GainNode | null;
  getCamPos: () => THREE.Vector3;
  getNextRand: () => number;
  makeSpatialSource: (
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
  ) => SpatialSource;
  pushRunningNode: (node: AudioScheduledSourceNode) => void;
  getRefDistanceScale: () => number;
}

export function createTrainAudio(host: TrainAudioHost) {
  const nextRand = () => host.getNextRand();
  const makeSpatialSource = host.makeSpatialSource;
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
  function buildTrainAudio(audioCtx: AudioContext): void {
    trainBus = audioCtx.createGain();
    const dry = audioCtx.createGain();
    dry.gain.value = 0.9;
    const wet = audioCtx.createGain();
    wet.gain.value = 0.22;
    trainBus.connect(dry);
    dry.connect(host.getDryBus()!);
    trainBus.connect(wet);
    wet.connect(host.getWetBus()!);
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
    locoTunnelWet.connect(host.getWetBus()!);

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
    rollTunnelWet.connect(host.getWetBus()!);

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
    clackTunnelWet.connect(host.getWetBus()!);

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
      baking = !host.isDisposed() && job < jobs.length;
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
      whistleWorker = new Worker(new URL('../trainWhistleWorker.ts', import.meta.url), { type: 'module' });
    } catch {
      whistleWorker = null;
    }
    if (whistleWorker) {
      const w = whistleWorker;
      const fallBack = () => {
        w.terminate();
        if (!host.isDisposed()) whistleOnMain();
      };
      w.onmessage = (e: MessageEvent<{ variant: number; samples: Float32Array }>) => {
        if (host.isDisposed()) {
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
    if (!host.getCtx() || !trainBus || !locoSpatial || !locoIn || !tunnelClackBus) return;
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
      const d = Math.hypot(x - host.getCamPos().x, y - host.getCamPos().y, z - host.getCamPos().z);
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
      trainAt[3] = Math.hypot(trainAt[0] - host.getCamPos().x, trainAt[1] - host.getCamPos().y, trainAt[2] - host.getCamPos().z);
      lastSqueak = pickVariant(squeakBank.length, lastSqueak);
      playTrainVoice(squeakBank[lastSqueak], SQUEAK_GAIN * (0.6 + 0.4 * sq), now + trainAt[3] * SOUND_SEC_PER_UNIT, trainBus, trainAt, false);
      nextSqueakAt = time + (-Math.log(1 - nextRand()) + 0.25) / (SQUEAK_RATE * sq);
    }
  }
  /** Starts the bed loops once baked; then moves the rolling source to the part of the train
   *  nearest the listener and mixes the deck loops by what carries the rails there. */
  function updateTrainBeds(now: number): void {
    if (!host.getCtx() || !rollSpatial || !locoIn) return;
    if (!trainBedsStarted) {
      if (!hissBed || rollBeds.some((b) => !b)) return;
      trainBedsStarted = true;
      const loop = (buf: AudioBuffer, dest: AudioNode, gain: number) => {
        const src = host.getCtx()!.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        const g = host.getCtx()!.createGain();
        g.gain.value = gain;
        src.connect(g);
        g.connect(dest);
        src.start(now, nextRand() * buf.duration);
        host.pushRunningNode(src);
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
      const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((host.getCamPos().x - ax) * dx + (host.getCamPos().y - ay) * dy + (host.getCamPos().z - az) * dz) / len2)) : 0;
      const px = ax + dx * t - host.getCamPos().x, py = ay + dy * t - host.getCamPos().y, pz = az + dz * t - host.getCamPos().z;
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
    const audioCtx = host.getCtx()!;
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
      if (!host.isWalker()) {
        const close = Math.max(0, Math.min(1, (6.0 - at[3]) / 4.8));
        g.gain.value = gain * (1 - close * close * (3 - 2 * close) * 0.66);
      }
      panner = audioCtx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = 3.0 * host.getRefDistanceScale();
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

  return {
    build: buildTrainAudio,
    drain: drainTrain,
    updateBeds: updateTrainBeds,
    hasBeds: () => trainBedsStarted,
  };
}
