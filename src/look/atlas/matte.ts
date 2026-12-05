// Plain matte materials that are neither wood nor metal, named by what they are.
import { area } from '../layer';
import type { LambertMaterial } from './surface';

export const matte = area<LambertMaterial>()({
  // White base for matte parts tinted by vertex colours: batched velvet, curtains, coal, paint.
  'matte.tinted': { color: 0xffffff, vertexColors: true },
  // Sedum and meadow-herb tufts on a green roof: white, so the leaf map and the per-tuft instance
  // colours make the green. An effect that wants another hue sets `silver` (the map toward grey) and `color`.
  'matte.sedum': { color: 0xffffff },
  // Pale braided sisal baling twine (its bump map is the hay's, from the call).
  'matte.twine': { color: 0xb6955c, bumpScale: 0.015 },
  // Weathered tarred canvas, warm grey (its map comes from the call).
  'matte.tarCanvas': { color: 0xb6a896 },
});

export type MatteId = keyof typeof matte;
