/**
 * Sound events of the steam train, written by its update (steamTrain.ts) and drained by the audio
 * (audio.ts) each frame. Zero allocation: one fixed typed array and a count.
 *
 * Each event carries `ago`: how long before the end of the train's step it happened. The audio
 * schedules it that much earlier on its own clock, so a beat that fell mid-frame plays on time
 * and the chuffs stay even instead of snapping to frame edges.
 */

export const TRAIN_EVENT = {
  /** One exhaust beat at the chimney. `a` = beat number within the wheel turn (0..3). */
  chuff: 0,
  /** One axle over a rail joint, at the joint. `a` = car index. */
  clack: 1,
} as const;

/** Floats per event: kind, ago, x, y, z, a. */
const STRIDE = 6;
const CAP = 48;

export const TRAIN_SOUND = {
  /** The chimney, where the chuffs come from (world). */
  stackX: 0,
  stackY: 0,
  stackZ: 0,
  n: 0,
  ev: new Float32Array(CAP * STRIDE),
};

export function pushTrainEvent(kind: number, ago: number, x: number, y: number, z: number, a: number): void {
  if (TRAIN_SOUND.n >= CAP) return;
  const o = TRAIN_SOUND.n++ * STRIDE;
  const e = TRAIN_SOUND.ev;
  e[o] = kind; e[o + 1] = ago; e[o + 2] = x; e[o + 3] = y; e[o + 4] = z; e[o + 5] = a;
}

export const TRAIN_EVENT_STRIDE = STRIDE;
