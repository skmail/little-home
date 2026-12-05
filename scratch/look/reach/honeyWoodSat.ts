// Reach probe for step 11d (scratch, not committed): honeyWood plus more of the map's colour kept by the silvered timber.
import type { Layer } from '../layer';

export default {
  'wood.silverTimber': { silver: { sat: 0.7, gain: 2.0 } },
  'wood.tintedSilverTimber': { silver: { sat: 0.6, gain: 2.0 } },
} satisfies Layer;
