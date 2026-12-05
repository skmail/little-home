// Reach probe (step 11g, scratch): darker rails, a warmer canvas roof on the train.
import type { Layer } from '../layer';

export default {
  'metal.railSteel': { rust: [0.008, 0.007, 0.006], head: [0.03, 0.03, 0.032] },
  'matte.tarCanvas': { color: 0xe0904a },
} satisfies Layer;
