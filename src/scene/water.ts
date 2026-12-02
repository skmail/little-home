import * as THREE from 'three';
import { WATER_BACKDROP_UNIFORMS } from '../waterPass';

// Shared water surface material for the river, the side pool and the mill race.
// Look taken from the reference, held to three tones: one teal body, a deeper teal where the water is calm
// and deep, and white foam. The surface is chopped (wavelets drawn out along the flow) but the chop is
// shading only. Fall faces are glass-smooth sheets that break into white strands; on the surface, foam goes
// from scattered lace to froth clumps to solid white as the per-vertex turbulence value rises.
// It is a lit standard material, so it takes the key light and the shadow map like every other surface.
// No white comes from shading: white is foam only.
//
// Required geometry attributes:
//   aTurb    float  0 calm .. 1 breaking white water
//   aDepth   float  water depth in world units
//   aFall    float  0 off a fall face .. 1 at mid face
//   aFlow    float  1 flowing river/race .. 0 still sheltered pool (zero directional drift!)
//   aRiverUV vec2   (lateral offset, distance along the flow) in world units

export const WATER_PARAMS = {
  deep: 0x043546,     // deep Plitvice sapphire-emerald abyss
  mid: 0x0d8892,      // vivid crystal jewel-turquoise lagoon
  shallow: 0x62e2cf,  // luminous sunlit tropical aquamarine
  foam: 0xf8fdfd,     // aerated ivory-white seafoam crests
  roughness: 0.045,
  bump: 0.165,
  flowSpeed: 0.26,    // organic boil/eddy cycle rate (zero conveyor-belt sliding!)
  fallSpeed: 1.72,    // silky plunging waterfall strand travel
};

// Shared live water environment uniforms (read by both water.ts and submerged riverbed caustics in terrain.ts!)
export const WATER_ENV_UNIFORMS = {
  uWaterTime: { value: 0 },
  uWaterNight: { value: 0 },
  uWaterSunDir: { value: new THREE.Vector3(10, 13, -7).normalize() },
};

// The strand pattern on a fall face repeats every FALL_WRAP units, so its scroll can wrap and stay exact.
const FALL_WRAP = 64;

export interface WaterMaterial {
  material: THREE.MeshStandardMaterial;
  setTime: (t: number) => void;
  setLighting: (nightE: number, keyPos: THREE.Vector3) => void;
}

export function createWaterMaterial(clipRadius: number): WaterMaterial {
  const uniforms = {
    uTime: WATER_ENV_UNIFORMS.uWaterTime,
    uNight: WATER_ENV_UNIFORMS.uWaterNight,
    uSunDir: WATER_ENV_UNIFORMS.uWaterSunDir,
    tWaterBackdrop: WATER_BACKDROP_UNIFORMS.tWaterBackdrop,
    uWaterCamNear: WATER_BACKDROP_UNIFORMS.uWaterCamNear,
    uWaterCamFar: WATER_BACKDROP_UNIFORMS.uWaterCamFar,
    uWaterInvRes: WATER_BACKDROP_UNIFORMS.uWaterInvRes,
    uWaterProj: WATER_BACKDROP_UNIFORMS.uWaterProj,
    uHasWaterBackdrop: WATER_BACKDROP_UNIFORMS.uHasWaterBackdrop,
    uFallScroll: { value: 0 },
    uDeep: { value: new THREE.Color(WATER_PARAMS.deep) },
    uMid: { value: new THREE.Color(WATER_PARAMS.mid) },
    uShallow: { value: new THREE.Color(WATER_PARAMS.shallow) },
    uFoam: { value: new THREE.Color(WATER_PARAMS.foam) },
    uBump: { value: WATER_PARAMS.bump },
    uFlowSpeed: { value: WATER_PARAMS.flowSpeed },
    uClipRadius: { value: clipRadius },
  };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: WATER_PARAMS.roughness,
    metalness: 0.0,
    envMapIntensity: 1.65,
    transparent: true,
    depthWrite: false,
  });

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform float uClipRadius;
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
        // Organic standing-wave boil on flowing river; completely level mirror surface in sheltered rock cove (aFlow == 0)!
        vec3 wpPre = (modelMatrix * vec4(transformed, 1.0)).xyz;
        float rimCalm = 1.0 - smoothstep(uClipRadius - 0.55, uClipRadius, length(wpPre.xz));
        float wA = sin(dot(position.xz, vec2(3.1, 2.2)) - uTime * 2.5) * cos(dot(position.xz, vec2(-2.4, 3.6)) + uTime * 1.7);
        float wB = sin(dot(position.xz, vec2(-4.4, 2.9)) - uTime * 2.0) * cos(dot(position.xz, vec2(2.8, 4.1)) - uTime * 1.4);
        float swell = wA * 0.62 + wB * 0.38;
        float dy = swell * (0.006 + aTurb * 0.020) * (1.0 - aFall) * rimCalm * aFlow;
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
        uniform sampler2D tWaterBackdrop;
        uniform float uWaterCamNear;
        uniform float uWaterCamFar;
        uniform vec2 uWaterInvRes;
        uniform mat4 uWaterProj;
        uniform float uHasWaterBackdrop;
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
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }
        float wNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(wHash(i), wHash(i + vec2(1.0, 0.0)), f.x),
                     mix(wHash(i + vec2(0.0, 1.0)), wHash(i + vec2(1.0, 1.0)), f.x), f.y);
        }
        // Quintic C2 2D noise with exact analytic gradient (zero 2x2 dFdx quad staircasing on glossy water!)
        vec3 wNoiseGrad(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
          vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
          float a = wHash(i);
          float b = wHash(i + vec2(1.0, 0.0));
          float c = wHash(i + vec2(0.0, 1.0));
          float d = wHash(i + vec2(1.0, 1.0));
          float k1 = b - a;
          float k2 = c - a;
          float k3 = a - b - c + d;
          float val = a + k1 * u.x + k2 * u.y + k3 * u.x * u.y;
          vec2 grad = du * vec2(k1 + k3 * u.y, k2 + k3 * u.x);
          return vec3(val, grad);
        }
        // Same noise, periodic along y with the given period (lattice units).
        float wNoiseY(vec2 p, float period) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float y0 = mod(i.y, period);
          float y1 = mod(i.y + 1.0, period);
          return mix(mix(wHash(vec2(i.x, y0)), wHash(vec2(i.x + 1.0, y0)), f.x),
                     mix(wHash(vec2(i.x, y1)), wHash(vec2(i.x + 1.0, y1)), f.x), f.y);
        }
        // Ultra-fast single-pass prismatic caustic web (R/G/B chromatic dispersion via phase offset, x^4 instead of pow!)
        vec3 evalCausticPrism(vec2 p, float t) {
          vec2 p1 = p + vec2(t * 0.24, -t * 0.44);
          vec2 p2 = mat2(0.80, -0.60, 0.60, 0.80) * p * 1.36 + vec2(-t * 0.30, t * 0.22);
          float s1 = sin(p1.x + sin(p1.y * 1.15 + t * 0.65)) + cos(p1.y + cos(p1.x * 1.12 - t * 0.58));
          float s2 = sin(p2.x - cos(p2.y * 1.22 - t * 0.72)) + cos(p2.y + sin(p2.x * 1.08 + t * 0.52));
          vec3 w1 = abs(vec3(s1 + 0.13, s1, s1 - 0.13));
          vec3 w2 = abs(vec3(s2 - 0.11, s2, s2 + 0.11));
          vec3 a1 = clamp(1.0 - w1 * 0.56, 0.0, 1.0); a1 *= a1; a1 *= a1;
          vec3 a2 = clamp(1.0 - w2 * 0.56, 0.0, 1.0); a2 *= a2; a2 *= a2;
          return clamp((a1 + a2) * 0.72 + a1 * a2 * 1.65, vec3(0.0), vec3(1.45));
        }
        // Standing fine capillary & multi-directional stream ripples + gentle concentric cove rings!
        vec3 evalStandingChop(vec2 p, float t, float fineW, float flowMask) {
          vec2 pA = vec2(p.x * 1.25 + p.y * 0.45, p.y * 0.95 - p.x * 0.35);
          vec2 pB = vec2(p.x * 1.25 - p.y * 0.45, p.y * 0.95 + p.x * 0.35);
          float driftSpd = 0.16 * flowMask;
          float oscAmp = mix(0.06, 0.24, flowMask);
          vec3 w1 = wNoiseGrad(pA * 6.6 + vec2(sin(t * 0.95) * oscAmp, cos(t * 0.72) * (oscAmp * 0.72) - t * driftSpd));
          vec3 w2 = wNoiseGrad(pB * 9.0 + vec2(-cos(t * 0.88) * oscAmp, sin(t * 0.68) * (oscAmp * 0.78) - t * driftSpd * 0.85 + 3.7));
          vec3 w3 = fineW > 0.01
            ? wNoiseGrad(p * vec2(19.0, 16.0) + vec2(w1.x * 0.85 - w2.x * 0.85, -t * (0.28 * flowMask) + 7.1))
            : vec3(0.5, 0.0, 0.0);
          float relief = w1.x * 0.34 + w2.x * 0.34 + w3.x * 0.32 * fineW;
          // Delicate concentric mirror ripples in the sheltered rocky emerald cove (flowMask == 0)!
          vec2 coveGrad = vec2(0.0);
          if (flowMask < 0.5) {
            float rCove = length(p * 1.15);
            float ringPhase = rCove * 16.0 - t * 2.2;
            float ringSlope = cos(ringPhase) * exp(-rCove * 0.85) * 0.38 * (1.0 - flowMask);
            coveGrad = (p / max(rCove, 0.05)) * ringSlope;
          }
          float slopeScale = mix(0.28, 1.05, flowMask);
          vec2 grad = (w1.yz * 0.38 + w2.yz * 0.42 + w3.yz * (0.58 * fineW)) * slopeScale + coveGrad;
          return vec3(relief, grad);
        }
        // Swirling turbulent whitewater foam & froth fields (evaluated with eddy curl & organic breakup!)
        vec2 wFoamFields(vec2 p, float t, float flowMask) {
          vec2 curlOffA = flowMask > 0.01 ? vec2(t * 0.14, -t * 0.18) : vec2(sin(t * 0.35) * 0.04, cos(t * 0.31) * 0.04);
          vec2 curlOffB = flowMask > 0.01 ? vec2(-t * 0.16 + 4.3, t * 0.12 + 2.1) : vec2(cos(t * 0.28) * 0.04 + 4.3, sin(t * 0.33) * 0.04 + 2.1);
          float curlA = wNoise(p * 2.2 + curlOffA);
          float curlB = wNoise(p * 3.8 + curlOffB);
          vec2 eddyWarp = vec2(curlA - 0.5, curlB - 0.5) * mix(0.55, 1.65, flowMask);
          vec2 l = vec2(p.x * 1.05, p.y * 0.72) * 5.2 + eddyWarp * 1.35;
          float r1 = 1.0 - abs(wNoise(l) * 2.0 - 1.0);
          float r2 = 1.0 - abs(wNoise(l * 2.15 + vec2(3.7, -2.1) - eddyWarp * 0.75) * 2.0 - 1.0);
          float lace = r1 * 0.56 + r2 * 0.44;
          vec2 c = p * vec2(5.4, 4.4) + eddyWarp * 1.25;
          float clump = wNoise(c) * 0.56 + wNoise(c * 2.25 + vec2(5.3, -3.1)) * 0.44;
          return vec2(lace, clump);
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

        float turb = clamp(vTurb, 0.0, 1.0);
        vec2 rFw = fwidth(vRiverUV);
        float waterPix = max(rFw.x, rFw.y);
        float grainFade = 1.0 - smoothstep(0.07, 0.22, waterPix * 30.0);
        float fineRippleW = 1.0 - smoothstep(0.07, 0.22, waterPix * 15.5);
        float waterBumpFade = 1.0 - smoothstep(0.07, 0.22, waterPix * 7.5);
        float causticFade = 1.0 - smoothstep(0.06, 0.22, waterPix * 11.0);

        // 1. Standing cross-chop wavelets & cove mirror ripples
        float flowMask = clamp(vFlow, 0.0, 1.0);
        vec3 chop = evalStandingChop(vRiverUV, uTime, fineRippleW, flowMask);
        float relief = mix(chop.x, 0.5, vFall * 0.82);
        vec2 wAnalyticGrad = chop.yz * (1.0 - vFall * 0.72);

        // 2. Smooth cosine-blended, velocity-profiled eddy advection for flowing river; crystal still in cove!
        vec2 wf;
        if (flowMask < 0.01) {
          wf = wFoamFields(vRiverUV, uTime, 0.0);
        } else {
          float chanSpeed = (0.18 + 0.82 * smoothstep(0.04, 0.42, max(0.0, vDepth))) * smoothstep(0.05, 0.55, turb);
          float ph = uTime * uFlowSpeed + wNoise(vRiverUV * 0.45) * 0.42;
          float p0 = fract(ph);
          float p1 = fract(ph + 0.5);
          float wMix = 0.5 + 0.5 * cos(p0 * 6.2831853);
          float drift = (0.08 + chanSpeed * 0.68) * flowMask;
          float latSwirl0 = sin(vRiverUV.y * 2.1 + p0 * 4.2) * 0.14 * (0.30 + turb) * flowMask;
          float latSwirl1 = cos(vRiverUV.y * 2.3 - p1 * 4.2) * 0.14 * (0.30 + turb) * flowMask;
          vec2 f0 = wFoamFields(vec2(vRiverUV.x + latSwirl0, vRiverUV.y - drift * p0), uTime, flowMask);
          vec2 f1 = wFoamFields(vec2(vRiverUV.x + 3.7 + latSwirl1, vRiverUV.y - drift * p1 + 1.9), uTime + 1.7, flowMask);
          float normGain = inversesqrt(wMix * wMix + (1.0 - wMix) * (1.0 - wMix));
          wf = mix(f0, f1, wMix);
          vec2 wMean = vec2(0.60, 0.50);
          wf = wMean + (wf - wMean) * normGain;
        }

        float lace = wf.x;
        float clump = wf.y;
        float grain = grainFade > 0.01 ? mix(0.5, wNoise(vRiverUV * 30.0 + vec2(lace * 1.4, -uTime * (0.28 * flowMask))), grainFade) : 0.5;

        // Organic noise-perturbed water depth for soft feathered shoreline contact
        float edgeWobble = (relief - 0.5) * 0.050 + (clump - 0.5) * 0.032;
        float dEff = max(0.0, vDepth + edgeWobble);

        // 3. TRUE SPECTRAL RGB BEER-LAMBERT ABSORPTION (red absorbs 5x faster than cyan/blue -> Plitvice crystal jewel palette!)
        vec3 spectralTrans = exp(-dEff * vec3(4.35, 1.38, 0.90));
        float depthAbsorb = 1.0 - spectralTrans.g;
        vec3 deepBody = mix(uMid, uDeep, smoothstep(0.18, 0.84, depthAbsorb) * (0.92 - 0.28 * turb));
        vec3 body = mix(uShallow, deepBody, smoothstep(0.04, 0.56, 1.0 - spectralTrans.r));
        // Enrich sheltered emerald cove with crystal jade-aquamarine luminance
        body = mix(body, body * vec3(0.92, 1.12, 1.08), (1.0 - flowMask) * 0.45);
        // Deepen body naturally to velvety midnight-sapphire lagoon at Night
        body *= mix(vec3(1.0), vec3(0.22, 0.32, 0.46), uNight);
        // Subtle optical ripple brightening
        body *= mix(1.0, mix(0.90, 1.15, smoothstep(0.22, 0.80, relief)), mix(0.25, 1.0, flowMask));

        // 4. 3D PARALLAX-REFRACTED CHROMATIC PRISMATIC CAUSTICS (single-pass R/G/B prism web!)
        vec3 vWorldDir = normalize(cameraPosition - vWorldPos);
        if (causticFade > 0.01 && vFall < 0.75) {
          vec2 refrUv = (vRiverUV - vWorldDir.xz * (dEff * 0.48) + wAnalyticGrad * (0.045 + dEff * 0.08)) * 4.4;
          float cT = uTime * mix(0.65, 1.15, flowMask);
          vec3 prismCaustic = evalCausticPrism(refrUv, cT) * vec3(0.95, 1.10, 1.18) * spectralTrans;
          float causticVis = (1.0 - vFall) * causticFade * mix(0.42, 0.54, 1.0 - flowMask) * mix(1.0, 0.34, uNight);
          body += prismCaustic * causticVis;
        }

        // 5. Multi-Tier Seafoam Filigree (soft translucent aqua aeration + lacy sunlit whitewater crests!)
        float foamPattern = clump * 0.54 + lace * 0.46;
        float aeratedVeil = smoothstep(0.10, 0.72, turb) * smoothstep(0.32, 0.78, foamPattern + turb * 0.22) * 0.62
                          + smoothstep(0.36, 0.92, turb) * 0.34;
        aeratedVeil = clamp(aeratedVeil * flowMask, 0.0, 0.78);
        // Night: aerated water is a little lighter than the body (x0.22-0.46), not a pale sheet on it.
        vec3 veilCol = mix(uShallow, uFoam, 0.65) * mix(vec3(1.0), vec3(0.26, 0.36, 0.52), uNight);
        body = mix(body, veilCol, aeratedVeil);

        float laceFw = max(fwidth(lace), 0.002);
        float laceW = max(0.18, laceFw * 1.40);
        float laceTh = mix(0.88, 0.42, turb);
        float foam = smoothstep(laceTh, laceTh + laceW, lace + (grain - 0.5) * 0.34) * smoothstep(0.06, 0.30, turb) * 0.90;
        float frothField = clump * 0.55 + lace * 0.45 + (grain - 0.5) * 0.36;
        float frothW = max(0.20, fwidth(frothField) * 1.40);
        float frothTh = mix(0.92, 0.34, smoothstep(0.32, 0.90, turb));
        foam = max(foam, smoothstep(frothTh, frothTh + frothW, frothField) * mix(0.68, 1.0, smoothstep(0.40, 0.88, turb)));
        foam = max(foam, smoothstep(0.82, 0.99, turb));
        // Delicate organic lapping shoreline meniscus & broken bank foam (glassy quiet in sheltered cove!)
        float shoreBand = smoothstep(0.012, 0.055, dEff) * (1.0 - smoothstep(0.065, 0.175, dEff));
        float shoreLace = smoothstep(0.30 - laceFw, 0.78 + laceFw, lace * 0.56 + clump * 0.44 + (grain - 0.5) * 0.18);
        float shoreMeniscus = shoreBand * (0.16 + 0.68 * shoreLace) * (1.0 - vFall) * mix(0.14, 1.0, flowMask);
        foam = max(foam, shoreMeniscus * (0.48 + 0.38 * smoothstep(0.05, 0.35, turb)));
        // Soft frothy foam rings around rocks & fast banks
        float contactAA = max(0.10, laceFw * 1.4);
        foam = max(foam, (1.0 - smoothstep(0.02, 0.16, dEff)) * smoothstep(0.010, 0.038, dEff) * smoothstep(0.50 - contactAA, 0.50 + contactAA, lace + (grain - 0.5) * 0.22) * smoothstep(0.08, 0.36, turb) * 0.74);
        // Delicate frothy surf near front/back island edge
        float rimZone = smoothstep(uClipRadius - 0.34, uClipRadius - 0.02, length(vWorldXZ));
        foam = max(foam, rimZone * smoothstep(0.46, 0.86, foamPattern + (grain - 0.5) * 0.24) * 0.44);

        // 6. Silky Plunging Waterfall Veils (glossy backlit aqua sheet + multi-layer silver-white plunging strands!)
        vec2 sp = vec2(vRiverUV.x * 8.4, vRiverUV.y * 1.25);
        float strands = wNoiseY(vec2(sp.x, sp.y - uFallScroll), ${FALL_WRAP}.0) * 0.58
                      + wNoiseY(vec2(sp.x * 2.4 + 4.1, sp.y * 2.1 - uFallScroll * 2.0), ${FALL_WRAP * 2}.0) * 0.42;
        float veilTh = mix(0.56, 0.22, turb);
        float veilW = max(0.14, fwidth(strands) * 1.15);
        float veil = smoothstep(veilTh, veilTh + veilW, strands) * smoothstep(0.0, 0.30, vFall);
        // Luminous translucent aquamarine glow right through the curving waterfall lip!
        body = mix(body, vec3(0.24, 0.76, 0.78) * mix(1.0, 0.45, uNight), vFall * (1.0 - veil) * 0.46);
        foam = max(foam * (1.0 - vFall * 0.55), veil);
        foam = clamp(foam, 0.0, 1.0);

        // 3D bubble-shaded seafoam (aqua-tinted bubble troughs -> crisp ivory sunlit crests, moonlit at Night!)
        vec3 frothBase = mix(vec3(0.74, 0.90, 0.92), uFoam, smoothstep(0.18, 0.82, grain));
        // Night: foam has no light to make it white. It stays the lightest tone of the water, as dim moonlit blue.
        vec3 froth = frothBase * mix(vec3(1.0), vec3(0.30, 0.40, 0.56), uNight);
        diffuseColor.rgb = mix(body, froth, foam);

        // TRUE SINGLE-LAYER LIQUID GLASS ALPHA:
        // When backdrop refraction is active, compute exact screen-space water thickness from tWaterBackdrop.a
        // so rocks, bridge piers & banks get sub-millimeter contact feathering AND zero double-ghost refraction!
        vec2 wScreenUv = clamp(gl_FragCoord.xy * uWaterInvRes, vec2(0.001), vec2(0.999));
        float wFragViewZ = vViewPosition.z;
        vec4 wCenterTap = uHasWaterBackdrop > 0.5 ? texture2D(tWaterBackdrop, wScreenUv) : vec4(0.0, 0.0, 0.0, wFragViewZ + dEff);
        float wSceneViewZ = wCenterTap.a;
        // Guard against invalid/cleared depth (e.g. background sky or edge texel) by falling back to analytic dEff
        float wRawThick = wSceneViewZ - wFragViewZ;
        float wValidDepth = (wSceneViewZ > uWaterCamNear + 0.05 && wSceneViewZ < uWaterCamFar * 0.90 && wRawThick > -0.02) ? 1.0 : 0.0;
        float wPhysThick = wValidDepth > 0.5 ? max(0.0, wRawThick) : dEff;
        // Pixel-exact depth-buffer contact foam collar right where boulders, bridge piers & banks pierce the water!
        float modelEdge = smoothstep(0.0, 0.048, dEff);
        float depthContact = (1.0 - smoothstep(0.006, 0.072, wPhysThick)) * smoothstep(0.003, 0.020, wPhysThick) * (1.0 - vFall) * modelEdge * wValidDepth;
        float depthCollarFoam = depthContact * smoothstep(0.32, 0.76, lace * 0.58 + clump * 0.42 + (grain - 0.5) * 0.22) * mix(0.22, 0.72, flowMask);
        foam = clamp(max(foam, depthCollarFoam), 0.0, 1.0);
        diffuseColor.rgb = mix(body, froth, foam);

        float frontRimFade = vWorldXZ.y > 0.0 ? (1.0 - smoothstep(uClipRadius - 0.22, uClipRadius - 0.01, length(vWorldXZ))) : 1.0;
        if (uHasWaterBackdrop > 0.5) {
          // Feather smoothly 0->1 over the 0..3.4 cm contact meniscus while honoring feathered wing margins (modelEdge)
          // so overlapping river/headrace/eddy layers never show a hard polygon cut!
          float depthEdge = smoothstep(0.0, 0.034, wPhysThick);
          float edgeEdge = modelEdge * max(depthEdge, smoothstep(0.045, 0.14, dEff));
          diffuseColor.a = clamp(max(edgeEdge, max(foam * 0.96, vFall * 0.95)) * frontRimFade, 0.0, 1.0);
        } else {
          float clearAlpha = (1.0 - exp(-dEff * 2.05)) * smoothstep(0.0, 0.070, dEff) * mix(0.68, 0.76, flowMask);
          float turbidAlpha = clamp(clearAlpha + aeratedVeil * 0.38, 0.0, 0.90);
          diffuseColor.a = clamp(max(turbidAlpha, max(foam * 0.96, max(vFall * 0.93, shoreMeniscus * 0.68))) * frontRimFade, 0.0, 1.0);
        }`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        // Glass-slick liquid micro-roughness (0.04..0.11 on clear ripples -> matte 0.88 on bubbly foam!)
        float waterRough = mix(0.04, 0.11, smoothstep(0.10, 0.70, turb));
        // Night: lantern and moon light turned the glass-slick surface into plastic sheets; spread the lobes.
        roughnessFactor = mix(mix(waterRough, 0.35, uNight), 0.88, smoothstep(0.14, 0.72, foam));`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        vec3 worldWaterN = vec3(0.0, 1.0, 0.0);
        {
          float bumpScaleW = uBump * waterBumpFade * (0.95 + turb * 0.75) * (1.0 - foam * 0.75);
          vec3 worldRipple = vec3(wAnalyticGrad.x, 0.0, wAnalyticGrad.y) * bumpScaleW;
          worldWaterN = normalize(vec3(-worldRipple.x, 1.0, -worldRipple.z));
          vec3 viewRipple = (viewMatrix * vec4(worldRipple, 0.0)).xyz;
          normal = normalize(normal - viewRipple);
        }`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        {
          // 1. Physical Schlick Fresnel + Diorama Grazing Sheen (F0 = 0.045 so Hero-angle reflections shimmer naturally!)
          vec3 vDirW = normalize(vViewPosition);
          float ndotv = clamp(dot(normal, vDirW), 0.0, 1.0);
          float fresnelPhys = 0.02 + 0.98 * pow(1.0 - ndotv, 5.0);
          float fresnelArt = 0.045 + 0.955 * pow(1.0 - ndotv, 3.8);
          float fresnel = mix(fresnelPhys, fresnelArt, 0.55) * (1.0 - foam * 0.92);
          vec3 skyReflCol = mix(vec3(0.58, 0.82, 0.92), vec3(0.08, 0.16, 0.34), uNight);

          // 2. TRUE SINGLE-LAYER LIQUID GLASS REFRACTION + REAL-TIME 4-STEP L2-CACHED SSR!
          if (uHasWaterBackdrop > 0.5) {
            float clearWaterMask = (1.0 - foam) * (1.0 - vFall * 0.62);

            // A) Thickness-Coupled 2-Tap Chromatic Liquid Refraction (reuses wCenterTap -> only 2 extra fetches!)
            //    Displacement starts smoothly at 0.0 right at rock/pier/bank contact (zero halos!)
            float thickScale = smoothstep(0.012, 0.16, wPhysThick) * (0.28 + 0.72 * smoothstep(0.06, 0.48, wPhysThick));
            float refrStrength = 0.011 * thickScale * clearWaterMask * waterBumpFade * mix(0.75, 1.15, flowMask);
            vec2 rawRefr = vec2(wAnalyticGrad.x, wAnalyticGrad.y) * refrStrength;
            vec2 refrDir = rawRefr / (1.0 + length(rawRefr) * 65.0);

            vec2 uvA = clamp(wScreenUv + refrDir * 0.86, vec2(0.002), vec2(0.998));
            vec2 uvB = clamp(wScreenUv + refrDir * 1.16, vec2(0.002), vec2(0.998));

            vec4 tapA = texture2D(tWaterBackdrop, uvA);
            vec4 tapB = texture2D(tWaterBackdrop, uvB);

            // Smooth foreground-occluder depth guard: never snaps or bleeds boulders/posts in front of water!
            float okA = smoothstep(wFragViewZ - 0.015, wFragViewZ + 0.055, tapA.a);
            float okB = smoothstep(wFragViewZ - 0.015, wFragViewZ + 0.055, tapB.a);
            vec3 colA = mix(wCenterTap.rgb, tapA.rgb, okA);
            vec3 colB = mix(wCenterTap.rgb, tapB.rgb, okB);
            vec3 refrCol = vec3(colA.r, mix(colA.g, colB.g, 0.45), colB.b);

            float refrViewZ = mix(wCenterTap.a, tapA.a, okA);
            float refrThick = (refrViewZ > uWaterCamNear + 0.05 && refrViewZ < uWaterCamFar * 0.90)
              ? max(0.0, refrViewZ - wFragViewZ)
              : wPhysThick;
            float optDepth = max(refrThick * 0.90, dEff * 0.65);

            // True Spectral RGB Beer-Lambert Transmittance through the actual refracted riverbed!
            vec3 glassTrans = exp(-optDepth * vec3(3.65, 1.22, 0.76));
            vec3 litWaterBody = (reflectedLight.directDiffuse + reflectedLight.indirectDiffuse);
            float bodyBlend = clamp((1.0 - glassTrans.g) * 0.74 + aeratedVeil * 0.62 + vFall * 0.68, 0.0, 0.94);
            vec3 refrAtten = refrCol * glassTrans * mix(vec3(1.0), vec3(0.34, 0.44, 0.56), uNight);
            vec3 transmitted = mix(refrAtten, litWaterBody, bodyBlend);

            // B) Real-Time 4-Step Quadratic Jittered Screen-Space Reflections (SSR, L2-cached 560px!)
            //    Reflects stone bridge arch, spinning watermill wheel, glowing night windows, overhanging ferns & spruce trees!
            vec3 ssrCol = skyReflCol;
            float ssrVis = 0.0;
            if (clearWaterMask > 0.16 && vFall < 0.25) {
              vec3 fragViewPos = -vViewPosition;
              vec3 flatViewUp = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
              vec3 ssrNormal = normalize(mix(flatViewUp, normal, mix(0.38, 0.64, flowMask)));
              vec3 viewRefl = reflect(normalize(fragViewPos), ssrNormal);
              float ssrNoise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
              float marchSpan = mix(3.4, 2.6, flowMask);

              for (int s = 0; s < 4; s++) {
                float frac = (float(s) + 0.28 + 0.64 * ssrNoise) / 4.0;
                vec3 rayPos = fragViewPos + viewRefl * (marchSpan * frac * frac + 0.08);
                float rayZ = -rayPos.z;
                if (rayZ <= uWaterCamNear + 0.05 || rayZ >= uWaterCamFar * 0.88) break;

                vec4 clipP = uWaterProj * vec4(rayPos, 1.0);
                vec2 rayUv = (clipP.xy / max(clipP.w, 1e-4)) * 0.5 + 0.5;
                if (rayUv.x < 0.005 || rayUv.x > 0.995 || rayUv.y < 0.005 || rayUv.y > 0.995) break;

                vec4 hitTap = texture2D(tWaterBackdrop, rayUv);
                float dz = rayZ - hitTap.a;
                float hitThick = 0.22 + frac * 0.65;
                if (dz > 0.015 && dz < hitThick && hitTap.a < uWaterCamFar * 0.82) {
                  float edgeFade = smoothstep(0.005, 0.08, rayUv.x) * (1.0 - smoothstep(0.92, 0.995, rayUv.x))
                                 * smoothstep(0.005, 0.08, rayUv.y) * (1.0 - smoothstep(0.92, 0.995, rayUv.y));
                  float distFade = 1.0 - smoothstep(0.55, 1.0, frac);
                  ssrCol = min(hitTap.rgb, vec3(3.0)) * mix(vec3(0.90, 0.96, 0.98), vec3(0.82, 0.88, 0.96), uNight);
                  ssrVis = edgeFade * distFade;
                  break;
                }
              }
            }

            // C) Energy-Conserving Fresnel Liquid Glass Composite:
            //    - Foam keeps full PBR lit foam diffuse
            //    - Clear water blends refracted jewel volume with live SSR (bridge, millwheel, trees, glowing windows!)
            vec3 litFoam = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
            vec3 reflRadiance = mix(skyReflCol * mix(0.56, 0.40, uNight), ssrCol, ssrVis);
            // Physically balanced mirror gain: rich rippling reflections in calm pools, crisp volume in flowing river!
            // Night water is matte: no mirror of the lit mill and bank.
            float ssrMirrorGain = ssrVis * mix(0.36, 0.22, flowMask) * clearWaterMask * (1.0 - uNight);
            float reflWeight = clamp(fresnel * mix(1.35, 1.05, flowMask) * mix(1.0, 0.3, uNight) + ssrMirrorGain, 0.0, 0.84);
            vec3 clearComposite = mix(transmitted, reflRadiance, reflWeight);

            reflectedLight.directDiffuse = mix(clearComposite, litFoam, foam);
            reflectedLight.indirectDiffuse = vec3(0.0);
            reflectedLight.indirectSpecular *= (0.30 + 0.70 * foam);
          } else {
            reflectedLight.indirectSpecular += skyReflCol * fresnel * mix(0.88, 0.72, uNight);
          }

          // 3. Anisotropic Sun/Moon Diamond Sparkle Glints dancing on moving capillary crests!
          vec3 vWorldDirL = normalize(cameraPosition - vWorldPos);
          vec3 reflDir = reflect(-vWorldDirL, worldWaterN);
          float sunAlignW = max(dot(reflDir, normalize(uSunDir)), 0.0);
          float broadGlint = pow(sunAlignW, 140.0) * 0.48;
          float diamondSparkle = pow(sunAlignW, 720.0) * 2.35;
          vec3 glintCol = mix(vec3(1.60, 1.45, 1.14), vec3(0.82, 1.02, 1.52), uNight);
          // No moon glints: at night they clipped to white hotspots.
          reflectedLight.directSpecular += glintCol * (broadGlint + diamondSparkle) * (1.0 - foam * 0.86) * waterBumpFade * (1.0 - uNight);

          // Night water is the darkest surface in the frame: only a soft moon sheen, never a pale satin sheet.
          reflectedLight.directSpecular *= mix(1.0, 0.4, uNight);

          // 4. Backlit Exotic Aquamarine-Jade Subsurface Volume Scatter (glows through waterfall lips & clear swells!)
          float backLit = pow(max(dot(vWorldDirL, -normalize(uSunDir)), 0.0), 2.6) * 0.65 + 0.35;
          float subScatter = (smoothstep(0.02, 0.26, dEff) * (0.45 + 0.55 * spectralTrans.g) + vFall * 0.75) * (1.0 - foam * 0.80);
          vec3 sssCol = mix(vec3(0.04, 0.24, 0.23), vec3(0.008, 0.035, 0.068), uNight);
          reflectedLight.indirectDiffuse += sssCol * subScatter * backLit;

          // 5. Night: warm lantern spill near the mill. The water emits nothing (a glow on the rapids and
          //    falls made them the brightest thing in the night scene).
          if (uNight > 0.02) {
            vec3 toMillLantern = vec3(-1.55, 1.75, 0.35) - vWorldPos;
            float millDist = length(toMillLantern);
            // Warm lantern spill only, no mirror lobe: the lobe made broad orange sheets across the pond.
            float lanternDiff = smoothstep(3.2, 0.5, millDist) * 0.08;
            reflectedLight.directDiffuse += vec3(1.45, 0.72, 0.22) * lanternDiff * uNight * (1.0 - foam * 0.55);
          }
        }`
      );
  };
  material.customProgramCacheKey = () => 'water_glass_v7';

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
 * The pattern travels toward higher v. `reversed` is for a strip whose water runs from uv.y = 1 to 0.
 * `turb` and `fall` take the position along the flow (0 start .. 1 end), for a strip that changes on the way.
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
