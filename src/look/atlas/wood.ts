// Wood materials, named by what they are (see uses for where they sit). The grain maps come
// from the place's call; the entry holds the values.
import { area } from '../layer';
import type { StandardMaterial } from './surface';

export const wood = area<StandardMaterial>()({
  // Weathered antique oak timber (forged timber-beam set): beams, frames, doors, the wheel.
  'wood.weatheredOak': { color: 0xc8bca8, roughness: 1.0, metalness: 0.02, envMapIntensity: 0.30, normalScale: 1.12 },
  // Dark aged beam wood with a shallow bump.
  'wood.darkAgedBeam': { color: 0x5c5346, roughness: 0.92, metalness: 0.0, bumpScale: 0.07 },
  // Honey-toned waxed wood, a soft sheen.
  'wood.honeyWax': { color: 0xb88958, roughness: 0.58, metalness: 0.03, bumpScale: 0.045 },
  // Dark walnut, flat matte.
  'wood.walnut': { color: 0x8f5b34, roughness: 0.88, metalness: 0.0, envMapIntensity: 0.32, normalScale: 0.32 },
  // Pale oiled oak boards, lit a little from within so the floor stays warm in shade.
  'wood.oiledOak': {
    color: 0xebd3b0, roughness: 1.0, metalness: 0.0, envMapIntensity: 0.22, normalScale: 0.18,
    emissive: 0xd8b88c, emissiveIntensity: 0.34,
  },
});

export type WoodId = keyof typeof wood;
