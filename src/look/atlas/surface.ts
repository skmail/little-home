// Surface kinds of the triplanar shader, and the two material entry shapes (triplanar, standard).
// A surface holds what differs between kinds in the shader: projection space, ground contact,
// damp band and how the texture colour meets the vertex colour. Materials of one surface share
// one compiled program; their numbers are uniforms.
import type { TriplanarOptions, TriplanarSurface } from '../../scene/triplanarPBR';
import type { ForgedPBRCollection } from '../../scene/pbrMaterialForge';
import { area } from '../layer';

type TextureId = Exclude<keyof ForgedPBRCollection, 'dispose'>;

export const surface = area<TriplanarSurface>()({
  // Natural rock: world space, so instanced boulders never repeat; soil and moss creep up its base.
  'surface.rock': {
    space: 'world', groundBlend: 1.0, groundBlendHeight: 0.28, dampWeight: 0.42,
    albedo: 'diffuseColor.rgb *= pbrAlb;',
  },
  // Laid stone: courses follow the piece; a lighter soil contact at the wall foot.
  'surface.masonry': {
    space: 'object', groundBlend: 0.42, groundBlendHeight: 0.14, dampWeight: 0.42,
    albedo: 'diffuseColor.rgb *= pbrAlb;',
  },
  // Roof slabs: no ground contact, little damp; the vertex colour (golden or emerald eaves) tints
  // the texture at part strength, so the thatch browns do not turn green.
  'surface.roof': {
    space: 'object', groundBlend: 0.0, groundBlendHeight: 0.14, dampWeight: 0.18,
    albedo: /* glsl */ `// Preserve roof slab golden/emerald tint & eave shading without crushing earthy thatch/twig browns into neon green
        float roofVColLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
        vec3 roofTint = mix(vec3(roofVColLuma), diffuseColor.rgb, 0.42) * 1.48;
        diffuseColor.rgb = roofTint * pbrAlb;`,
    // The slot for an effect that shifts the roof colour without a copy of the albedo above. It
    // runs after it; in scope: `diffuseColor.rgb` (the roof colour), `pbrAlb` (the texture,
    // pbr.mossyRoof: the moss that makes the roofs green), `roofTint` (the vertex tint: emerald or
    // golden eaves), `pbrHeight`, `wp` (world position). Empty: nothing is inserted.
    color: '',
  },
});

export type SurfaceId = keyof typeof surface;

/**
 * The moss on every triplanar material (stone tops, roof slabs; linear RGB). A material that
 * differs gives `triplanar.mossTint`, a multiplier, so one change here reaches all of them.
 * The bright green roof moss is not this: it is the roof texture (pbr.mossyRoof `moss`).
 */
export const moss = area<[number, number, number]>()({
  'moss.color': [0.16, 0.24, 0.05],
});

/** A triplanar material (stone, roofs): standard parameters, a surface kind and forged texture sets. */
export interface TriplanarMaterial {
  /** MeshStandardMaterial parameters. */
  standard: { color: number; roughness: number; metalness: number; envMapIntensity?: number; vertexColors?: boolean };
  surface: SurfaceId;
  /** Triplanar shading; its texture sets are named by `texture` and `topTexture`. */
  triplanar: Omit<TriplanarOptions, 'pbrSet' | 'topPbrSet' | 'surface' | 'surfaceName' | 'mossColor'> & {
    /** This material's moss against moss.color, per channel (default 1, 1, 1). */
    mossTint?: [number, number, number];
  };
  /** A forged PBR set (atlas id pbr.<texture>). */
  texture: TextureId;
  /** A second forged set for the tops (+Y/-Y faces). */
  topTexture?: TextureId;
  /** Height of the damp band above the waterline of the place. The place gives its waterline; it sets triplanar.wetY. */
  wetRise?: number;
}

/**
 * A plain MeshStandardMaterial (wood, metal). Texture maps are not look yet: the place passes them
 * with the call. Scales are one number for both axes.
 */
export interface StandardMaterial {
  color: number;
  roughness: number;
  metalness: number;
  envMapIntensity?: number;
  vertexColors?: boolean;
  normalScale?: number;
  bumpScale?: number;
  emissive?: number;
  emissiveIntensity?: number;
}

/**
 * A plain MeshLambertMaterial (matte wood and metal, tinted batches). Maps come from the place's
 * call. A place may add its own shader after the build (rust, brushed steel); an entry with
 * `silver` sets the silvered-timber shader itself.
 */
export interface LambertMaterial {
  color: number;
  vertexColors?: boolean;
  bumpScale?: number;
  /**
   * Silvered timber: the map sample is pulled toward its own grey and scaled by `gain`, so the
   * colour sets the hue while the grain stays. `sat` keeps that much of the map's own colour.
   * One program per (sat, gain) pair.
   */
  silver?: { sat: number; gain: number };
}
