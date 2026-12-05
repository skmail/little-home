// Full-screen post passes. The pass code (targets, per-frame uniforms) stays with the pass; the
// atlas holds what a look changes: the fragment shader and any extra uniforms that shader needs.
import type { IUniform } from 'three';
import { area } from '../layer';
import gradeMain from '../glsl/grade/main.glsl?raw';
import volumetricMain from '../glsl/volumetric/main.glsl?raw';

export interface PostPass {
  /** GLSL; `#include "glsl.x"` lines resolve against the atlas. */
  fragmentShader: string;
  /** Uniforms added to the ones the pass binds itself. */
  uniforms: Record<string, IUniform>;
}

export const post = area<PostPass>()({
  'post.grade': { fragmentShader: gradeMain, uniforms: {} },
  // The volumetric pass (src/volumetricPass.ts, GLSL3: `in vUv`, `out fragColor`), quarter res: god
  // rays (R), linear depth (G), log2 luminance for local exposure (B), fog opacity (A). The grade
  // colours and composites them (glsl.grade.exposure, .atmosphere). Density zones: glsl.volumetric.density.
  'post.volumetric': { fragmentShader: volumetricMain, uniforms: {} },
});

/**
 * Where an added pass runs: `beforeGrade` reads the linear HDR scene colour (after the depth
 * light, volumetric and lens passes) and writes what the grade then tonemaps; `afterGrade` reads
 * the graded display colour and writes the final image.
 */
export type PostPlace = 'beforeGrade' | 'afterGrade';

/** A pass an effect adds. Its shader reads `uniform sampler2D tDiffuse` and `varying vec2 vUv`. */
export interface AddedPass extends PostPass {
  at: PostPlace;
}

/** Passes an effect adds to the chain, by a name of its own; the default chain adds none. */
export const addedPasses = area<Record<string, AddedPass>>()({
  'post.added': {},
});

/** The depth-of-field lens (src/lens.ts). Its focus tracking and bokeh shape stay in code. */
export interface LensLook {
  /** Blur per unit of defocus: the lens's f-number, inverted. 0 = everything sharp. */
  aperture: number;
  /** Depth window around the focus that stays sharp. */
  focusRange: number;
}

export const lens = area<LensLook>()({
  'post.lens': { aperture: 0.064, focusRange: 0.27 },
});
