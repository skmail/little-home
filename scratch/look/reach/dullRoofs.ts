// Reach (step 11b, not committed): the bright green roofs go dull olive-brown, with no copied GLSL.
// Classic: the roof texture's moss (pbr.mossyRoof) and the roof colour slot (surface.roof `color`).
// Modern: the green-roof tufts' material (matte.sedum): map toward grey, olive-brown colour.
import type { Layer } from '../layer';

export default {
  'pbr.mossyRoof': { params: { moss: { hollow: [0.06, 0.05, 0.022], crest: [0.19, 0.155, 0.07], tip: [0.035, 0.03, 0.014] } } },
  // The emerald eaves (vertex tint) half-way to a warm grey.
  'surface.roof': {
    color: 'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114))) * vec3(1.12, 0.98, 0.72), 0.6);',
  },
  'matte.sedum': { color: 0xd0a878, silver: { sat: 0.25, gain: 4.2 } },
} satisfies Layer;
