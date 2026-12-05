// Example effect: ?effect=granite. It changes one texture, one material and one grade stage, and
// shows the three ways to override: wrap a default via `base` (the texture), change values (the material),
// replace a chunk and add a uniform (the grade). Effect files import only types (see Layer
// in ../layer.ts) and must stay worker-safe.
import type { Layer } from '../layer';
import tonemap from './granite/tonemap.glsl?raw';

export default {
  // Wrap the default generator: the same rock, its colour pulled toward a cool pale grey.
  'pbr.naturalStone': {
    generator: (size, params, base) => {
      const t = base!(size, params);
      const a = t.albedo;
      const stride = a.length / (size * size);
      for (let i = 0; i < a.length; i += stride) {
        const g = (a[i] * 0.3 + a[i + 1] * 0.59 + a[i + 2] * 0.11) * 1.08;
        a[i] = Math.min(255, g * 0.96);
        a[i + 1] = Math.min(255, g * 0.99);
        a[i + 2] = Math.min(255, g * 1.04);
      }
      return t;
    },
  },
  // Values only: the bank stone loses most of its moss.
  'stone.mossyGrey': { triplanar: { topMoss: 0.16, mossSlope: 0.72 } },
  // A replaced stage with its own uniform, declared in the global-scope chunk.
  'glsl.grade.globals': 'uniform float uGraniteCool;',
  'glsl.grade.tonemap': tonemap,
  'post.grade': { uniforms: { uGraniteCool: { value: 0.8 } } },
} satisfies Layer;
