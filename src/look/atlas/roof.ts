// Roof materials: slab roofs over the forged mossy roof set. The vertex colour of each roof
// (golden or emerald eaves) tints them through surface.roof.
import { area } from '../layer';
import type { TriplanarMaterial } from './surface';

export const roof = area<TriplanarMaterial>()({
  // Weathered slabs, dimmed texture, little moss.
  'roof.mossySlab': {
    standard: { color: 0xc8c2b6, roughness: 0.95, metalness: 0.0, vertexColors: true },
    surface: 'surface.roof',
    triplanar: {
      scale: 1.75, topScaleRatio: 1.0, bumpStrength: 0.96, pbrNormalScale: 1.15, pbrGain: 0.58,
      topMoss: 0.06, mossSlope: 0.52, microGrain: 0.26, mossColor: [0.11, 0.15, 0.04],
    },
    texture: 'mossyRoof',
  },
  // The same slabs, paler and brighter, with a greener moss.
  'roof.paleSlab': {
    extends: 'roof.mossySlab',
    standard: { color: 0xe6e3da, roughness: 0.93 },
    triplanar: { pbrGain: 0.92, topMoss: 0.08, mossColor: [0.14, 0.20, 0.04] },
  },
});

export type RoofId = keyof typeof roof;
