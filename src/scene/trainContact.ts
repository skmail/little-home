/**
 * Contact between the steam train and the first-person walker, shared with no allocation (like
 * trainSoundEvents.ts). The train writes its car bodies every update (steamTrain.ts); the walker
 * keeps out of them and is eased aside by a moving one (firstPerson.ts). The walker writes where
 * it stands; the train reads that to stop for someone on the track ahead.
 */

const MAX_CARS = 8;
/** Floats per car: centre x z, forward x z (unit, horizontal), half length, half width, y min, y max. */
export const TRAIN_CAR_STRIDE = 8;

export const TRAIN_BODY = {
  count: 0,
  car: new Float32Array(MAX_CARS * TRAIN_CAR_STRIDE),
  /** Speed along the track, units/s (0 at rest). */
  speed: 0,
};

/** The walker's feet and radius; `active` only while the first-person walker runs. */
export const TRAIN_WALKER = { active: false, x: 0, y: 0, z: 0, radius: 0.14 };
