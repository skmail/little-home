import * as THREE from 'three';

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
        body *= mix(vec3(1.0), vec3(0.42, 0.58, 0.82), uNight * 0.72);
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
        vec3 veilCol = mix(uShallow, uFoam, 0.65) * mix(vec3(1.0), vec3(0.45, 0.64, 0.85), uNight * 0.72);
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
        vec3 froth = frothBase * mix(vec3(1.0), vec3(0.48, 0.62, 0.84), uNight * 0.72);
        diffuseColor.rgb = mix(body, froth, foam);

        // TRUE BEER-LAMBERT CRYSTAL TRANSPARENCY: glass-clear diamond shallows & cove reveal prismatic riverbed cobbles!
        float clearAlpha = (1.0 - exp(-dEff * 2.05)) * smoothstep(0.0, 0.070, dEff) * mix(0.68, 0.76, flowMask);
        float turbidAlpha = clamp(clearAlpha + aeratedVeil * 0.38, 0.0, 0.90);
        float frontRimFade = vWorldXZ.y > 0.0 ? (1.0 - smoothstep(uClipRadius - 0.22, uClipRadius - 0.01, length(vWorldXZ))) : 1.0;
        diffuseColor.a = clamp(max(turbidAlpha, max(foam * 0.96, max(vFall * 0.93, shoreMeniscus * 0.68))) * frontRimFade, 0.0, 1.0);`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        // Glass-slick liquid micro-roughness (0.04..0.11 on clear ripples -> matte 0.88 on bubbly foam!)
        float waterRough = mix(0.04, 0.11, smoothstep(0.10, 0.70, turb));
        roughnessFactor = mix(waterRough, 0.88, smoothstep(0.14, 0.72, foam));`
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
          // 1. Physical Schlick Fresnel sky/moon reflection (F0 = 0.02, pow 5)
          vec3 vDirW = normalize(vViewPosition);
          float ndotv = clamp(dot(normal, vDirW), 0.0, 1.0);
          float fresnel = (0.02 + 0.98 * pow(1.0 - ndotv, 5.0)) * (1.0 - foam * 0.88);
          vec3 skyReflCol = mix(vec3(0.76, 0.90, 0.96), vec3(0.16, 0.28, 0.50), uNight);
          reflectedLight.indirectSpecular += skyReflCol * fresnel * mix(0.88, 0.72, uNight);

          // 2. Anisotropic Sun/Moon Diamond Sparkle Glints dancing on moving capillary crests!
          vec3 vWorldDirL = normalize(cameraPosition - vWorldPos);
          vec3 reflDir = reflect(-vWorldDirL, worldWaterN);
          float sunAlignW = max(dot(reflDir, normalize(uSunDir)), 0.0);
          float broadGlint = pow(sunAlignW, 140.0) * 0.45;
          float diamondSparkle = pow(sunAlignW, 720.0) * 2.15;
          vec3 glintCol = mix(vec3(1.55, 1.42, 1.12), vec3(0.78, 0.98, 1.48), uNight);
          reflectedLight.directSpecular += glintCol * (broadGlint + diamondSparkle) * (1.0 - foam * 0.86) * waterBumpFade;

          // 3. Backlit Exotic Aquamarine-Jade Subsurface Volume Scatter (glows through waterfall lips & clear swells!)
          float backLit = pow(max(dot(vWorldDirL, -normalize(uSunDir)), 0.0), 2.6) * 0.65 + 0.35;
          float subScatter = (smoothstep(0.02, 0.26, dEff) * (0.45 + 0.55 * spectralTrans.g) + vFall * 0.75) * (1.0 - foam * 0.80);
          vec3 sssCol = mix(vec3(0.04, 0.24, 0.23), vec3(0.008, 0.035, 0.068), uNight);
          reflectedLight.indirectDiffuse += sssCol * subScatter * backLit;

          // 4. Night Magic: Warm Shimmering Mill/Cottage Lantern Reflections + Subtle Bioluminescent Aqua Rapids!
          if (uNight > 0.02) {
            vec3 toMillLantern = vec3(-1.55, 1.75, 0.35) - vWorldPos;
            float millDist = length(toMillLantern);
            vec3 lDir = toMillLantern / max(millDist, 0.05);
            float lanternSpec = pow(max(dot(reflDir, lDir), 0.0), 36.0) * smoothstep(5.8, 0.6, millDist);
            float lanternDiff = smoothstep(4.6, 0.5, millDist) * 0.16;
            reflectedLight.directSpecular += vec3(1.45, 0.72, 0.22) * (lanternSpec * 1.15 + lanternDiff) * uNight * (1.0 - foam * 0.55);

            // Delicate storybook cyan-aqua bioluminescent shimmer inside turbulent night rapids & waterfall plunge!
            float bioMask = (smoothstep(0.28, 0.88, turb) * smoothstep(0.42, 0.82, lace) + vFall * 0.55) * uNight;
            reflectedLight.indirectDiffuse += vec3(0.025, 0.20, 0.25) * bioMask;
          }
        }`
      );
  };
  material.customProgramCacheKey = () => 'water_exotic_v4';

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
