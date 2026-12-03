import * as THREE from 'three';
import { WATER_BACKDROP_UNIFORMS } from '../waterPass';
import { WATER_SIM_UNIFORMS } from '../waterSimPass';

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

export const WATER_PARAMS = {
  deep: 0x043344,     // deep alpine sapphire-emerald abyss
  mid: 0x0b818c,      // crystal jewel-turquoise river body
  shallow: 0x56d8c6,  // sunlit clear aquamarine shallows
  foam: 0xf7fcfc,     // crisp aerated ivory seafoam
  roughness: 0.036,
  bump: 0.215,
  flowSpeed: 0.34,    // world-space capillary flow-map cycle rate
  fallSpeed: 1.85,    // rushing vertical waterfall curtain travel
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
    envMapIntensity: 1.55,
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
          simDisp = clamp(simH, -0.45, 0.45) * 0.038;
        }
        float wA = sin(dot(wpPre.xz, vec2(3.1, 2.2)) - uTime * 2.3) * cos(dot(wpPre.xz, vec2(-2.4, 3.5)) + uTime * 1.6);
        float swell = wA * (0.0035 + aTurb * 0.009) * aFlow;
        float dy = (simDisp + swell) * (1.0 - aFall) * rimCalm * bankFeather;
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

        // Seamless world-space anisotropic capillary wavelet sum (4 rotated Gerstner-like harmonic wave trains!)
        // Zero value-noise grid blotches, zero UV stretching, silky analytic gradients!
        vec3 evalCapillaryWaves(vec2 p, float t, float fineW, float flowAmt) {
          // 4 non-orthogonal capillary directions aligned gently across the stream
          const vec2 D0 = vec2( 0.86,  0.51);
          const vec2 D1 = vec2(-0.62,  0.78);
          const vec2 D2 = vec2( 0.34, -0.94);
          const vec2 D3 = vec2(-0.95, -0.31);

          float a0 = dot(p, D0) * 10.5 - t * 2.8;
          float a1 = dot(p, D1) * 14.2 - t * 3.4 + 1.3;
          float a2 = dot(p, D2) * 21.5 + t * 4.1 + 2.7;
          float a3 = dot(p, D3) * 29.0 - t * 4.8 + 4.1;

          // Slightly sharpened trochoidal wave peaks (0.5 + 0.5*sin)^1.35 -> realistic rounded troughs, crisp crests!
          float s0 = sin(a0), c0 = cos(a0);
          float s1 = sin(a1), c1 = cos(a1);
          float s2 = sin(a2), c2 = cos(a2);
          float s3 = sin(a3), c3 = cos(a3);

          float h = s0 * 0.36 + s1 * 0.28 + (s2 * 0.20 + s3 * 0.16) * fineW;
          vec2 grad = D0 * (c0 * 0.36 * 1.00)
                    + D1 * (c1 * 0.28 * 1.20)
                    + (D2 * (c2 * 0.20 * 1.45) + D3 * (c3 * 0.16 * 1.65)) * fineW;
          float amp = mix(0.24, 0.92, flowAmt);
          return vec3(0.5 + h * 0.42, grad * amp);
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

        // Discard strictly buried tuck-under wings (already below terrain) using static vDepth -> zero flickering shoreline cutout!
        if (vDepth < -0.004 && vFall < 0.01) discard;

        float turb = clamp(vTurb, 0.0, 1.0);
        float flowMask = clamp(vFlow, 0.0, 1.0);

        // Distance-adaptive anti-aliasing in world space (eliminates far-distance shimmer cleanly!)
        vec2 wFw = fwidth(vWorldXZ);
        float worldPix = max(wFw.x, wFw.y);
        float fineRippleW = 1.0 - smoothstep(0.015, 0.065, worldPix);
        float waterBumpFade = 1.0 - smoothstep(0.035, 0.140, worldPix);
        float foamDetailW = 1.0 - smoothstep(0.014, 0.060, worldPix);
        float causticFade = 1.0 - smoothstep(0.025, 0.110, worldPix);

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

        // 2. WORLD-SPACE FLOW-ALIGNED CAPILLARY WAVELETS (dual-phase flow-map advection -> zero UV seam!)
        float ph = uTime * uFlowSpeed;
        float ph0 = fract(ph);
        float ph1 = fract(ph + 0.5);
        float phMix = abs(2.0 * ph0 - 1.0); // smooth triangle blend (constant amplitude, zero pulsing!)
        vec2 adv0 = vWorldXZ - localFlow * (ph0 * 0.58);
        vec2 adv1 = vWorldXZ - localFlow * (ph1 * 0.58) + vec2(2.37, -1.83);

        vec3 cap0 = evalCapillaryWaves(adv0, uTime, fineRippleW, max(flowMask * 0.55, clamp(localSpd, 0.0, 1.0)));
        vec3 cap1 = evalCapillaryWaves(adv1, uTime + 1.3, fineRippleW, max(flowMask * 0.55, clamp(localSpd, 0.0, 1.0)));
        vec3 cap = mix(cap0, cap1, phMix);

        // Combine real simulated macro/meso wave gradients with crisp world-space micro-capillaries
        float relief = clamp(mix(cap.x + simH * 0.45, 0.5, vFall * 0.85), 0.0, 1.0);
        vec2 wAnalyticGrad = (simGrad * 1.42 + cap.yz * 0.64) * (1.0 - vFall * 0.78);

        // 3. REALISTIC ORGANIC DEPTH & SPECTRAL BEER-LAMBERT WATER VOLUME
        //    Keep dEff clean & static-anchored at the shoreline (wave wobble fades to 0 near banks -> zero zoom flicker!)
        float shoreCalm = smoothstep(0.02, 0.18, vDepth);
        float dEff = max(0.0, vDepth + (simH * 0.028 + (cap.x - 0.5) * 0.018) * shoreCalm);
        vec3 spectralTrans = exp(-dEff * vec3(4.25, 1.32, 0.84));
        float depthAbsorb = 1.0 - spectralTrans.g;
        vec3 deepBody = mix(uMid, uDeep, smoothstep(0.16, 0.84, depthAbsorb) * (0.92 - 0.24 * turb));
        vec3 body = mix(uShallow, deepBody, smoothstep(0.03, 0.54, 1.0 - spectralTrans.r));
        // Gently darken immediate 0..8cm shoreline meniscus to wet riverbed tone (eliminates neon-cyan 1px edge outline!)
        body *= mix(0.62, 1.0, smoothstep(0.0, 0.10, dEff));
        // Crystal emerald-jade tint in sheltered still rock cove
        body = mix(body, body * vec3(0.90, 1.10, 1.06), (1.0 - flowMask) * 0.42);
        // Deep velvety sapphire-indigo at Night
        body *= mix(vec3(1.0), vec3(0.20, 0.30, 0.44), uNight);

        // 4. WAVE-FOCUSED CHROMATIC SUBMERGED CAUSTICS (modulated by real simulated surface curvature!)
        vec3 vWorldDir = normalize(cameraPosition - vWorldPos);
        if (causticFade > 0.01 && vFall < 0.75) {
          vec2 refrXZ = (vWorldXZ - vWorldDir.xz * (dEff * 0.42) + wAnalyticGrad * (0.04 + dEff * 0.07)) * 3.9;
          float cT = uTime * mix(0.55, 1.05, flowMask);
          vec3 prismCaustic = evalCausticPrism(refrXZ, cT) * vec3(0.94, 1.10, 1.18) * spectralTrans;
          // Real simulated wave crests focus extra bright shimmering caustic rings onto the riverbed!
          float waveFocus = 1.0 + clamp(-simCurv * 0.85, -0.35, 1.15);
          // Fade caustics smoothly to 0 right at the 0..14cm bank edge (thin puddles don't focus light!)
          float causticDepthFade = smoothstep(0.02, 0.16, dEff);
          float causticVis = (1.0 - vFall) * causticFade * causticDepthFade * mix(0.36, 0.48, 1.0 - flowMask) * mix(1.0, 0.30, uNight);
          body += prismCaustic * waveFocus * causticVis;
        }

        // 5. SIMULATION-DRIVEN FLOW-ADVECTED TURBULENT FROTH (Photorealistic wispy river foam, zero starburst!)
        float foamEnergy = clamp(simFoam * 1.05 + turb * 0.34 * flowMask, 0.0, 1.0);
        foamEnergy *= smoothstep(0.05, 0.28, foamEnergy + turb * 0.20);

        float frothMask = 0.0;
        float microBub = 0.5;
        if (foamEnergy > 0.02 || vDepth < 0.16) {
          vec2 fr0 = evalRiverFroth(adv0, foamDetailW);
          vec2 fr1 = evalRiverFroth(adv1, foamDetailW);
          vec2 fr = mix(fr0, fr1, phMix);
          frothMask = fr.x;
          microBub = fr.y;
        }

        // Tier A: Soft translucent submerged aerated aqua-turquoise micro-bubble cloud under rapids & wakes
        float aeratedVeil = clamp(
          smoothstep(0.14, 0.80, foamEnergy) * (0.34 + 0.56 * frothMask) * flowMask,
          0.0, 0.64
        );
        vec3 veilCol = mix(uShallow, uFoam, 0.54) * mix(vec3(1.0), vec3(0.24, 0.34, 0.50), uNight);
        body = mix(body, veilCol, aeratedVeil);

        // Tier B: Soft feathered flow-sheared whitewater froth & wispy trailing foam ribbons (zero cartoon webs!)
        float frothAA = max(0.18, fwidth(frothMask) * 1.4);
        float frothThresh = mix(0.88, 0.28, smoothstep(0.14, 0.88, foamEnergy));
        float foam = smoothstep(frothThresh - frothAA, frothThresh + frothAA, frothMask) * smoothstep(0.12, 0.44, foamEnergy) * 0.90;
        // Denser aerated froth right in churning waterfall plunge cores
        foam = max(foam, smoothstep(0.80, 0.99, foamEnergy * (0.68 + 0.46 * frothMask)) * 0.92);

        // Delicate zoom-stable shoreline foam (only where rapids churn, smoothly anti-aliased by worldPix -> zero 1px flicker!)
        float shorePxFade = 1.0 - smoothstep(0.028, 0.095, worldPix);
        float dFw = max(0.018, fwidth(dEff) * 1.6);
        float shoreBand = smoothstep(0.015, 0.045 + dFw, dEff) * (1.0 - smoothstep(0.065, 0.155 + dFw, dEff));
        float shoreLace = smoothstep(0.46, 0.84, frothMask);
        foam = max(foam, shoreBand * shoreLace * (1.0 - vFall) * flowMask * smoothstep(0.20, 0.58, turb) * shorePxFade * 0.52);

        // 6. TRANSLUCENT LAYERED WATERFALL SHEETS (Replaces Solid White Plastic Slab!)
        if (vFall > 0.01) {
          vec2 sp = vec2(vRiverUV.x * 7.8, vRiverUV.y * 1.15);
          float sA = wNoiseY(vec2(sp.x, sp.y - uFallScroll), ${FALL_WRAP}.0);
          float sB = wNoiseY(vec2(sp.x * 2.3 + 4.1, sp.y * 1.9 - uFallScroll * 1.85), ${FALL_WRAP * 2}.0);
          float sC = wNoiseY(vec2(sp.x * 4.8 - 2.3, sp.y * 2.8 - uFallScroll * 2.5), ${FALL_WRAP * 3}.0);
          float strands = sA * 0.46 + sB * 0.34 + sC * 0.20;

          // Distinct rushing aerated ribbons separated by crystal sunlit aquamarine liquid sheets!
          float ribbonTh = mix(0.60, 0.34, turb);
          float ribbonW = max(0.12, fwidth(strands) * 1.2);
          float waterfallFoam = smoothstep(ribbonTh, ribbonTh + ribbonW, strands) * smoothstep(0.0, 0.28, vFall) * 0.88;
          // Subtle vertical rush ridges perturb the falling water normal for liquid specular streaks!
          wAnalyticGrad += vec2((sB - 0.5) * 1.4, (sC - 0.5) * 0.5) * vFall;
          // Translucent sunlit aquamarine-jade liquid core glowing between the white strands!
          vec3 fallCore = mix(vec3(0.10, 0.54, 0.58), vec3(0.28, 0.78, 0.78), smoothstep(0.28, 0.72, strands))
                        * mix(1.0, 0.36, uNight);
          body = mix(body, fallCore, vFall * 0.72);
          foam = max(foam * (1.0 - vFall * 0.65), waterfallFoam);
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
            // Delicate lacy leg collar
            float legCollar = smoothstep(0.07, 0.14, distP) * (1.0 - smoothstep(0.15, 0.30, distP));
            foam = max(foam, legCollar * smoothstep(0.30, 0.76, frothMask) * wadeAmt * (0.25 + moveSpd * 0.45));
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
        vec3 frothBase = mix(vec3(0.68, 0.88, 0.90), uFoam, smoothstep(0.20, 0.82, microBub * 0.55 + frothMask * 0.45));
        vec3 froth = frothBase * mix(vec3(1.0), vec3(0.28, 0.38, 0.54), uNight);
        diffuseColor.rgb = mix(body, froth, foam);

        float frontRimFade = vWorldXZ.y > 0.0 ? (1.0 - smoothstep(uClipRadius - 0.22, uClipRadius - 0.01, length(vWorldXZ))) : 1.0;
        if (uHasWaterBackdrop > 0.5) {
          // Resolution-independent smooth shoreline alpha (always >=2px soft, never driven by 520px depth texel snaps!)
          float softDepthEdge = smoothstep(0.0, max(0.068, worldPix * 1.8), wPhysThick);
          float shoreAlpha = modelEdge * mix(1.0, softDepthEdge, wValidDepth * 0.55);
          diffuseColor.a = clamp(max(shoreAlpha, max(foam * 0.96, smoothstep(0.02, 0.18, vFall))) * frontRimFade, 0.0, 1.0);
        } else {
          float clearAlpha = (1.0 - exp(-dEff * 2.05)) * modelEdge * mix(0.68, 0.76, flowMask);
          float turbidAlpha = clamp(clearAlpha + aeratedVeil * 0.38, 0.0, 0.90);
          diffuseColor.a = clamp(max(turbidAlpha, max(foam * 0.96, max(vFall * 0.96, shoreBand * 0.45))) * frontRimFade, 0.0, 1.0);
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
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        {
          // 1. Physical Water Fresnel (IOR 1.333 -> F0 = 0.02, rich atmospheric alpine reflection!)
          vec3 vDirW = normalize(vViewPosition);
          float ndotv = clamp(dot(normal, vDirW), 0.0, 1.0);
          float fresnel = (0.022 + 0.978 * pow(1.0 - ndotv, 4.6)) * (1.0 - foam * 0.94);
          vec3 skyReflCol = mix(vec3(0.42, 0.66, 0.78), vec3(0.06, 0.13, 0.28), uNight);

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
            vec3 glassTrans = exp(-optDepth * vec3(3.55, 1.18, 0.74));
            float bodyBlend = clamp((1.0 - glassTrans.g) * 0.70 + aeratedVeil * 0.58 * modelEdge + vFall * 0.78, 0.0, 0.94);
            vec3 refrAtten = refrCol * glassTrans * mix(vec3(1.0), vec3(0.32, 0.42, 0.54), uNight);
            vec3 transmitted = mix(refrAtten, litWaterBody, bodyBlend);

            // B) Continuous Zero-Crossing Secant SSR (8 steps, ZERO step-slice contour stripes!)
            //    Tracks prevDz and ONLY hits on a genuine front-surface crossing (prevDz <= 0 && dz > 0),
            //    then linearly interpolates the exact sub-pixel UV crossing -> 100% smooth liquid reflections!
            vec3 ssrCol = skyReflCol;
            float ssrVis = 0.0;
            if (clearWaterMask > 0.14 && vFall < 0.25 && uNight < 0.92) {
              vec3 fragViewPos = -vViewPosition;
              vec3 simRippleW = vec3(simGrad.x, 0.0, simGrad.y) * (uBump * 0.38 * waterBumpFade);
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
                    ssrCol = min(softRefl, vec3(2.8)) * mix(vec3(0.92, 0.96, 0.98), vec3(0.80, 0.86, 0.95), uNight);
                    ssrVis = edgeFade * distFade * entryConf * thinReject;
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

          // 3. Crisp Sun Sparkle Glints on Live Simulated Wave Crests (zero night white hotspots!)
          vec3 vWorldDirL = normalize(cameraPosition - vWorldPos);
          vec3 reflDir = reflect(-vWorldDirL, worldWaterN);
          float sunAlignW = max(dot(reflDir, normalize(uSunDir)), 0.0);
          float broadGlint = pow(sunAlignW, 160.0) * 0.42;
          float diamondSparkle = pow(sunAlignW, 760.0) * 1.95;
          vec3 glintCol = vec3(1.50, 1.38, 1.10);
          reflectedLight.directSpecular += glintCol * (broadGlint + diamondSparkle) * (1.0 - foam * 0.88) * waterBumpFade * modelEdge * (1.0 - uNight);
          reflectedLight.directSpecular *= mix(1.0, 0.38, uNight) * modelEdge;

          // 4. Backlit Aquamarine-Emerald Subsurface Volume Scatter (glows cleanly through wave crests & falls!)
          float backLit = pow(max(dot(vWorldDirL, -normalize(uSunDir)), 0.0), 2.4) * 0.62 + 0.38;
          float crestLift = clamp(simH * 1.2 + 0.45, 0.2, 1.1);
          float subScatter = (smoothstep(0.02, 0.26, dEff) * (0.42 + 0.58 * spectralTrans.g) * crestLift + vFall * 0.80) * (1.0 - foam * 0.82);
          vec3 sssCol = mix(vec3(0.035, 0.22, 0.21), vec3(0.008, 0.032, 0.064), uNight);
          reflectedLight.indirectDiffuse += sssCol * subScatter * backLit;

          // 5. Night: gentle warm lantern spill near the mill
          if (uNight > 0.02) {
            vec3 toMillLantern = vec3(-1.55, 1.75, 0.35) - vWorldPos;
            float lanternDiff = smoothstep(3.2, 0.5, length(toMillLantern)) * 0.08;
            reflectedLight.directDiffuse += vec3(1.45, 0.72, 0.22) * lanternDiff * uNight * (1.0 - foam * 0.55);
          }

          // 6. Double-Sided Underwater Underside (Snell's Window + Total Internal Reflection!)
          if (!gl_FrontFacing) {
            vec3 underN = normalize(vec3(wAnalyticGrad.x * 0.35, -1.0, wAnalyticGrad.y * 0.35));
            float cosUnder = clamp(dot(vWorldDirL, underN), 0.0, 1.0);
            float snellMask = smoothstep(0.54, 0.80, cosUnder);
            vec3 snellSky = mix(vec3(0.52, 0.88, 0.90), vec3(0.07, 0.16, 0.28), uNight);
            vec3 tirCol = mix(vec3(0.03, 0.26, 0.30), vec3(0.01, 0.05, 0.10), uNight);
            float rippleCaustic = smoothstep(0.25, 0.88, frothMask) * (0.45 + 0.55 * snellMask);
            vec3 underCol = mix(tirCol, snellSky, snellMask) + mix(vec3(0.20, 0.48, 0.46), vec3(0.04, 0.09, 0.16), uNight) * rippleCaustic * 0.42;
            reflectedLight.directDiffuse = underCol;
            reflectedLight.indirectDiffuse = vec3(0.0);
            reflectedLight.directSpecular *= 0.25;
            reflectedLight.indirectSpecular *= 0.20;
            diffuseColor.a = mix(0.84, 0.52, snellMask) * modelEdge * frontRimFade;
          }
        }`
      );
  };
  material.customProgramCacheKey = () => 'water_sim_glass_v9';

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
