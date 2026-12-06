// Cinematic grade ShaderPass, look-atlas hot-swap watcher, and effect-added passes around the grade.
import * as THREE from 'three';
import type { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { LENS_VERT, type LensBlurPass } from '../lens';
import type { UnrealDepthLightingPass } from '../unrealDepthLight';
import type { VolumetricAndLocalExposurePass } from '../volumetricPass';
import { glsl, look, watchLook, watchProgram } from '../look/layer';
import { addedPasses, readAddedPasses } from '../look/post';

export interface GradePassOpts {
  composer: EffectComposer;
  lensPass: LensBlurPass;
  unrealDepthPass: UnrealDepthLightingPass;
  volumetricPass: VolumetricAndLocalExposurePass;
  heroFocusPool: THREE.Vector4;
  sharedNightUniform: { value: number };
  sharedModernLookUniform: { value: number };
  isCapture: boolean;
  isFirstPerson: boolean;
  rtW: number;
  rtH: number;
}

export function installGradePass(opts: GradePassOpts): ShaderPass {
  const {
    composer, lensPass, unrealDepthPass, volumetricPass, heroFocusPool,
    sharedNightUniform, sharedModernLookUniform, isCapture, isFirstPerson, rtW, rtH,
  } = opts;

  const gradeLook = look('post.grade');
  const material = new THREE.ShaderMaterial({
    uniforms: {
      ...gradeLook.uniforms,
      ...lensPass.uniforms,
      ...unrealDepthPass.uniforms,
      ...volumetricPass.uniforms,
      tDiffuse: { value: null },
      tDof: { value: lensPass.texture },
      uExposure: { value: look('light.exposure') },
      uVignette: { value: isCapture ? 0.09 : isFirstPerson ? 0.11 : 0.17 },
      uLiveOptics: { value: isCapture ? 0.0 : 1.0 },
      uModernLook: sharedModernLookUniform,
      uHeroFocus: { value: heroFocusPool },
      uDofScale: { value: isFirstPerson ? 0.0 : 1.0 },
      uTime: { value: 0.0 },
      uNight: sharedNightUniform,
      uWaterOptics: { value: new THREE.Vector4(-10, -10, 0, 0) },
      uTexelSize: { value: new THREE.Vector2(1 / rtW, 1 / rtH) },
    },
    vertexShader: LENS_VERT,
    fragmentShader: glsl(gradeLook.fragmentShader),
  });

  if (import.meta.hot) {
    const readGrade = () => {
      const g = look('post.grade');
      return { uniforms: g.uniforms, fragmentShader: glsl(g.fragmentShader) };
    };
    watchProgram(readGrade, ({ uniforms, fragmentShader }) => {
      for (const [name, u] of Object.entries(uniforms)) material.uniforms[name] = { value: u.value };
      if (fragmentShader !== material.fragmentShader) {
        material.fragmentShader = fragmentShader;
        material.needsUpdate = true;
      }
    });
    watchLook(() => look('light.exposure'), (e) => (material.uniforms.uExposure.value = e));
  }

  const gradePass = new ShaderPass(material);
  let added = addedPasses();
  for (const p of added.beforeGrade) composer.addPass(p);
  composer.addPass(gradePass);
  for (const p of added.afterGrade) composer.addPass(p);

  if (import.meta.hot) {
    const stacks = new Map<string, typeof added>([[JSON.stringify(readAddedPasses()), added]]);
    watchProgram(readAddedPasses, (list) => {
      for (const p of [...added.beforeGrade, ...added.afterGrade]) composer.removePass(p);
      const key = JSON.stringify(list);
      added = stacks.get(key) ?? addedPasses(list);
      stacks.set(key, added);
      let at = composer.passes.indexOf(gradePass);
      for (const p of added.beforeGrade) composer.insertPass(p, at++);
      at = composer.passes.indexOf(gradePass) + 1;
      for (const p of added.afterGrade) composer.insertPass(p, at++);
    });
  }

  return gradePass;
}
