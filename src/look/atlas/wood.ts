// Wood materials, named by what they are (see uses for where they sit). The grain maps come
// from the place's call; the entry holds the values.
import { area } from '../layer';
import type { LambertMaterial, StandardMaterial } from './surface';

export const wood = area<StandardMaterial>()({
  // Weathered antique oak timber (forged timber-beam set): beams, frames, doors, the wheel.
  'wood.weatheredOak': { color: 0xc8bca8, roughness: 1.0, metalness: 0.02, envMapIntensity: 0.30, normalScale: 1.12 },
  // Dark aged beam wood with a shallow bump.
  'wood.darkAgedBeam': { color: 0x5c5346, roughness: 0.92, metalness: 0.0, bumpScale: 0.07 },
  // The same beam wood left out in the weather: the vertex colours paint it (bleached grey, damp edges, rust).
  'wood.bleachedPlank': { extends: 'wood.darkAgedBeam', color: 0xffffff, vertexColors: true, roughness: 0.95 },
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

// Matte (Lambert) wood: the railway timber and the train's coachwork.
export const lambertWood = area<LambertMaterial>()({
  // Grey silvered timber (shared wood map): trestle struts, fence rails.
  'wood.silverTimber': { color: 0x7f7d76, silver: { sat: 0.25, gain: 2.4 } },
  // Silvered cedar shingles (roof map), a slate-blue grey.
  'wood.silverShingle': { color: 0x5f646b, bumpScale: 0.042, silver: { sat: 0.35, gain: 2.0 } },
  // White base for silvered timber tinted by vertex colours: batched railway prop wood.
  'wood.tintedSilverTimber': { color: 0xffffff, vertexColors: true, silver: { sat: 0.2, gain: 2.4 } },
  // White base for hand-brushed coachwork tinted by vertex colours (coach wood map): batched train wood.
  'wood.tintedCoach': { color: 0xffffff, vertexColors: true },
});

export type LambertWoodId = keyof typeof lambertWood;
