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
