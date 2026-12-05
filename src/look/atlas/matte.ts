// Plain matte materials that are neither wood nor metal, named by what they are.
import { area } from '../layer';
import type { LambertMaterial } from './surface';

export const matte = area<LambertMaterial>()({
  // White base for matte parts tinted by vertex colours: batched velvet, curtains, coal, paint.
  'matte.tinted': { color: 0xffffff, vertexColors: true },
});

export type MatteId = keyof typeof matte;
