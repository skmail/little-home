// Reach for step 11e (scratch, not committed): a mixed autumn canopy and a meadow with dry straw blades.
import type { Layer } from '../layer';

const straw = { hue: [0.11, 0.025] as [number, number], sat: [0.42, 0.12] as [number, number], light: [0.58, 0.1] as [number, number] };

export default {
  'foliage.broadleafCanopy': {
    variants: [
      { share: 0.4, hue: { oak: 0.025, beech: 0.03 }, sat: [0.72, 0.1], maxLight: 0.62 }, // russet
      { share: 0.3, hue: { oak: 0.125, beech: 0.13 }, sat: [0.95, 0.05], maxLight: 0.8 }, // gold
    ],
  },
  'foliage.grassBlade': {
    variants: [{ share: 0.2, meadow: straw, cove: straw }],
  },
} satisfies Layer;
