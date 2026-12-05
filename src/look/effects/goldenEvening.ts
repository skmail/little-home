// Vibe: golden autumn evening. A low amber sun rakes across the diorama and lays long cool
// shadows; the trees turn gold and russet over dark damp moss; the timber reads warm. Three
// decisions carry it: the sun (low, amber, the same in every scene), the leaf hue shift (the
// foliage slot) and the evening balance in the grade (amber highs, violet shadows). The rest
// (moss, wood, sky) only supports them. Effect files import only types (see Layer in ../layer.ts).
import type { Layer } from '../layer';
import foliage from './goldenEvening/foliage.glsl?raw';
import tonemap from './goldenEvening/tonemap.glsl?raw';

type V3 = [number, number, number];

// Low in the west-south-west: about 19 degrees up, so every shadow runs about three times its height.
const sun = { color: 0xffa865, intensity: 12.5, position: [17.6, 6.4, -6.2] as V3 };
// The open sky lights the shadows: a cool violet blue, dimmer than by day.
const hemi = { sky: 0x8590c4, ground: 0x2a1c10, intensity: 0.24 };
const fill = { color: 0x7c8ac6, intensity: 0.3 };
const rig = { key: sun, hemi, fill };

// Damp moss: darker and deeper green than the dry default; every moss-bearing material names it.
const moss = { triplanar: { mossColor: [0.085, 0.165, 0.03] as V3 } };

export default {
  'light.classic': { ...rig, bounce: { color: 0xffb27a, intensity: 0.36 } },
  'light.modern': rig,
  'light.train': rig,
  'light.shadow': { radius: 2.1 },
  'light.environment': {
    zenith: [0.3, 0.42, 0.72],
    horizon: [1.25, 0.82, 0.52],
    key: { color: [9.0, 6.0, 3.2], position: [17.6, 6.4, -6.2] },
  },

  // The tabletop is unlit: its evening colours are set by hand (warm in the open, violet in shade).
  'table.top': { day: { lit: 0xb09276, shade: 0x5c5560, deep: 0x26201f } },

  'glsl.foliage.color': foliage,

  'glsl.grade.globals': 'uniform float uGoldenShadow; uniform float uGoldenHigh;',
  'glsl.grade.tonemap': tonemap,
  'post.grade': { uniforms: { uGoldenShadow: { value: 0.55 }, uGoldenHigh: { value: 0.6 } } },

  // The evening sky the river reflects where it finds nothing nearer: dimmer, a lavender grey.
  'glsl.water.skyReflection': 'vec3 skyReflCol = mix(vec3(0.40, 0.44, 0.56), vec3(0.06, 0.13, 0.28), uNight);',

  'surface.rock': { dampWeight: 0.6 },
  'surface.masonry': { dampWeight: 0.6 },
  'stone.wetDark': moss,
  'stone.mossyGrey': moss,
  'stone.fieldstoneWall': moss,
  'stone.mossyFieldstone': moss,
  'stone.tintedFieldstone': moss,
  'stone.wetAshlar': moss,
  'stone.wetAshlarFine': moss,
  'stone.warmAshlar': moss,
  'stone.ochreAshlar': moss,
  'stone.buffAshlar': moss,
  'stone.dressedLimestone': moss,
  'stone.limestoneSlab': moss,
  'stone.dampBoulder': moss,
  'stone.flatFieldRock': moss,
  'stone.buriedFieldRock': moss,
  'stone.brownFieldRock': moss,
  'stone.greyFieldRock': moss,
  'stone.coolGranite': moss,
  'stone.charcoalGranite': moss,
  'stone.tintedCrag': moss,
  'roof.mossySlab': { triplanar: { mossColor: [0.075, 0.13, 0.03] } },

  // Warm wood: the grey weathered timbers take back some of their honey.
  'wood.weatheredOak': { color: 0xd2b896 },
  'wood.darkAgedBeam': { color: 0x684f3a },
  'wood.silverTimber': { color: 0x8a7a66, silver: { sat: 0.45 } },
  'wood.tintedSilverTimber': { silver: { sat: 0.4 } },
} satisfies Layer;
