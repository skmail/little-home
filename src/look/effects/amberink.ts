// Example effect: ?effect=amberink. It shows the three things a layer can add, plus the light rig:
// a lower, warmer sun (light.*), amber grazing light in every lit material (the lighting slot), a
// graduated amber filter after the grade (an added post pass) and dark ink outlines on the wood
// (a hull set). Effect files import only types (see Layer in ../layer.ts).
import type { Layer } from '../layer';
import graze from './amberink/graze.glsl?raw';
import filter from './amberink/filter.glsl?raw';

// One sun for every scene: each scene's rig sets its own key, so the effect sets all three.
const sun = { color: 0xffc898, position: [18.5, 8.6, -8.2] as [number, number, number] };

export default {
  'light.classic': { key: sun },
  'light.modern': { key: sun },
  'light.train': { key: sun },
  'glsl.lighting.direct': graze,
  'post.added': { amberFilter: { at: 'afterGrade', fragmentShader: filter, uniforms: { uAmberFilter: { value: 0.55 } } } },
  'outline.hulls': { woodInk: { on: ['wood.*'], color: 0x24170e, width: 0.012 } },
} satisfies Layer;
