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
import foliageTranslucency from '../glsl/foliage/translucency.glsl?raw';
import waterSkyReflection from '../glsl/water/skyReflection.glsl?raw';
import volumetricDensity from '../glsl/volumetric/density.glsl?raw';
import skyLib from '../glsl/sky/lib.glsl?raw';
import skyGradient from '../glsl/sky/gradient.glsl?raw';
import skySun from '../glsl/sky/sun.glsl?raw';
import skyClouds from '../glsl/sky/clouds.glsl?raw';
import skySea from '../glsl/sky/sea.glsl?raw';
import skyNear from '../glsl/sky/near.glsl?raw';
import skyNight from '../glsl/sky/night.glsl?raw';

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
  // Every foliage material (src/scene/wind.ts: leaves, needles, grass, ferns, flowers, ivy, and the
  // swaying trunks and branches), right after three multiplies in the map and vertex colours.
  // In scope: `diffuseColor` (rgb, a), `uFoliageSSS` (the kind's translucency: 0 on bark, 0.2-0.28
  // on leaves) and `uFoliageTint` (the kind's `tint`, atlas/foliage.ts: vec4, linear rgb and amount;
  // 0 unless an effect sets it). Empty by default, and then nothing is inserted.
  'glsl.foliage.color': '',
  // Every foliage material, after the lights: sunlight through thin leaves (backlit translucency, a
  // wrap scatter, a cuticle glint). Scales with the material's `uFoliageSSS`.
  'glsl.foliage.translucency': foliageTranslucency,
  // The river (src/scene/water.ts), after three's lights: declares `vec3 skyReflCol`, the sky colour
  // the water reflects where the screen-space reflection finds nothing (and its base). In scope:
  // `uNight` (0 day .. 1 night).
  'glsl.water.skyReflection': waterSkyReflection,
  // The volumetric pass (post.volumetric), once per raymarch step: declares `fogDens` (fog that
  // dims what is behind it) and `shaftDens` (sunlit air that scatters god rays). In scope: `wp`
  // (world position), `lit` (0 in the sun's shadow .. 1), `islandMask`, `uTime`, `fogWisp3D(p, t)`.
  'glsl.volumetric.density': volumetricDensity,
  // The sky dome (sky.dome's main, src/scene/sky.ts), stage by stage. Each stage reads `dir` (the
  // view ray, world space, unit), `pixelAngle` and the dome's uniforms, and changes `col` (linear).
  'glsl.sky.lib': skyLib, // global scope: hash, value noise, an fbm that drops octaves finer than a pixel
  'glsl.sky.gradient': skyGradient, // nadir -> horizon -> zenith; sets col
  'glsl.sky.sun': skySun, // the warm side of the sky, the disc's mask (disc)
  'glsl.sky.clouds': skyClouds, // cumulus above, drift, the disc behind them; sets hide (cloud cover 0..1)
  'glsl.sky.sea': skySea, // below the plate: the sea of clouds far down
  'glsl.sky.near': skyNear, // a few loose cumulus round the plate, each a marched volume
  'glsl.sky.night': skyNight, // stars (never smaller than a pixel), the moon, behind the clouds
});
