// Reach probe for step 11d (scratch, not committed): honey-toned wood through texture params alone.
// The train's timber materials keep only 20-25 % of the map's own colour (`silver`), so the tint is strong.
import type { Layer } from '../layer';

export default {
  'texture.oakPlank': { params: { tint: [1.62, 1.0, 0.22], silver: [-0.04, -0.01, 0.02], algae: [128, 104, 30] } },
  'texture.beamWood': { params: { tint: [1.4, 0.98, 0.42], silver: [-0.04, -0.01, 0.03] } },
  'pbr.timberBeam': { params: { tint: [1.6, 1.06, 0.5], dust: [-0.04, -0.02, 0.02] } },
} satisfies Layer;
