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
  deep: 0x0b3e48,
  mid: 0x24747c,
  shallow: 0x5bb5b0,
  foam: 0xf8fbfb,
  roughness: 0.06,
  bump: 0.15,
  flowSpeed: 0.24, // organic boil/eddy cycle rate (no conveyor-belt sliding!)
  fallSpeed: 1.55, // strand travel on a fall face, pattern units per second
};

// The strand pattern on a fall face repeats every FALL_WRAP units, so its scroll can wrap and stay exact.
const FALL_WRAP = 64;

export interface WaterMaterial {
  material: THREE.MeshStandardMaterial;
  setTime: (t: number) => void;
}

export function createWaterMaterial(clipRadius: number): WaterMaterial {
  const uniforms = {
    uTime: { value: 0 },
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
        // Organic standing-wave boil on flowing river; completely level still surface in sheltered rock pool (aFlow == 0)!
        vec2 wxzPre = (modelMatrix * vec4(transformed, 1.0)).xz;
        float rimCalm = 1.0 - smoothstep(uClipRadius - 0.55, uClipRadius, length(wxzPre));
        float wA = sin(dot(position.xz, vec2(3.1, 2.2)) - uTime * 2.4) * cos(dot(position.xz, vec2(-2.4, 3.6)) + uTime * 1.6);
        float wB = sin(dot(position.xz, vec2(-4.2, 2.8)) - uTime * 1.9) * cos(dot(position.xz, vec2(2.7, 3.9)) - uTime * 1.3);
        float swell = wA * 0.62 + wB * 0.38;
        transformed.y += swell * (0.005 + aTurb * 0.018) * (1.0 - aFall) * rimCalm * aFlow;
        vWorldXZ = wxzPre;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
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
        // Standing fine capillary & multi-directional stream ripples (crisp real water, NEVER fat plastic humps!)
        vec3 evalStandingChop(vec2 p, float t, float fineW, float flowMask) {
          // Higher-frequency crossing liquid wavelets + fine capillary surface shimmer
          vec2 pA = vec2(p.x * 1.25 + p.y * 0.45, p.y * 0.95 - p.x * 0.35);
          vec2 pB = vec2(p.x * 1.25 - p.y * 0.45, p.y * 0.95 + p.x * 0.35);
          float driftSpd = 0.14 * flowMask;
          float oscAmp = mix(0.05, 0.24, flowMask);
          vec3 w1 = wNoiseGrad(pA * 6.4 + vec2(sin(t * 0.95) * oscAmp, cos(t * 0.72) * (oscAmp * 0.72) - t * driftSpd));
          vec3 w2 = wNoiseGrad(pB * 8.6 + vec2(-cos(t * 0.88) * oscAmp, sin(t * 0.68) * (oscAmp * 0.78) - t * driftSpd * 0.85 + 3.7));
          vec3 w3 = fineW > 0.01
            ? wNoiseGrad(p * vec2(18.0, 15.0) + vec2(w1.x * 0.85 - w2.x * 0.85, -t * (0.24 * flowMask) + 7.1))
            : vec3(0.5, 0.0, 0.0);
          float relief = w1.x * 0.34 + w2.x * 0.34 + w3.x * 0.32 * fineW;
          // Delicate crisp capillary slopes (zero bulbous plastic/resin bumps!)
          float slopeScale = mix(0.22, 1.0, flowMask);
          vec2 grad = (w1.yz * 0.36 + w2.yz * 0.40 + w3.yz * (0.52 * fineW)) * slopeScale;
          return vec3(relief, grad);
        }
        // Swirling turbulent whitewater foam & froth fields (evaluated with eddy curl & organic breakup!)
        // x: foam lace network (ridged), y: froth clump field.
        vec2 wFoamFields(vec2 p, float t, float flowMask) {
          // Completely stationary micro-breathing in still pool (flowMask == 0); gentle turbulent curl in flowing river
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

        // 1. Standing cross-chop wavelets (still rock pool has zero drift, only ultra-gentle in-place breathing!)
        float flowMask = clamp(vFlow, 0.0, 1.0);
        vec3 chop = evalStandingChop(vRiverUV, uTime, fineRippleW, flowMask);
        float relief = mix(chop.x, 0.5, vFall * 0.82);
        vec2 wAnalyticGrad = chop.yz * (1.0 - vFall * 0.72);

        // 2. Smooth cosine-blended, velocity-profiled eddy advection for flowing river; 100% still in rock pool (flowMask == 0)!
        vec2 wf;
        if (flowMask < 0.01) {
          wf = wFoamFields(vRiverUV, uTime, 0.0);
        } else {
          float chanSpeed = (0.18 + 0.82 * smoothstep(0.04, 0.42, max(0.0, vDepth))) * smoothstep(0.05, 0.55, turb);
          float ph = uTime * uFlowSpeed + wNoise(vRiverUV * 0.45) * 0.42;
          float p0 = fract(ph);
          float p1 = fract(ph + 0.5);
          // Smooth raised-cosine blend: weight on f0 is 0 when p0 wraps (0/1), weight on f1 is 0 when p1 wraps (p0=0.5) -> ZERO cut seams!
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

        // Organic noise-perturbed water depth for soft feathered shoreline contact (ZERO hard polygon cut!)
        float edgeWobble = (relief - 0.5) * 0.050 + (clump - 0.5) * 0.032;
        float dEff = max(0.0, vDepth + edgeWobble);

        // True physical Beer-Lambert optical absorption (crystal-clear mountain water revealing riverbed cobbles!)
        float depthAbsorb = 1.0 - exp(-dEff * 2.55);
        vec3 deepBody = mix(uMid, uDeep, smoothstep(0.18, 0.85, depthAbsorb) * (0.90 - 0.30 * turb));
        vec3 body = mix(uShallow, deepBody, smoothstep(0.06, 0.58, depthAbsorb));
        // Subtle optical ripple brightening & dancing sunlit riverbed caustics
        body *= mix(1.0, mix(0.90, 1.14, smoothstep(0.22, 0.80, relief)), mix(0.25, 1.0, flowMask));
        float caustic = pow(smoothstep(0.62, 0.93, lace), 1.5) * (1.0 - depthAbsorb * 0.45) * (1.0 - vFall) * mix(0.18, 0.34, flowMask);
        body += vec3(0.20, 0.42, 0.40) * caustic;

        // Tier 1 foam: soft, feathered, translucent bubbly seafoam-aqua subsurface veil around rapids & eddies (eliminates hard cow-spots!)
        float foamPattern = clump * 0.54 + lace * 0.46;
        float aeratedVeil = smoothstep(0.10, 0.72, turb) * smoothstep(0.32, 0.78, foamPattern + turb * 0.22) * 0.62
                          + smoothstep(0.36, 0.92, turb) * 0.34;
        aeratedVeil = clamp(aeratedVeil * flowMask, 0.0, 0.78);
        body = mix(body, mix(uShallow, uFoam, 0.68), aeratedVeil);

        // Tier 2 foam: feathery, lacy, micro-bubble-broken whitewater filaments & swirling crests (ZERO hard vinyl cutouts!)
        float laceFw = max(fwidth(lace), 0.002);
        float laceW = max(0.19, laceFw * 1.45);
        float laceTh = mix(0.88, 0.44, turb);
        float foam = smoothstep(laceTh, laceTh + laceW, lace + (grain - 0.5) * 0.34) * smoothstep(0.06, 0.30, turb) * 0.88;
        float frothField = clump * 0.55 + lace * 0.45 + (grain - 0.5) * 0.36;
        float frothW = max(0.21, fwidth(frothField) * 1.45);
        float frothTh = mix(0.92, 0.34, smoothstep(0.32, 0.90, turb));
        foam = max(foam, smoothstep(frothTh, frothTh + frothW, frothField) * mix(0.68, 1.0, smoothstep(0.40, 0.88, turb)));
        foam = max(foam, smoothstep(0.82, 0.99, turb));
        // Delicate organic lapping shoreline meniscus & broken bank foam (soft & quiet in still rock pool!)
        float shoreBand = smoothstep(0.012, 0.055, dEff) * (1.0 - smoothstep(0.065, 0.175, dEff));
        float shoreLace = smoothstep(0.30 - laceFw, 0.78 + laceFw, lace * 0.56 + clump * 0.44 + (grain - 0.5) * 0.18);
        float shoreMeniscus = shoreBand * (0.18 + 0.68 * shoreLace) * (1.0 - vFall) * mix(0.16, 1.0, flowMask);
        foam = max(foam, shoreMeniscus * (0.48 + 0.38 * smoothstep(0.05, 0.35, turb)));
        // Soft frothy foam rings around rocks & fast banks
        float contactAA = max(0.10, laceFw * 1.4);
        foam = max(foam, (1.0 - smoothstep(0.02, 0.16, dEff)) * smoothstep(0.010, 0.038, dEff) * smoothstep(0.50 - contactAA, 0.50 + contactAA, lace + (grain - 0.5) * 0.22) * smoothstep(0.08, 0.36, turb) * 0.74);
        // Delicate frothy surf near front/back island edge (no flat opaque bar!)
        float rimZone = smoothstep(uClipRadius - 0.34, uClipRadius - 0.02, length(vWorldXZ));
        foam = max(foam, rimZone * smoothstep(0.46, 0.86, foamPattern + (grain - 0.5) * 0.24) * 0.44);

        // Fall face: pouring crystal sheet breaking into luminous whitewater strands!
        vec2 sp = vec2(vRiverUV.x * 8.0, vRiverUV.y * 1.2);
        float strands = wNoiseY(vec2(sp.x, sp.y - uFallScroll), ${FALL_WRAP}.0) * 0.6
                      + wNoiseY(vec2(sp.x * 2.3 + 4.1, sp.y * 2.0 - uFallScroll * 2.0), ${FALL_WRAP * 2}.0) * 0.4;
        float veilTh = mix(0.58, 0.24, turb);
        float veilW = max(0.14, fwidth(strands) * 1.15);
        float veil = smoothstep(veilTh, veilTh + veilW, strands) * smoothstep(0.0, 0.32, vFall);
        foam = max(foam * (1.0 - vFall * 0.55), veil);
        foam = clamp(foam, 0.0, 1.0);

        // Crisp textured frothy whitewater
        vec3 froth = uFoam * (0.86 + 0.14 * smoothstep(0.22, 0.78, grain));
        diffuseColor.rgb = mix(body, froth, foam);
        // TRUE BEER-LAMBERT TRANSPARENCY: clear mountain stream reveals sunlit limestone cobbles underneath;
        // opacity rises smoothly with depth (max 0.74 in deep clear pools) and hits 0.96 on whitewater foam!
        float clearAlpha = (1.0 - exp(-dEff * 2.15)) * smoothstep(0.0, 0.075, dEff) * 0.74;
        float turbidAlpha = clamp(clearAlpha + aeratedVeil * 0.36, 0.0, 0.90);
        float frontRimFade = vWorldXZ.y > 0.0 ? (1.0 - smoothstep(uClipRadius - 0.22, uClipRadius - 0.01, length(vWorldXZ))) : 1.0;
        diffuseColor.a = clamp(max(turbidAlpha, max(foam * 0.96, max(vFall * 0.94, shoreMeniscus * 0.68))) * frontRimFade, 0.0, 1.0);`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        // True liquid clear-water micro-roughness (0.05..0.12 on transparent ripples -> matte 0.90 on bubbly foam!)
        float waterRough = mix(0.05, 0.12, smoothstep(0.10, 0.70, turb));
        roughnessFactor = mix(waterRough, 0.90, smoothstep(0.14, 0.72, foam));`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          // Fine crisp capillary liquid ripple normals (crisp liquid shimmer & sun glints, zero bulbous plastic bumps!)
          float bumpScaleW = uBump * waterBumpFade * (0.90 + turb * 0.70) * (1.0 - foam * 0.75);
          vec3 worldRipple = vec3(wAnalyticGrad.x, 0.0, wAnalyticGrad.y) * bumpScaleW;
          vec3 viewRipple = (viewMatrix * vec4(worldRipple, 0.0)).xyz;
          normal = normalize(normal - viewRipple);
        }`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        {
          // Physical water Schlick Fresnel (F0 = 0.02, pow 5) + subtle sunlit alpine turquoise subsurface volume scatter!
          vec3 vDirW = normalize(vViewPosition);
          float ndotv = clamp(dot(normal, vDirW), 0.0, 1.0);
          float fresnel = (0.02 + 0.98 * pow(1.0 - ndotv, 5.0)) * (1.0 - foam * 0.90);
          reflectedLight.indirectSpecular += vec3(0.68, 0.82, 0.88) * fresnel * 0.82;
          float subScatter = smoothstep(0.02, 0.28, dEff) * (1.0 - foam * 0.85) * (0.55 + 0.45 * (1.0 - depthAbsorb));
          reflectedLight.indirectDiffuse += vec3(0.045, 0.165, 0.165) * subScatter;
        }`
      );
  };
  material.customProgramCacheKey = () => 'water_v3';

  return {
    material,
    setTime: (t: number) => {
      uniforms.uTime.value = t;
      uniforms.uFallScroll.value = (t * WATER_PARAMS.fallSpeed) % FALL_WRAP;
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
