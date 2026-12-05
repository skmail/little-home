import * as THREE from 'three';
import { WATER_BACKDROP_UNIFORMS } from '../waterPass';
import { WATER_SIM_UNIFORMS } from '../waterSimPass';
import { glsl, look, watchProgram } from '../look/layer';
import type { WaterLook } from '../look/atlas/water';

// Reworked Physical Water Surface Material driven by Real-Time GPU 2D Shallow-Water Simulation:
//   - Live 256x256 RGBA16F wave heightfield & velocity field (`tWaterSim`) drives vertex swell,
//     analytic world-space surface normals, wave-focused riverbed caustics, and advected foam wakes!
//   - Static obstacle-deflected river velocity map (`tWaterFlowObs`) aligns anisotropic capillary
//     ripples around every wet boulder & bend in seamless world XZ (zero UV stretch or pool seams!).
//   - Multi-scale Voronoi cellular bubble foam replaces blobby value-noise paint swirls.
//   - Depth-guarded smooth chromatic refraction + 8-step binary-refined soft SSR eliminate all
//     jagged low-res outline artifacts around timber trestles, bridge piers & boulders.
//
// Required geometry attributes:
//   aTurb    float  0 calm .. 1 breaking white water
//   aDepth   float  water depth in world units
//   aFall    float  0 off a fall face .. 1 at mid face
//   aFlow    float  1 flowing river/race .. 0 still sheltered pool
//   aRiverUV vec2   (lateral offset, distance along the flow) in world units (used for waterfall strand flow)

// The look (colours, ripple strength, gloss) is the atlas entry water.river; these are the motion.
const WATER_PARAMS = {
  flowSpeed: 0.36,    // calm, natural flowing river drift
  fallSpeed: 2.65,    // natural smooth falling waterfall flow
};

// Shared live water environment uniforms (read by water.ts, waterSimPass.ts, and submerged riverbed caustics in terrain.ts!)
export const WATER_ENV_UNIFORMS = {
  uWaterTime: { value: 0 },
  uWaterNight: { value: 0 },
  uWaterSunDir: { value: new THREE.Vector3(10, 13, -7).normalize() },
  // Live first-person wading interaction (xyz = player pos at waterline, w = wade intensity 0..1)
  uPlayerWaterPos: { value: new THREE.Vector4(0, -100, 0, 0) },
  // xz = player horiz velocity, y = speed, w = splash burst ring pulse (0..1)
  uPlayerWaterVel: { value: new THREE.Vector4(0, 0, 0, 0) },
  // Trailing wake anchor behind the wading player for realistic V-wake foam & ripples
  uPlayerWakePos: { value: new THREE.Vector3(0, -100, 0) },
};

const FALL_WRAP = 64;

/**
 * A look colour or tint as GLSL text, spelled as the shaders were written by hand (two decimals at
 * least, 1.0 for a whole number), so the program text stayed as it was when the constants moved into
 * the atlas. One literal had no such rule: the falling sheet's `1.00` is now `1.0` (the same float).
 */
export function glslRgb(c: readonly number[]): string {
  return `vec3(${c.map(glslNumber).join(', ')})`;
}
export function glslNumber(n: number): string {
  return Number.isInteger(n) ? n.toFixed(1) : n.toFixed(Math.max(2, (String(n).split('.')[1] ?? '').length));
}

/** Dev: a changed look entry gives `mat` new fragment text (a new program). */
export function watchFragment(mat: THREE.ShaderMaterial, text: () => string): void {
  if (import.meta.hot) {
    // ShaderMaterial text is in the program key: the new program lives beside the old one.
    watchProgram(text, (t) => {
      if (t === mat.fragmentShader) return;
      mat.fragmentShader = t;
      mat.needsUpdate = true;
    });
  }
}

export interface WaterMaterial {
  material: THREE.MeshStandardMaterial;
  setTime: (t: number) => void;
  setLighting: (nightE: number, keyPos: THREE.Vector3) => void;
}

export function createWaterMaterial(clipRadius: number): WaterMaterial {
  let w = look('water.river');
  const uniforms = {
    uTime: WATER_ENV_UNIFORMS.uWaterTime,
    uNight: WATER_ENV_UNIFORMS.uWaterNight,
    uSunDir: WATER_ENV_UNIFORMS.uWaterSunDir,
    uPlayerWaterPos: WATER_ENV_UNIFORMS.uPlayerWaterPos,
    uPlayerWaterVel: WATER_ENV_UNIFORMS.uPlayerWaterVel,
    uPlayerWakePos: WATER_ENV_UNIFORMS.uPlayerWakePos,
    tWaterBackdrop: WATER_BACKDROP_UNIFORMS.tWaterBackdrop,
    uWaterCamNear: WATER_BACKDROP_UNIFORMS.uWaterCamNear,
    uWaterCamFar: WATER_BACKDROP_UNIFORMS.uWaterCamFar,
    uWaterInvRes: WATER_BACKDROP_UNIFORMS.uWaterInvRes,
    uWaterProj: WATER_BACKDROP_UNIFORMS.uWaterProj,
    uHasWaterBackdrop: WATER_BACKDROP_UNIFORMS.uHasWaterBackdrop,
    tWaterSim: WATER_SIM_UNIFORMS.tWaterSim,
    tWaterFlowObs: WATER_SIM_UNIFORMS.tWaterFlowObs,
    uWaterSimBounds: WATER_SIM_UNIFORMS.uWaterSimBounds,
    uHasWaterSim: WATER_SIM_UNIFORMS.uHasWaterSim,
    uFallScroll: { value: 0 },
    uDeep: { value: new THREE.Color(w.deep) },
    uMid: { value: new THREE.Color(w.mid) },
    uShallow: { value: new THREE.Color(w.shallow) },
    uFoam: { value: new THREE.Color(w.foam) },
    uBump: { value: w.bump },
    uFlowSpeed: { value: WATER_PARAMS.flowSpeed },
    uClipRadius: { value: clipRadius },
  };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: w.roughness,
    metalness: 0.0,
    envMapIntensity: w.envMapIntensity,
    transparent: true,
    // Water composites its own refracted riverbed from tWaterBackdrop, so writing depth prevents
    // downstream waterfall faces & plunge pools from X-ray drawing on top of upstream water!
    depthWrite: true,
    // Subtle negative hardware depth bias eliminates grazing-angle Z-fighting where water meets sloped banks on zoom!
    polygonOffset: true,
    polygonOffsetFactor: -0.75,
    polygonOffsetUnits: -1.5,
    side: THREE.DoubleSide,
  });

  // Reflection, refraction and underwater optics, after three's lights. Resolved once, at build.
  const lightsPatch = (w: WaterLook) => glsl(`#include <lights_fragment_end>
        {
          // 1. Physical Water Fresnel (IOR 1.333 -> F0 = 0.02, rich atmospheric alpine reflection!)
          vec3 vDirW = normalize(vViewPosition);
          float ndotv = clamp(dot(normal, vDirW), 0.0, 1.0);
          float fresnel = (0.022 + 0.978 * pow(1.0 - ndotv, 4.6)) * (1.0 - foam * 0.94);
          #include "glsl.water.skyReflection"

          // 2. ARTIFACT-FREE DEPTH-GUARDED LIQUID REFRACTION + 8-STEP BINARY-REFINED SOFT SSR!
          if (uHasWaterBackdrop > 0.5) {
            float clearWaterMask = (1.0 - foam) * (1.0 - vFall * 0.55);
            vec3 litWaterBody = (reflectedLight.directDiffuse + reflectedLight.indirectDiffuse);

            // A) Perspective-Exact Smooth Depth-Guarded Liquid Refraction:
            //    Scales cleanly by 1 / viewZ so submerged rocks stay razor-sharp at every zoom distance (close OR far!)
            float thickScale = smoothstep(0.018, 0.18, wPhysThick) * (0.28 + 0.72 * smoothstep(0.08, 0.52, wPhysThick));
            float perspScale = clamp(4.6 / max(wFragViewZ, 1.8), 0.12, 1.35);
            float refrStrength = 0.0068 * thickScale * perspScale * clearWaterMask * waterBumpFade * mix(0.70, 1.05, flowMask);
            vec2 rawRefr = vec2(wAnalyticGrad.x, wAnalyticGrad.y) * refrStrength;
            vec2 refrDir = rawRefr / (1.0 + length(rawRefr) * 95.0);

            // Tight physical optical dispersion (0.95 / 1.05 -> crisp rock edges without blurry RGB double-vision!)
            vec2 uvA = clamp(wScreenUv + refrDir * 0.95, vec2(0.002), vec2(0.998));
            vec2 uvB = clamp(wScreenUv + refrDir * 1.05, vec2(0.002), vec2(0.998));
            vec4 tapA = texture2D(tWaterBackdrop, uvA);
            vec4 tapB = texture2D(tWaterBackdrop, uvB);

            // Accept shoreline backdrop smoothly (wCenterTap.a ~ wFragViewZ) and ONLY reject true foreground occluders
            // sticking noticeably in front of the water -> eliminates the bright cyan 1px flickering shoreline halo!
            float okC = smoothstep(wFragViewZ - 0.12, wFragViewZ - 0.015, wCenterTap.a);
            float okA = smoothstep(wFragViewZ - 0.01, wFragViewZ + 0.085, tapA.a);
            float okB = smoothstep(wFragViewZ - 0.01, wFragViewZ + 0.085, tapB.a);

            vec3 safeBase = mix(litWaterBody, wCenterTap.rgb, okC);
            vec3 colA = mix(safeBase, tapA.rgb, okA);
            vec3 colB = mix(safeBase, tapB.rgb, okB);
            vec3 refrCol = vec3(colA.r, mix(colA.g, colB.g, 0.45), colB.b);

            float refrViewZ = mix(wFragViewZ + dEff, mix(wCenterTap.a, tapA.a, okA), max(okC, okA));
            float refrThick = (refrViewZ > uWaterCamNear + 0.05 && refrViewZ < uWaterCamFar * 0.90)
              ? max(0.0, refrViewZ - wFragViewZ)
              : wPhysThick;
            // Anchor optical depth cleanly to 0 at bank contact so water dissolves seamlessly into wet soil/rock!
            float optDepth = min(max(refrThick * 0.88, dEff * 0.65), dEff * 1.35 + vFall * 0.6);

            // Spectral RGB Beer-Lambert Transmittance through the actual refracted riverbed!
            vec3 glassTrans = exp(-optDepth * ${glslRgb(w.bedAbsorption)});
            float bodyBlend = clamp((1.0 - glassTrans.g) * 0.70 + aeratedVeil * 0.58 * modelEdge + vFall * 0.78, 0.0, 0.94);
            vec3 refrAtten = refrCol * glassTrans * mix(vec3(1.0), ${glslRgb(w.night.bedTint)}, uNight);
            vec3 transmitted = mix(refrAtten, litWaterBody, bodyBlend);

            // B) Continuous Zero-Crossing Secant SSR (smoothly faded across waterfall brink -> zero horizontal seam!)
            vec3 ssrCol = skyReflCol;
            float ssrVis = 0.0;
            float ssrFallFade = 1.0 - smoothstep(0.02, 0.48, vFall);
            if (clearWaterMask > 0.14 && ssrFallFade > 0.01 && uNight < 0.92) {
              vec3 fragViewPos = -vViewPosition;
              vec2 ssrGrad = simGrad * 0.18 + cap.yz * 0.36;
              vec3 simRippleW = vec3(ssrGrad.x, 0.0, ssrGrad.y) * (uBump * 0.48 * waterBumpFade);
              vec3 simViewN = normalize((viewMatrix * vec4(normalize(vec3(-simRippleW.x, 1.0, -simRippleW.z)), 0.0)).xyz);
              vec3 viewRefl = reflect(normalize(fragViewPos), simViewN);
              // Only march rays heading away from or gently along the camera (skip rays pointing straight back at camera)
              if (viewRefl.z < 0.35) {
                float marchSpan = mix(3.2, 2.4, flowMask);
                vec2 prevUv = wScreenUv;
                float prevDz = -0.02;

                for (int s = 1; s <= 8; s++) {
                  float frac = float(s) / 8.0;
                  float tRay = marchSpan * frac * frac + 0.06;
                  vec3 rayPos = fragViewPos + viewRefl * tRay;
                  float rayZ = -rayPos.z;
                  if (rayZ <= uWaterCamNear + 0.05 || rayZ >= uWaterCamFar * 0.88) break;

                  vec4 clipP = uWaterProj * vec4(rayPos, 1.0);
                  vec2 rayUv = (clipP.xy / max(clipP.w, 1e-4)) * 0.5 + 0.5;
                  if (rayUv.x < 0.008 || rayUv.x > 0.992 || rayUv.y < 0.008 || rayUv.y > 0.992) break;

                  vec4 hitTap = texture2D(tWaterBackdrop, rayUv);
                  if (hitTap.a < uWaterCamNear + 0.08 || hitTap.a > uWaterCamFar * 0.82) {
                    prevUv = rayUv;
                    prevDz = -0.05;
                    continue;
                  }

                  float dz = rayZ - hitTap.a;
                  float maxJump = 0.34 + frac * 0.42;
                  // Genuine continuous zero-crossing from air (prevDz <= 0) into surface (dz > 0)!
                  if (prevDz <= 0.0 && dz > 0.0 && dz < maxJump) {
                    float alpha = clamp(-prevDz / max(dz - prevDz, 1e-4), 0.0, 1.0);
                    vec2 finalUv = mix(prevUv, rayUv, alpha);

                    // 3-tap soft liquid reflection filter + orthogonal thin-beam depth-cliff rejection
                    vec2 bOff = uWaterInvRes * (2.2 + frac * 2.6);
                    vec4 tM = texture2D(tWaterBackdrop, finalUv);
                    vec4 t1 = texture2D(tWaterBackdrop, clamp(finalUv + vec2(bOff.x, 0.0), vec2(0.004), vec2(0.996)));
                    vec4 t2 = texture2D(tWaterBackdrop, clamp(finalUv + vec2(0.0, bOff.y), vec2(0.004), vec2(0.996)));
                    float dSpan = max(abs(t1.a - tM.a), abs(t2.a - tM.a));
                    float thinReject = 1.0 - smoothstep(0.14, 0.44, dSpan);
                    vec3 softRefl = tM.rgb * 0.50 + (t1.rgb + t2.rgb) * 0.25;

                    float edgeFade = smoothstep(0.008, 0.09, finalUv.x) * (1.0 - smoothstep(0.91, 0.992, finalUv.x))
                                   * smoothstep(0.008, 0.09, finalUv.y) * (1.0 - smoothstep(0.91, 0.992, finalUv.y));
                    float distFade = 1.0 - smoothstep(0.45, 1.0, frac);
                    float entryConf = 1.0 - smoothstep(maxJump * 0.55, maxJump, dz);
                    ssrCol = min(softRefl, vec3(2.8)) * mix(${glslRgb(w.reflection)}, ${glslRgb(w.night.reflection)}, uNight);
                    ssrVis = edgeFade * distFade * entryConf * thinReject * ssrFallFade;
                    break;
                  }
                  prevUv = rayUv;
                  prevDz = dz;
                }
              }
            }

            // C) Energy-Conserving Physical Fresnel Composite (gracefully fades reflection at 0..6cm wet bank edge!)
            vec3 litFoam = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
            vec3 reflRadiance = mix(skyReflCol * mix(0.62, 0.36, uNight), ssrCol, ssrVis);
            float ssrGain = ssrVis * mix(0.18, 0.12, flowMask) * clearWaterMask * (1.0 - uNight);
            float reflWeight = clamp(fresnel * mix(1.04, 0.82, flowMask) * mix(1.0, 0.28, uNight) + ssrGain, 0.0, mix(0.68, 0.56, flowMask)) * modelEdge;
            vec3 clearComposite = mix(transmitted, reflRadiance, reflWeight);

            reflectedLight.directDiffuse = mix(clearComposite, litFoam, foam);
            reflectedLight.indirectDiffuse = vec3(0.0);
            reflectedLight.indirectSpecular *= (0.28 + 0.72 * foam);
          } else {
            reflectedLight.indirectSpecular += skyReflCol * fresnel * mix(0.85, 0.65, uNight);
          }

          // 3. Crisp Sun Sparkle Glints on Live Travelling Wave Crests (zero night white hotspots!)
          vec3 vWorldDirL = normalize(cameraPosition - vWorldPos);
          vec3 reflDir = reflect(-vWorldDirL, worldWaterN);
          float sunAlignW = max(dot(reflDir, normalize(uSunDir)), 0.0);
          float broadGlint = pow(sunAlignW, 95.0) * 0.48;
          float diamondSparkle = pow(sunAlignW, 520.0) * 2.35;
          vec3 glintCol = ${glslRgb(w.glint)};
          reflectedLight.directSpecular += glintCol * (broadGlint + diamondSparkle) * (1.0 - foam * 0.86) * waterBumpFade * modelEdge * (1.0 - uNight);
          reflectedLight.directSpecular *= mix(1.0, 0.38, uNight) * modelEdge;

          // 4. Backlit Aquamarine-Emerald Subsurface Volume Scatter (glows cleanly through wave crests & falls!)
          float backLit = pow(max(dot(vWorldDirL, -normalize(uSunDir)), 0.0), 2.4) * 0.62 + 0.38;
          float crestLift = clamp(simH * 1.2 + 0.45, 0.2, 1.1);
          float subScatter = (smoothstep(0.02, 0.26, dEff) * (0.42 + 0.58 * spectralTrans.g) * crestLift + vFall * 0.80) * (1.0 - foam * 0.82);
          vec3 sssCol = mix(${glslRgb(w.scatter)}, ${glslRgb(w.night.scatter)}, uNight);
          reflectedLight.indirectDiffuse += sssCol * subScatter * backLit;

          // 5. Night: gentle warm lantern spill near the mill
          if (uNight > 0.02) {
            vec3 toMillLantern = vec3(-1.55, 1.75, 0.35) - vWorldPos;
            float lanternDiff = smoothstep(3.2, 0.5, length(toMillLantern)) * 0.08;
            reflectedLight.directDiffuse += ${glslRgb(w.night.lantern)} * lanternDiff * uNight * (1.0 - foam * 0.55);
          }

          // 6. Double-Sided Underwater Underside (Snell's Window + Total Internal Reflection!)
          if (!gl_FrontFacing) {
            vec3 underN = normalize(vec3(wAnalyticGrad.x * 0.35, -1.0, wAnalyticGrad.y * 0.35));
            float cosUnder = clamp(dot(vWorldDirL, underN), 0.0, 1.0);
            float snellMask = smoothstep(0.54, 0.80, cosUnder);
            vec3 snellSky = mix(${glslRgb(w.underwater.window)}, ${glslRgb(w.night.underwater.window)}, uNight);
            vec3 tirCol = mix(${glslRgb(w.underwater.wall)}, ${glslRgb(w.night.underwater.wall)}, uNight);
            float rippleCaustic = smoothstep(0.25, 0.88, frothMask) * (0.45 + 0.55 * snellMask);
            vec3 underCol = mix(tirCol, snellSky, snellMask) + mix(${glslRgb(w.underwater.caustics)}, ${glslRgb(w.night.underwater.caustics)}, uNight) * rippleCaustic * 0.42;
            reflectedLight.directDiffuse = underCol;
            reflectedLight.indirectDiffuse = vec3(0.0);
            reflectedLight.directSpecular *= 0.25;
            reflectedLight.indirectSpecular *= 0.20;
            diffuseColor.a = mix(0.84, 0.52, snellMask) * modelEdge * frontRimFade;
          }
        }`);

  let lights = lightsPatch(w);

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform float uClipRadius;
        uniform sampler2D tWaterSim;
        uniform vec4 uWaterSimBounds;
        uniform float uHasWaterSim;
        attribute float aTurb;
        attribute float aDepth;
        attribute float aFall;
        attribute float aFlow;
        attribute vec2 aRiverUV;
        varying float vTurb;
        varying float vDepth;
        varying float vFall;
        varying float vFlow;
        varying vec2 vRiverUV;
        varying vec3 vWorldPos;
        varying vec2 vWorldXZ;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vTurb = aTurb;
        vDepth = aDepth;
        vFall = aFall;
        vFlow = aFlow;
        vRiverUV = aRiverUV;
        vec3 wpPre = (modelMatrix * vec4(transformed, 1.0)).xyz;
        float rimCalm = 1.0 - smoothstep(uClipRadius - 0.55, uClipRadius, length(wpPre.xz));
        // Real GPU-simulated shallow-water surface displacement (locked strictly to 0 along banks -> zero Z-flicker!)
        float bankFeather = smoothstep(0.06, 0.26, aDepth);
        float simDisp = 0.0;
        if (uHasWaterSim > 0.5) {
          vec2 simUvV = clamp((wpPre.xz - uWaterSimBounds.xy) * uWaterSimBounds.z, vec2(0.004), vec2(0.996));
          float simH = texture2D(tWaterSim, simUvV).r;
          simDisp = clamp(simH, -0.25, 0.25) * 0.006;
        }
        // Quiet, flat, glass-smooth river surface (zero periodic sine waves or geometry wobble!)
        float dy = simDisp * (1.0 - aFall) * rimCalm * bankFeather;
        transformed.y += dy;
        wpPre.y += dy;
        vWorldPos = wpPre;
        vWorldXZ = wpPre.xz;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform float uNight;
        uniform vec3 uSunDir;
        uniform vec4 uPlayerWaterPos;
        uniform vec4 uPlayerWaterVel;
        uniform vec3 uPlayerWakePos;
        uniform sampler2D tWaterBackdrop;
        uniform float uWaterCamNear;
        uniform float uWaterCamFar;
        uniform vec2 uWaterInvRes;
        uniform mat4 uWaterProj;
        uniform float uHasWaterBackdrop;
        uniform sampler2D tWaterSim;
        uniform sampler2D tWaterFlowObs;
        uniform vec4 uWaterSimBounds;
        uniform float uHasWaterSim;
        uniform float uFallScroll;
        uniform vec3 uDeep;
        uniform vec3 uMid;
        uniform vec3 uShallow;
        uniform vec3 uFoam;
        uniform float uBump;
        uniform float uFlowSpeed;
        uniform float uClipRadius;
        varying float vTurb;
        varying float vDepth;
        varying float vFall;
        varying float vFlow;
        varying vec2 vRiverUV;
        varying vec3 vWorldPos;
        varying vec2 vWorldXZ;

        float wHash(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.53);
          return fract(p.x * p.y);
        }

        vec2 wHash2(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.xx + p3.yz) * p3.zy);
        }

        float wNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(wHash(i), wHash(i + vec2(1.0, 0.0)), f.x),
            mix(wHash(i + vec2(0.0, 1.0)), wHash(i + vec2(1.0, 1.0)), f.x),
            f.y
          );
        }

        // Periodic noise along y for seamless waterfall curtains
        float wNoiseY(vec2 p, float period) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float y0 = mod(i.y, period);
          float y1 = mod(i.y + 1.0, period);
          return mix(
            mix(wHash(vec2(i.x, y0)), wHash(vec2(i.x + 1.0, y0)), f.x),
            mix(wHash(vec2(i.x, y1)), wHash(vec2(i.x + 1.0, y1)), f.x),
            f.y
          );
        }

        // Fast isotropic domain-warped frothy river foam (ZERO |p|*grad(flow) starbursts around boulders!):
        // Flow-map advection adv0/adv1 already stretches & curves foam naturally along streamlines!
        vec2 evalRiverFroth(vec2 p, float detailW) {
          float w1 = wNoise(p * 3.4);
          float w2 = wNoise(p * 7.6 + vec2(w1 * 1.55 - 0.75, -w1 * 1.25 + 0.60));
          float w3 = wNoise(p * 15.2 - vec2(w2 * 1.20, w1 * 1.35));
          // Organic feathery whitewater lace + soft aerated clouds
          float ridge = 1.0 - abs(w2 * 2.0 - 1.0);
          ridge = ridge * ridge * (0.65 + 0.35 * w3);
          float fine = detailW > 0.02
            ? mix(0.5, wNoise(p * 30.0 + vec2(w1 * 1.8, w2 * 1.8)) * 0.60 + wNoise(p * 58.0) * 0.40, detailW)
            : 0.5;
          float froth = clamp(w1 * 0.36 + w2 * 0.34 + ridge * 0.30 + (fine - 0.5) * 0.28, 0.0, 1.0);
          return vec2(froth, fine);
        }

        // Smooth 2D gradient noise with analytic (value, d/dx, d/dy) — ZERO periodic sine stripes or grid patterns!
        vec3 wNoiseGrad(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          vec2 du = 6.0 * f * (1.0 - f);
          float a = wHash(i);
          float b = wHash(i + vec2(1.0, 0.0));
          float c = wHash(i + vec2(0.0, 1.0));
          float d = wHash(i + vec2(1.0, 1.0));
          float k0 = a;
          float k1 = b - a;
          float k2 = c - a;
          float k3 = a - b - c + d;
          float val = k0 + k1 * u.x + k2 * u.y + k3 * u.x * u.y;
          vec2 grad = du * vec2(k1 + k3 * u.y, k2 + k3 * u.x);
          return vec3(val, grad);
        }

        // Organic, stripe-free quiet river water micro-surface (multi-octave rotated fBM with analytic gradients!)
        // Drifts smoothly via flow-map advection — looks purely like real quiet clear water, ZERO stripes!
        vec3 evalCapillaryWaves(vec2 p, vec2 flowDir, float t, float fineW, float flowAmt) {
          // Two rotated isotropic octaves + gentle slow drift -> 100% organic liquid surface, zero stripes!
          const mat2 R1 = mat2( 0.80, -0.60,  0.60,  0.80);
          const mat2 R2 = mat2(-0.52,  0.85, -0.85, -0.52);

          vec2 drift1 = flowDir * (-t * mix(0.06, 0.22, flowAmt));
          vec2 drift2 = vec2(-flowDir.y, flowDir.x) * (t * 0.08) + flowDir * (-t * mix(0.09, 0.30, flowAmt));

          vec3 o1 = wNoiseGrad(p * 3.6 + drift1);
          vec3 o2 = wNoiseGrad((R1 * p) * 7.4 + drift2 + vec2(4.7, -3.1));
          vec3 o3 = fineW > 0.02
            ? wNoiseGrad((R2 * p) * 14.5 - drift1 * 1.4 + vec2(-2.9, 6.3))
            : vec3(0.5, 0.0, 0.0);

          // Rotate gradients back to world XZ (explicit transpose for zero-cost universal GLSL safety)
          const mat2 R1T = mat2( 0.80,  0.60, -0.60,  0.80);
          const mat2 R2T = mat2(-0.52, -0.85,  0.85, -0.52);
          vec2 g1 = o1.yz * 0.50;
          vec2 g2 = (R1T * o2.yz) * 0.34;
          vec2 g3 = (R2T * o3.yz) * (0.20 * fineW);

          float h = o1.x * 0.52 + o2.x * 0.32 + o3.x * (0.16 * fineW) + 0.08 * (1.0 - fineW);
          float amp = mix(0.32, 0.82, flowAmt);
          return vec3(h, (g1 + g2 + g3) * amp);
        }

        // Single-pass world-space prismatic caustic web (R/G/B chromatic dispersion, zero pow()!)
        vec3 evalCausticPrism(vec2 p, float t) {
          vec2 p1 = p + vec2(t * 0.22, -t * 0.38);
          vec2 p2 = mat2(0.80, -0.60, 0.60, 0.80) * p * 1.34 + vec2(-t * 0.26, t * 0.20);
          float s1 = sin(p1.x + sin(p1.y * 1.15 + t * 0.62)) + cos(p1.y + cos(p1.x * 1.12 - t * 0.54));
          float s2 = sin(p2.x - cos(p2.y * 1.22 - t * 0.68)) + cos(p2.y + sin(p2.x * 1.08 + t * 0.48));
          vec3 w1 = abs(vec3(s1 + 0.12, s1, s1 - 0.12));
          vec3 w2 = abs(vec3(s2 - 0.10, s2, s2 + 0.10));
          vec3 a1 = clamp(1.0 - w1 * 0.58, 0.0, 1.0); a1 *= a1; a1 *= a1;
          vec3 a2 = clamp(1.0 - w2 * 0.58, 0.0, 1.0); a2 *= a2; a2 *= a2;
          return clamp((a1 + a2) * 0.68 + a1 * a2 * 1.55, vec3(0.0), vec3(1.35));
        }`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float rimAngle = atan(vWorldXZ.y, vWorldXZ.x);
        float exactRimR = vWorldXZ.y < 0.0
          ? (uClipRadius + sin(rimAngle * 5.0 + 0.6) * 0.08 + cos(rimAngle * 11.0 - 0.3) * 0.05 + sin(rimAngle * 19.0 + 1.2) * 0.03 + 0.005)
          : uClipRadius;
        if (length(vWorldXZ) > exactRimR) discard;

        // Only render water backfaces (!gl_FrontFacing) when the camera is genuinely UNDERWATER looking up
        // (prevents steep downward-curving waterfall backsides from showing through from upstream!)
        if (!gl_FrontFacing && (cameraPosition.y > vWorldPos.y + 0.02 || vFall > 0.12)) discard;

        // Discard strictly buried tuck-under wings (already below terrain) — including along waterfall flanks so
        // water NEVER pokes out of grassy side banks as a sharp rectangular glass corner!
        if (vDepth < -0.004) discard;

        float turb = clamp(vTurb, 0.0, 1.0);
        float flowMask = clamp(vFlow, 0.0, 1.0);

        // Distance-adaptive anti-aliasing in world space (keeps lively surface ripples readable even from diorama orbit!)
        vec2 wFw = fwidth(vWorldXZ);
        float worldPix = max(wFw.x, wFw.y);
        float fineRippleW = 1.0 - smoothstep(0.022, 0.095, worldPix);
        float waterBumpFade = 1.0 - smoothstep(0.060, 0.220, worldPix);
        float foamDetailW = 1.0 - smoothstep(0.018, 0.075, worldPix);
        float causticFade = 1.0 - smoothstep(0.028, 0.125, worldPix);

        // 1. SAMPLE REAL-TIME GPU SHALLOW-WATER FLUID SIMULATION (height, velocity, advected foam, curvature!)
        vec2 simUv = clamp((vWorldXZ - uWaterSimBounds.xy) * uWaterSimBounds.z, vec2(0.004), vec2(0.996));
        float simH = 0.0;
        float simFoam = 0.0;
        float simCurv = 0.0;
        vec2 simGrad = vec2(0.0);
        vec2 localFlow = vec2(0.0, 0.65 * flowMask);

        if (uHasWaterSim > 0.5) {
          vec4 simC = texture2D(tWaterSim, simUv);
          vec4 foC = texture2D(tWaterFlowObs, simUv);
          simH = simC.r;
          simFoam = simC.b;
          simCurv = simC.a;
          localFlow = foC.rg;

          // Smooth central-difference gradient of live simulated wave heightfield -> true physical wave normals!
          float eps = uWaterSimBounds.w * 1.15;
          float hL = texture2D(tWaterSim, clamp(simUv - vec2(eps, 0.0), vec2(0.002), vec2(0.998))).r;
          float hR = texture2D(tWaterSim, clamp(simUv + vec2(eps, 0.0), vec2(0.002), vec2(0.998))).r;
          float hD = texture2D(tWaterSim, clamp(simUv - vec2(0.0, eps), vec2(0.002), vec2(0.998))).r;
          float hU = texture2D(tWaterSim, clamp(simUv + vec2(0.0, eps), vec2(0.002), vec2(0.998))).r;
          simGrad = vec2(hR - hL, hU - hD) * 4.2;
        }
        float localSpd = length(localFlow);
        vec2 flowDir = localSpd > 0.03 ? (localFlow / localSpd) : vec2(-0.32, 0.95);

        // 2. WORLD-SPACE FLOW-ADVECTED ORGANIC MICRO-RIPPLES (dual-phase flow-map -> zero UV seam, zero stripes!)
        float ph = uTime * uFlowSpeed;
        float ph0 = fract(ph);
        float ph1 = fract(ph + 0.5);
        float phMix = abs(2.0 * ph0 - 1.0); // smooth triangle blend (constant amplitude, zero pulsing!)
        vec2 adv0 = vWorldXZ - localFlow * (ph0 * 0.72);
        vec2 adv1 = vWorldXZ - localFlow * (ph1 * 0.72) + vec2(2.37, -1.83);

        float flowAmt = max(flowMask * 0.55, clamp(localSpd * 0.95, 0.0, 1.0));
        vec3 cap0 = evalCapillaryWaves(adv0, flowDir, uTime, fineRippleW, flowAmt);
        vec3 cap1 = evalCapillaryWaves(adv1, flowDir, uTime + 1.3, fineRippleW, flowAmt);
        vec3 cap = mix(cap0, cap1, phMix);

        // Combine ultra-smooth PDE wakes with organic stripe-free liquid micro-ripples
        float relief = clamp(mix(cap.x + simH * 0.14, 0.5, vFall * 0.85), 0.0, 1.0);
        vec2 wAnalyticGrad = (simGrad * 0.24 + cap.yz * 0.95) * (1.0 - vFall * 0.75);

        // 3. REALISTIC ORGANIC DEPTH & SPECTRAL BEER-LAMBERT WATER VOLUME
        //    Keep dEff clean & static-anchored at the shoreline (wave wobble fades to 0 near banks -> zero zoom flicker!)
        float shoreCalm = smoothstep(0.02, 0.18, vDepth);
        float dEff = max(0.0, vDepth + (simH * 0.028 + (cap.x - 0.5) * 0.018) * shoreCalm);
        vec3 spectralTrans = exp(-dEff * ${glslRgb(w.absorption)});
        float depthAbsorb = 1.0 - spectralTrans.g;
        vec3 deepBody = mix(uMid, uDeep, smoothstep(0.16, 0.84, depthAbsorb) * (0.92 - 0.24 * turb));
        vec3 body = mix(uShallow, deepBody, smoothstep(0.03, 0.54, 1.0 - spectralTrans.r));
        // Gently darken immediate 0..8cm shoreline meniscus to wet riverbed tone (eliminates neon-cyan 1px edge outline!)
        body *= mix(0.62, 1.0, smoothstep(0.0, 0.10, dEff));
        // Crystal emerald-jade tint in sheltered still rock cove
        body = mix(body, body * ${glslRgb(w.stillTint)}, (1.0 - flowMask) * 0.42);
        // Deep velvety sapphire-indigo at Night
        body *= mix(vec3(1.0), ${glslRgb(w.night.body)}, uNight);

        // 4. SOFT SUNLIT SUBMERGED CAUSTICS (clean natural water clarity, zero PDE ring halos!)
        vec3 vWorldDir = normalize(cameraPosition - vWorldPos);
        if (causticFade > 0.01 && vFall < 0.75) {
          vec2 refrXZ = (vWorldXZ - vWorldDir.xz * (dEff * 0.42) + wAnalyticGrad * (0.03 + dEff * 0.05)) * 3.9;
          float cT = uTime * mix(0.45, 0.85, flowMask);
          vec3 prismCaustic = evalCausticPrism(refrXZ, cT) * ${glslRgb(w.caustics)} * spectralTrans;
          // Fade caustics smoothly to 0 right at the 0..14cm bank edge (thin puddles don't focus light!)
          float causticDepthFade = smoothstep(0.02, 0.16, dEff);
          float causticVis = (1.0 - vFall) * causticFade * causticDepthFade * mix(0.26, 0.34, 1.0 - flowMask) * mix(1.0, 0.28, uNight);
          body += prismCaustic * causticVis;
        }

        // 5. QUIET, CLEAN AERATED FOAM (strictly localized to waterfall plunges & turbulent rocks, zero stripes!)
        float foamEnergy = clamp(simFoam * 0.82 + turb * 0.22 * flowMask, 0.0, 1.0);
        foamEnergy *= smoothstep(0.08, 0.34, foamEnergy + turb * 0.14);

        float frothMask = 0.0;
        float microBub = 0.5;
        if (foamEnergy > 0.02 || vDepth < 0.16) {
          vec2 fr0 = evalRiverFroth(adv0, foamDetailW);
          vec2 fr1 = evalRiverFroth(adv1, foamDetailW);
          vec2 fr = mix(fr0, fr1, phMix);
          frothMask = fr.x;
          microBub = fr.y;
        }

        // Tier A: Soft translucent submerged aerated aqua-turquoise veil under waterfall plunges
        float aeratedVeil = clamp(
          smoothstep(0.22, 0.86, foamEnergy) * (0.22 + 0.44 * frothMask) * flowMask,
          0.0, 0.46
        );
        vec3 veilCol = mix(uShallow, uFoam, 0.46) * mix(vec3(1.0), ${glslRgb(w.night.veil)}, uNight);
        body = mix(body, veilCol, aeratedVeil);

        // Tier B: Soft organic whitewater froth strictly where waterfalls plunge & swirl (clean crystal river everywhere else!)
        float frothAA = max(0.16, fwidth(frothMask) * 1.4);
        float frothThresh = mix(0.92, 0.50, smoothstep(0.20, 0.94, foamEnergy));
        float foam = smoothstep(frothThresh - frothAA, frothThresh + frothAA, frothMask) * smoothstep(0.18, 0.54, foamEnergy) * 0.72;
        foam = max(foam, smoothstep(0.88, 1.0, foamEnergy * (0.45 + 0.62 * frothMask)) * 0.68);

        // Delicate zoom-stable shoreline foam (only where rapids churn, smoothly anti-aliased by worldPix -> zero 1px flicker!)
        float shorePxFade = 1.0 - smoothstep(0.028, 0.095, worldPix);
        float dFw = max(0.018, fwidth(dEff) * 1.6);
        float shoreBand = smoothstep(0.015, 0.045 + dFw, dEff) * (1.0 - smoothstep(0.065, 0.155 + dFw, dEff));
        float shoreLace = smoothstep(0.46, 0.84, frothMask);
        foam = max(foam, shoreBand * shoreLace * (1.0 - vFall) * flowMask * smoothstep(0.20, 0.58, turb) * shorePxFade * 0.52);

        // 6. SMOOTH TRANSLUCENT WATERFALL BACKING (Seamless brink transition, zero sharp horizontal crease!)
        if (vFall > 0.01) {
          vec2 sp = vec2(vRiverUV.x * 7.6, vRiverUV.y * 1.35);
          float sA = wNoiseY(vec2(sp.x, sp.y - uFallScroll), ${FALL_WRAP}.0);
          float sB = wNoiseY(vec2(sp.x * 2.4 + 4.1, sp.y * 2.0 - uFallScroll * 1.75), ${FALL_WRAP * 2}.0);
          float sC = wNoiseY(vec2(sp.x * 4.8 - 2.3, sp.y * 2.9 - uFallScroll * 2.40), ${FALL_WRAP * 3}.0);
          float strands = sA * 0.46 + sB * 0.34 + sC * 0.20;

          // Smooth C1 blend across the curving brink so upper turquoise river flows seamlessly into the cascade!
          float fallBlend = smoothstep(0.03, 0.72, vFall);
          float ribbonTh = mix(0.68, 0.48, turb);
          float ribbonW = max(0.16, fwidth(strands) * 1.4);
          // Delicate aerated crest shimmer softening the geometric turn from flat river into vertical fall
          float crestSoft = smoothstep(0.04, 0.32, vFall) * (1.0 - smoothstep(0.32, 0.78, vFall));
          float crestFroth = smoothstep(0.46, 0.80, strands) * crestSoft * 0.36;
          float waterfallFoam = max(smoothstep(ribbonTh, ribbonTh + ribbonW, strands) * fallBlend * 0.56, crestFroth);
          wAnalyticGrad += vec2((sB - 0.5) * 1.1, (sC - 0.5) * 0.45) * fallBlend;
          // Gentle shift into rich sunlit emerald-teal liquid depth (no sudden dark horizontal bar at the lip!)
          vec3 fallCore = mix(uMid * ${glslRgb(w.fallFace.deep)}, uShallow * ${glslRgb(w.fallFace.shallow)}, smoothstep(0.22, 0.78, strands))
                        * mix(1.0, 0.34, uNight);
          body = mix(body, fallCore, fallBlend * 0.50);
          foam = max(foam * (1.0 - fallBlend * 0.65), waterfallFoam);
        }

        // 7. EXTRA FINE INTERACTIVE WADING CAPILLARY COLLAR (complements the real PDE bow-wave & V-wake!)
        if (uPlayerWaterPos.w > 0.01) {
          vec2 toP = vWorldXZ - uPlayerWaterPos.xz;
          float distP = length(toP);
          if (distP < 1.35) {
            float wadeAmt = uPlayerWaterPos.w;
            float moveSpd = clamp(uPlayerWaterVel.y * 0.85, 0.0, 1.35);
            float splashP = uPlayerWaterVel.w;
            vec2 dirP = toP / max(distP, 0.001);
            // High-frequency crisp capillary rings right next to legs (finer than 6.9cm PDE grid!)
            float ringEnv = exp(-distP * 3.1) * smoothstep(0.03, 0.12, distP) * wadeAmt;
            float ripAmp = (0.28 + moveSpd * 0.75 + splashP * 1.1) * ringEnv;
            wAnalyticGrad += dirP * (sin(distP * 40.0 - uTime * 9.5) + 0.5 * sin(distP * 24.0 - uTime * 6.5)) * ripAmp * 1.45;
            // Delicate lacy leg collar + subtle expanding splash ring on entry/landing
            float legCollar = smoothstep(0.07, 0.14, distP) * (1.0 - smoothstep(0.15, 0.30, distP));
            float splashRingR = 0.14 + (1.0 - splashP) * 0.62;
            float splashRing = exp(-pow((distP - splashRingR) / 0.075, 2.0)) * splashP * smoothstep(0.0, 0.18, splashP);
            float splashFroth = splashRing * smoothstep(0.24, 0.72, frothMask) * 0.38;
            foam = max(foam, max(legCollar * smoothstep(0.30, 0.76, frothMask) * wadeAmt * (0.25 + moveSpd * 0.45), splashFroth));
          }
        }
        foam = clamp(foam, 0.0, 1.0);

        // 8. SMOOTH CONTINUOUS BACKDROP THICKNESS & ZERO-FLICKER SHORELINE FEATHERING
        vec2 wScreenUv = clamp(gl_FragCoord.xy * uWaterInvRes, vec2(0.001), vec2(0.999));
        float wFragViewZ = vViewPosition.z;
        vec4 wCenterTap = uHasWaterBackdrop > 0.5
          ? texture2D(tWaterBackdrop, wScreenUv)
          : vec4(0.0, 0.0, 0.0, wFragViewZ + dEff);
        float wSceneViewZ = wCenterTap.a;
        float wRawThick = wSceneViewZ - wFragViewZ;
        // C1-continuous depth confidence (eliminates binary 0/1 snap flicker on 520px backdrop texels during zoom!)
        float wValidDepth = smoothstep(uWaterCamNear + 0.04, uWaterCamNear + 0.14, wSceneViewZ)
                          * (1.0 - smoothstep(uWaterCamFar * 0.84, uWaterCamFar * 0.92, wSceneViewZ))
                          * smoothstep(-0.015, 0.055, wRawThick);
        float wPhysThick = mix(dEff, max(0.0, wRawThick), wValidDepth);

        // Soft zoom-stable boulder/pier contact foam (only on turbulent flowing water, smoothly distance-faded -> zero flicker!)
        float edgeFeatherW = max(0.085, fwidth(dEff) * 2.2);
        float modelEdge = smoothstep(0.003, edgeFeatherW, dEff);
        float depthContact = (1.0 - smoothstep(0.018, 0.095 + worldPix * 1.4, wPhysThick))
                           * smoothstep(0.008, 0.036, wPhysThick)
                           * (1.0 - vFall) * modelEdge * wValidDepth * shorePxFade;
        foam = clamp(max(foam, depthContact * smoothstep(0.46, 0.84, frothMask) * flowMask * smoothstep(0.18, 0.55, turb) * 0.48), 0.0, 1.0);

        // 3D subsurface-tinted bubble foam color (aqua troughs -> crisp sunlit ivory crests, moonlit at Night)
        vec3 frothBase = mix(${glslRgb(w.froth)}, uFoam, smoothstep(0.20, 0.82, microBub * 0.55 + frothMask * 0.45));
        vec3 froth = frothBase * mix(vec3(1.0), ${glslRgb(w.night.froth)}, uNight);
        diffuseColor.rgb = mix(body, froth, foam);

        float frontRimFade = vWorldXZ.y > 0.0 ? (1.0 - smoothstep(uClipRadius - 0.22, uClipRadius - 0.01, length(vWorldXZ))) : 1.0;
        if (uHasWaterBackdrop > 0.5) {
          // Resolution-independent smooth shoreline alpha (always feathered by modelEdge, even on waterfall flanks!)
          float softDepthEdge = smoothstep(0.0, max(0.068, worldPix * 1.8), wPhysThick);
          float shoreAlpha = modelEdge * mix(1.0, softDepthEdge, wValidDepth * 0.55);
          float fallAlpha = smoothstep(0.04, 0.32, vFall) * modelEdge;
          diffuseColor.a = clamp(max(shoreAlpha, max(foam * 0.96 * modelEdge, fallAlpha)) * frontRimFade, 0.0, 1.0);
        } else {
          float clearAlpha = (1.0 - exp(-dEff * 2.05)) * modelEdge * mix(0.68, 0.76, flowMask);
          float turbidAlpha = clamp(clearAlpha + aeratedVeil * 0.38, 0.0, 0.90);
          diffuseColor.a = clamp(max(turbidAlpha, max(foam * 0.96 * modelEdge, max(vFall * 0.92 * modelEdge, shoreBand * 0.45))) * frontRimFade, 0.0, 1.0);
        }`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        // Mirror-smooth liquid glass (0.035..0.095 on ripples -> matte 0.88 on aerated bubble foam!)
        float waterRough = mix(0.035, 0.095, smoothstep(0.12, 0.72, turb));
        roughnessFactor = mix(mix(waterRough, 0.34, uNight), 0.88, smoothstep(0.16, 0.72, foam));`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        vec3 worldWaterN = vec3(0.0, 1.0, 0.0);
        {
          float bumpScaleW = uBump * waterBumpFade * (0.85 + turb * 0.55) * (1.0 - foam * 0.78);
          vec3 worldRipple = vec3(wAnalyticGrad.x, 0.0, wAnalyticGrad.y) * bumpScaleW;
          worldWaterN = normalize(vec3(-worldRipple.x, 1.0, -worldRipple.z));
          vec3 viewRipple = (viewMatrix * vec4(worldRipple, 0.0)).xyz;
          normal = normalize(normal - viewRipple);
        }`
      )
      .replace('#include <lights_fragment_end>', lights);
  };
  // The values in the shader text (every colour but the body's, the sky chunk), as a key part.
  const textOf = ({ deep, mid, shallow, foam, bump, roughness, envMapIntensity, ...rest }: WaterLook) => JSON.stringify(rest);
  // Dev: the shader text's values are in the key, so a look swap compiles a new program beside the old one.
  material.customProgramCacheKey = import.meta.hot ? () => `water_sim_glass_v13|${lights}|${textOf(w)}` : () => 'water_sim_glass_v13';
  if (import.meta.hot) {
    // Hot swap: body colours, ripple and gloss go on the live material; the other colours and the
    // sky chunk are shader text, so a change there is a new program.
    watchProgram(
      () => ({ look: look('water.river'), lights: lightsPatch(look('water.river')) }),
      (next) => {
        const recompile = next.lights !== lights || textOf(next.look) !== textOf(w);
        w = next.look;
        lights = next.lights;
        uniforms.uDeep.value.set(w.deep);
        uniforms.uMid.value.set(w.mid);
        uniforms.uShallow.value.set(w.shallow);
        uniforms.uFoam.value.set(w.foam);
        uniforms.uBump.value = w.bump;
        material.roughness = w.roughness;
        material.envMapIntensity = w.envMapIntensity;
        if (recompile) material.needsUpdate = true;
      }
    );
  }

  return {
    material,
    setTime: (t: number) => {
      WATER_ENV_UNIFORMS.uWaterTime.value = t;
      uniforms.uFallScroll.value = (t * WATER_PARAMS.fallSpeed) % FALL_WRAP;
    },
    setLighting: (nightE: number, keyPos: THREE.Vector3) => {
      WATER_ENV_UNIFORMS.uWaterNight.value = nightE;
      WATER_ENV_UNIFORMS.uWaterSunDir.value.copy(keyPos).normalize();
    },
  };
}

/**
 * Adds the water attributes to a UV-mapped strip (mill flume, pour curtain, tailrace) so it can use
 * the same material, and therefore the same colour and foam, as the river.
 */
export function addWaterAttributes(
  geo: THREE.BufferGeometry,
  opts: {
    turb: number | ((along: number) => number);
    fall?: number;
    flow?: number;
    depth: number;
    width: number;
    length: number;
    reversed?: boolean;
  }
): void {
  const uv = geo.attributes.uv;
  const n = uv.count;
  const turb = new Float32Array(n);
  const depth = new Float32Array(n).fill(opts.depth);
  const fall = new Float32Array(n).fill(opts.fall ?? 0);
  const flow = new Float32Array(n).fill(opts.flow ?? 1);
  const ruv = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const along = opts.reversed ? 1 - uv.getY(i) : uv.getY(i);
    turb[i] = typeof opts.turb === 'number' ? opts.turb : opts.turb(along);
    ruv[i * 2] = (uv.getX(i) - 0.5) * opts.width;
    ruv[i * 2 + 1] = along * opts.length;
  }
  geo.setAttribute('aTurb', new THREE.BufferAttribute(turb, 1));
  geo.setAttribute('aDepth', new THREE.BufferAttribute(depth, 1));
  geo.setAttribute('aFall', new THREE.BufferAttribute(fall, 1));
  geo.setAttribute('aFlow', new THREE.BufferAttribute(flow, 1));
  geo.setAttribute('aRiverUV', new THREE.BufferAttribute(ruv, 2));
}
