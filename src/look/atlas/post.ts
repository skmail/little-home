// Full-screen post passes. The pass code (targets, per-frame uniforms) stays with the pass; the
// atlas holds what a look changes: the fragment shader and any extra uniforms that shader needs.
import type { IUniform } from 'three';
import { area } from '../layer';
import gradeMain from '../glsl/grade/main.glsl?raw';

export interface PostPass {
  /** GLSL; `#include "glsl.x"` lines resolve against the atlas. */
  fragmentShader: string;
  /** Uniforms added to the ones the pass binds itself. */
  uniforms: Record<string, IUniform>;
}

export const post = area<PostPass>()({
  'post.grade': { fragmentShader: gradeMain, uniforms: {} },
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
