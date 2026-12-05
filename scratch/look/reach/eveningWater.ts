// ?effect=eveningWater (scratch, step 11a reach probe): the river at evening. A darker, warmer body
// (deep teal-olive, dusky jade shallows), an amber sky in the reflection, a warm sun on the falls.
import type { Layer } from '../layer';

const sun: [number, number, number] = [1.1, 0.9, 0.7];
const warmFoam: [number, number, number] = [0.88, 0.84, 0.76];

export default {
  'water.river': {
    deep: 0x0b2224,
    mid: 0x1e4f4a,
    shallow: 0x6c907a,
    foam: 0xe6dccb,
    scatter: [0.06, 0.11, 0.07],
    froth: [0.5, 0.56, 0.5],
    reflection: [1.0, 0.86, 0.72],
    glint: [1.5, 1.1, 0.66],
  },
  'glsl.water.skyReflection': '          vec3 skyReflCol = mix(vec3(0.74, 0.52, 0.38), vec3(0.06, 0.13, 0.28), uNight);',
  'water.curtain': {
    sheet: { deep: [0.05, 0.2, 0.19], lit: [0.3, 0.42, 0.36] },
    foam: warmFoam,
    sun,
    scatter: [0.06, 0.11, 0.07],
    veil: [0.6, 0.6, 0.54],
  },
  'water.boil': { thin: [0.42, 0.5, 0.45], dense: warmFoam, sun },
  'water.spray': { thin: [0.86, 0.8, 0.72], dense: [0.92, 0.86, 0.76] },
  'water.cutaway': { shallow: [0.12, 0.22, 0.19], deep: [0.03, 0.06, 0.06], sky: [0.62, 0.48, 0.38], skySun: [1.0, 0.78, 0.55] },
} satisfies Layer;
