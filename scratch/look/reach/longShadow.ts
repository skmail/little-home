// Reach probe for step 11c (not committed): stack after goldenEvening (?effect=goldenEvening,longShadow).
// The 18-degree sun stands at +x, so the plate's shadow on the table runs long toward -x, wider at the edge.
import type { Layer } from '../layer';

export default {
  'table.shadow': { reach: [-9.0, -0.65], softness: 1.9 },
} satisfies Layer;
