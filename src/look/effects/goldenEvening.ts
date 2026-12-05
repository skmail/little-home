// ?effect=goldenEvening: a golden autumn evening. A low amber sun rakes the diorama and stretches
// the shadows; the broadleaf trees and shrubs turn amber and rust while the spruces stay dark green;
// the moss goes deep and damp, the timber warm. Effect files import only types (see Layer in ../layer.ts).
import type { Layer } from '../layer';
import autumnLeaf from './goldenEvening/autumnLeaf.glsl?raw';
import roofColor from './goldenEvening/roofColor.glsl?raw';

type Vec3 = [number, number, number];

// One low sun for every scene (about 18 degrees up, from the right): it rakes across the view, so
// the shadows run long across the ground toward the camera's left.
const sunAt: Vec3 = [21.0, 6.9, 1.5];
const sun = { color: 0xffb474, intensity: 7.6, position: sunAt };
// The sky side of the light: dimmer, lavender-blue, so the shade reads cool against the sun.
const hemi = { sky: 0x8c8fb8, ground: 0x2a1d12, intensity: 0.3 };
const fill = { color: 0x8a92c8, intensity: 0.3 };
const bounce = { color: 0xffb27a, intensity: 0.36 };
const eveningSky = { horizon: { day: 0xb08562 } };

export default {
  // The sky's horizon: a warm haze (each scene sets its own day horizon, so all three take it here).
  'light.classic': { key: sun, hemi, fill, bounce, sky: eveningSky },
  'light.modern': { key: sun, hemi, fill, bounce, sky: eveningSky },
  'light.train': { key: sun, hemi, fill, sky: eveningSky },
  'light.environment': {
    zenith: [0.3, 0.36, 0.62],
    horizon: [1.25, 0.78, 0.46],
    key: { color: [8.6, 5.4, 2.8], position: sunAt },
  },
  // Evening light is lower; the exposure lifts it back so the image is dimmer than day, not murky.
  'light.exposure': 1.14,
  // The orbit's tabletop: a warm haze, like the sky.
  'table.top': { day: { lit: 0xc4a07c, shade: 0x6e5c52, deep: 0x2a2018 } },

  // Plant kinds: deciduous leaves turn, the meadow dries to olive gold, evergreens stay.
  'glsl.foliage.color': autumnLeaf,
  'foliage.broadleafCanopy': { tint: { color: 0xd8862e, amount: 0.85 } }, // amber oak and beech
  'foliage.leafSprig': { tint: { color: 0x8e6a30, amount: 0.5 } }, // shrubs only start to turn: bronze-olive
  'foliage.grassBlade': { tint: { color: 0xa89a48, amount: 0.45 } }, // dry olive-gold meadow
  'foliage.fernFrond': { tint: { color: 0xa8662c, amount: 0.7 } }, // bronze bracken
  'foliage.hostaLeaf': { tint: { color: 0xd4b048, amount: 0.6 } }, // butter-yellow hosta
  'foliage.reed': { tint: { color: 0xc4a35e, amount: 0.55 } }, // straw reeds
  // Wall ivy only starts to turn (olive-bronze), so it stays in the roof's green family: a
  // crimson ivy would be a fourth hue on the cottage and the modern house.
  'foliage.ivyLeaf': { tint: { color: 0x7d6a2c, amount: 0.4 } },

  // The roofs' emerald eaves (their vertex tint) go olive in the low light.
  'surface.roof': { color: roofColor },

  // Damp moss: deeper and darker on every stone top and roof.
  'moss.color': [0.1, 0.15, 0.03],

  // Warm wood: the same timber, its colour pulled toward honey and chestnut (values only, no gloss).
  'wood.weatheredOak': { color: 0xd2b48e },
  'wood.darkAgedBeam': { color: 0x6a5038 },
  'wood.silverTimber': { color: 0x8c7a64 },
  'wood.silverShingle': { color: 0x6c625a },
} satisfies Layer;
