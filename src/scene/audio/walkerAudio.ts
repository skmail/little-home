// First-person walker foliage brush rustles and water wading/submersion audio.
import {
  FOLIAGE_SWINGS,
  clearSwingSum,
  emptyFamilySwings,
  type FamilySwings,
  type FoliageSwingSum,
} from '../../foliageSprings';
import { FOLIAGE_FAMILIES, type FoliageFamily, type FoliagePhase } from '../foliageFoley';
import type { FirstPersonWaterState } from '../../firstPerson';

const RUSTLE_GAIN: Record<FoliageFamily, number> = { grass: 0.04, fern: 0.05, bush: 0.05, broadleaf: 0.06, spruce: 0.05 };
const RUSTLE_GAP: Record<FoliageFamily, number> = { grass: 0.24, fern: 0.28, bush: 0.26, broadleaf: 0.3, spruce: 0.28 };
const RUSTLE_REF_SPEED = 3.8;
const RUSTLE_MAX_VOICES = 12;
const RUSTLE_PUSH_TRAVEL = 0.45;
const RUSTLE_BACK_TRAVEL = 0.3;

export interface WalkerAudioHost {
  getCtx: () => AudioContext | null;
  isStarted: () => boolean;
  isMuted: () => boolean;
  getFoliageBus: () => GainNode | null;
  getRustleBank: () => Record<FoliageFamily, Record<FoliagePhase, AudioBuffer[]>> | null;
  getWaterCascadeBuf: () => AudioBuffer | null;
  getUnderwaterLP: () => BiquadFilterNode | null;
  getNextRand: () => number;
}

export function createWalkerAudio(host: WalkerAudioHost) {
  const nextRand = () => host.getNextRand();
  const rustleNext = Object.fromEntries(FOLIAGE_FAMILIES.map((f) => [f, [0, 0]])) as Record<FoliageFamily, [number, number]>;
  const rustleLast = Object.fromEntries(FOLIAGE_FAMILIES.map((f) => [f, -1])) as Record<FoliageFamily, number>;
  const rustlePending = Object.fromEntries(FOLIAGE_FAMILIES.map((f) => [f, emptyFamilySwings()])) as Record<
    FoliageFamily,
    FamilySwings
  >;
  let rustleVoices = 0;
  let panSideToggle = 1;
  let wadeStepDist = 0;
  let nextWadeSplash = 0;

  /**
   * Starts one rustle voice: a random variant (never the last one twice), pitched ±7 % for leaf size.
   * `at` places it at the plant with an HRTF panner that glides the way the leaves travel, so the
   * swish moves past the listener as the plant gives way; null plays it into `dest` as it is (grove chain).
   */
  function playRustle(fam: FoliageFamily, phase: FoliagePhase, gain: number, dest: AudioNode, at: FoliageSwingSum | null): void {
    const ctx = host.getCtx();
    const rustleBank = host.getRustleBank();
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
    const ctx = host.getCtx();
    const foliageBus = host.getFoliageBus();
    const rustleBank = host.getRustleBank();
    const live = host.isStarted() && ctx && ctx.state === 'running' && !host.isMuted() && foliageBus && rustleBank;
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
        playRustle(fam, ph, RUSTLE_GAIN[fam] * level, host.getFoliageBus()!, p);
        rustleNext[fam][side] = time + RUSTLE_GAP[fam] * (0.85 + 0.3 * nextRand());
        clearSwingSum(pend.push[side]);
        clearSwingSum(pend.back[side]);
      }
    }
  }

  /** Synthesizes a tactile wading slosh + Minnaert water-droplet splash when stepping/landing in water. */
  function triggerWadeSplash(strength: number, isHeavyEntry: boolean): void {
    const ctx = host.getCtx();
    const foliageBus = host.getFoliageBus();
    const waterBuf = host.getWaterCascadeBuf();
    if (!ctx || !foliageBus || !waterBuf) return;
    const t0 = ctx.currentTime;
    panSideToggle = -panSideToggle;
    const pan = ctx.createStereoPanner();
    pan.pan.value = isHeavyEntry ? 0 : panSideToggle * (0.14 + nextRand() * 0.20);
    pan.connect(foliageBus);

    // 1. Filtered liquid slosh burst from existing prebaked cascade buffer
    const src = ctx.createBufferSource();
    src.buffer = waterBuf;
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
    src.start(t0, nextRand() * Math.max(0.1, host.getWaterCascadeBuf()!.duration - 0.5), dur + 0.04);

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
    const ctx = host.getCtx();
    const underwaterLP = host.getUnderwaterLP();
    if (!host.isStarted() || !ctx || ctx.state !== 'running' || host.isMuted()) return;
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

  return {
    playRustle,
    updateFoliageBrush,
    updateWaterWading,
  };
}
