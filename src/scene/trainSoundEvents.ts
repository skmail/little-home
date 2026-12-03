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
  /** One axle over a rail joint, at the joint. `a` = what carries the rails there (TRACK_DECK). */
  clack: 1,
  /** One blow of the whistle, at the chimney. */
  whistle: 2,
  /** The side rods tapping their crank pins as the load reverses, at the chimney. */
  clank: 3,
  /** One short peep of the whistle (a warning to someone on the line), at the chimney. */
  peep: 4,
  /** The brakes going on: a hiss of steam at the engine. */
  brake: 5,
} as const;

/** Floats per event: kind, ago, x, y, z, a. */
const STRIDE = 6;
const CAP = 48;
const MAX_CARS = 8;

export const TRAIN_SOUND = {
  /** The chimney, where the chuffs come from (world). */
  stackX: 0,
  stackY: 0,
  stackZ: 0,
  /** 0..1: how far the chimney is inside the tunnel (eased), for muffling and boom. */
  tunnel: 0,
  /** Speed as a share of cruise (0 at rest): the rolling beds follow it. */
  roll: 1,
  /** 0..1: how hard the tightest-curving car is pressed into its curve; 0 on easy track. */
  squeal: 0,
  /** That car's centre (world). */
  squealX: 0,
  squealY: 0,
  squealZ: 0,
  /** Car centres front to back (world, x y z per car) and what carries each car's rails
   *  (TRACK_DECK): the rolling sound comes from the part of the train nearest the listener. */
  carCount: 0,
  carPos: new Float32Array(MAX_CARS * 3),
  carDeck: new Uint8Array(MAX_CARS),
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
