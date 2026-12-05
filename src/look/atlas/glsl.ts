// Shared GLSL chunks. A shader pulls one in with a line `#include "<id>"`; an effect can replace it.
import { area } from '../layer';
import { LENS_COC_GLSL } from '../../lens';
import gradeLib from '../glsl/grade/lib.glsl?raw';
import gradeTonemapCurve from '../glsl/grade/tonemapCurve.glsl?raw';
import gradeSetup from '../glsl/grade/setup.glsl?raw';
import gradeAo from '../glsl/grade/ao.glsl?raw';
import gradeAtmosphere from '../glsl/grade/atmosphere.glsl?raw';
import gradeDof from '../glsl/grade/dof.glsl?raw';
import gradeColor from '../glsl/grade/color.glsl?raw';
import gradeExposure from '../glsl/grade/exposure.glsl?raw';
import gradeWater from '../glsl/grade/water.glsl?raw';
import gradeTonemap from '../glsl/grade/tonemap.glsl?raw';
import gradeGrain from '../glsl/grade/grain.glsl?raw';

export const glslChunks = area<string>()({
  'glsl.lensCoc': LENS_COC_GLSL,
  // The grade pass, stage by stage, in the order post.grade's main() runs them.
  'glsl.grade.globals': '', // global scope: where an effect declares its own uniforms and functions
  'glsl.grade.lib': gradeLib, // AO, grain hash, bilateral volumetric fetch, wet-lens droplets
  'glsl.grade.tonemapCurve': gradeTonemapCurve, // customFilmicCinemaToSRGB()
  'glsl.grade.setup': gradeSetup, // view z, plate mask, FXAA + CAS
  'glsl.grade.ao': gradeAo, // 1. GTAO, contact shadows, SSGI
  'glsl.grade.atmosphere': gradeAtmosphere, // 3. depth cue, 3b. mist
  'glsl.grade.dof': gradeDof, // 4. DoF composite, chromatic aberration
  'glsl.grade.color': gradeColor, // 4b-5. hero pool, halation, print grade
  'glsl.grade.exposure': gradeExposure, // 5b. local exposure, eye adaptation, volumetric light
  'glsl.grade.water': gradeWater, // 6. first-person underwater optics, wet lens
  'glsl.grade.tonemap': gradeTonemap, // 7. vignette, tonemap call
  'glsl.grade.grain': gradeGrain, // 8. grain, anti-banding dither, output
  // Every lit material (three's lights_fragment_begin, src/look/lighting.ts): runs once for each
  // direct light (sun, fills, lamps) before three adds it, inside main(). In scope: `directLight`
  // (.color with the shadow already applied, .direction toward the light), `geometryPosition`,
  // `geometryNormal`, `geometryViewDir` (view space), `material.diffuseColor`, `reflectedLight`.
  // Empty by default, and then the chunk is not touched: programs stay as three builds them.
  'glsl.lighting.direct': '',
});
