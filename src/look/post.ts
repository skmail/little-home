// Passes an effect adds to the post chain (atlas/post.ts, `post.added`), built once, by place.
// With none (the default look) the chain is as before.
import * as THREE from 'three';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { glsl, look } from './layer';
import type { PostPlace } from './atlas/post';

const VERT = /* glsl */ `varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
}`;

/** The added passes of the layer stack, with their GLSL includes resolved. */
export function readAddedPasses() {
  return Object.entries(look('post.added')).map(([name, p]) => ({ name, ...p, fragmentShader: glsl(p.fragmentShader) }));
}

export function addedPasses(list = readAddedPasses()): Record<PostPlace, ShaderPass[]> {
  const out: Record<PostPlace, ShaderPass[]> = { beforeGrade: [], afterGrade: [] };
  for (const p of list) {
    if (!out[p.at] || typeof p.fragmentShader !== 'string') {
      throw new Error(`post.added.${p.name}: needs at ('beforeGrade' | 'afterGrade') and fragmentShader`);
    }
    // New wrappers: the entry's uniform objects belong to the effect.
    const uniforms: Record<string, THREE.IUniform> = { tDiffuse: { value: null } };
    for (const [k, u] of Object.entries(p.uniforms ?? {})) uniforms[k] = { value: u.value };
    out[p.at].push(new ShaderPass(new THREE.ShaderMaterial({ uniforms, vertexShader: VERT, fragmentShader: p.fragmentShader })));
  }
  return out;
}
