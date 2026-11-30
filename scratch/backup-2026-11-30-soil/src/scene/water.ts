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
//   aRiverUV vec2   (lateral offset, distance along the flow) in world units

export const WATER_PARAMS = {
  deep: 0x163a3f,
  mid: 0x5a8a8c,
  foam: 0xe9ece8,
  roughness: 0.55,
  bump: 0.1,
  flowSpeed: 0.3, // flow-map cycles per second
  fallSpeed: 1.6, // strand travel on a fall face, pattern units per second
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
    uFoam: { value: new THREE.Color(WATER_PARAMS.foam) },
    uBump: { value: WATER_PARAMS.bump },
    uFlowSpeed: { value: WATER_PARAMS.flowSpeed },
    uClipRadius: { value: clipRadius },
  };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: WATER_PARAMS.roughness,
    metalness: 0,
    envMapIntensity: 0.6,
  });

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        attribute float aTurb;
        attribute float aDepth;
        attribute float aFall;
        attribute vec2 aRiverUV;
        varying float vTurb;
        varying float vDepth;
        varying float vFall;
        varying vec2 vRiverUV;
        varying vec2 vWorldXZ;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vTurb = aTurb;
        vDepth = aDepth;
        vFall = aFall;
        vRiverUV = aRiverUV;
        // Small live swell; stronger in white water, still on the fall face.
        float swell = sin(dot(position.xz, vec2(2.6, 3.4)) - uTime * 3.1) * 0.6
                    + sin(dot(position.xz, vec2(-3.8, 2.5)) - uTime * 2.4) * 0.4;
        transformed.y += swell * (0.006 + aTurb * 0.02) * (1.0 - aFall);
        vWorldXZ = (modelMatrix * vec4(transformed, 1.0)).xz;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform float uFallScroll;
        uniform vec3 uDeep;
        uniform vec3 uMid;
        uniform vec3 uFoam;
        uniform float uBump;
        uniform float uFlowSpeed;
        uniform float uClipRadius;
        varying float vTurb;
        varying float vDepth;
        varying float vFall;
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
        // x: wave relief, y: foam lace network (ridged), z: froth clump field, w: fine froth grain. All 0..1.
        vec4 wFields(vec2 p) {
          // Everything is drawn out along the flow. The stretch axis is the constant v axis of the river
          // coordinate, never a per-pixel flow vector.
          vec2 q = vec2(p.x, p.y * 0.55);
          float broad = wNoise(q * 3.1);
          float mid = wNoise(q * 7.3 + vec2(broad * 0.9, 3.1));
          float fine = wNoise(q * 16.0 + vec2(7.7, mid * 0.8));
          float relief = broad * 0.34 + mid * 0.38 + fine * 0.28;
          // Lace: two ridged octaves on a warped domain, so the network stays irregular.
          vec2 l = vec2(p.x, p.y * 0.7) * 6.4 + vec2(broad * 1.6, -mid * 1.3);
          float r1 = 1.0 - abs(wNoise(l) * 2.0 - 1.0);
          float r2 = 1.0 - abs(wNoise(l * 2.3 + 3.7) * 2.0 - 1.0);
          float lace = r1 * 0.6 + r2 * 0.4;
          vec2 c = p * vec2(6.5, 4.6) + vec2(broad, -mid) * 1.4;
          float clump = wNoise(c) * 0.6 + wNoise(c * 2.4 + 5.3) * 0.4;
          float grain = wNoise(p * 24.0 + vec2(mid * 2.0, 1.3));
          return vec4(relief, lace, clump, grain);
        }`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        if (length(vWorldXZ) > uClipRadius) discard;

        float turb = clamp(vTurb, 0.0, 1.0);

        // Dual-phase flow advection along the river: the pattern moves downstream without sliding as one sheet.
        float ph = uTime * uFlowSpeed;
        float p0 = fract(ph);
        float p1 = fract(ph + 0.5);
        float wMix = abs(1.0 - 2.0 * p0);
        float travel = 0.9 + turb * 1.5;
        vec4 f0 = wFields(vec2(vRiverUV.x, vRiverUV.y - travel * p0));
        vec4 f1 = wFields(vec2(vRiverUV.x + 3.7, vRiverUV.y - travel * p1 + 1.9));
        // A blend of two independent fields has less contrast at mid-blend; put it back about each field's
        // mean (0.5; the ridged lace sits near 0.62), or the foam cover pulses twice per flow cycle.
        vec4 wf = mix(f0, f1, wMix);
        vec4 wMean = vec4(0.5, 0.62, 0.5, 0.5);
        wf = wMean + (wf - wMean) * inversesqrt(wMix * wMix + (1.0 - wMix) * (1.0 - wMix));
        // The sheet on a fall face is smooth: the chop fades out there.
        float relief = mix(wf.x, 0.5, vFall * 0.8);
        float lace = wf.y;
        float clump = wf.z;
        float grain = wf.w;

        // Body: one teal. It goes darker only with depth in calm water (the side pool); the wave relief is
        // shading (the bump below), never patches of a second colour.
        float deepCalm = smoothstep(0.55, 0.95, vDepth) * (1.0 - smoothstep(0.1, 0.5, turb));
        vec3 body = mix(uMid, uDeep, deepCalm * 0.8);
        // Aerated water under the foam, near the break only: the body colour with white mixed in.
        body = mix(body, uFoam, smoothstep(0.5, 1.0, turb) * 0.3);

        // Foam, in three steps of turbulence: scattered lace -> froth clumps laid over the lace -> solid
        // white at the break line. Water shows through everywhere but the break line.
        float laceTh = mix(0.96, 0.56, turb);
        float foam = smoothstep(laceTh, laceTh + 0.1, lace) * smoothstep(0.04, 0.3, turb);
        float frothTh = mix(1.0, 0.3, smoothstep(0.4, 0.95, turb));
        foam = max(foam, smoothstep(frothTh, frothTh + 0.1, clump * 0.75 + lace * 0.25 + (grain - 0.5) * 0.12));
        foam = max(foam, smoothstep(0.84, 1.0, turb));
        // Contact foam at the banks and rocks, in broken patches, only where the water is quick.
        foam = max(foam, (1.0 - smoothstep(0.0, 0.06, vDepth)) * step(0.62, lace) * smoothstep(0.08, 0.4, turb) * 0.7);

        // Fall face: the sheet leaves the lip as clear glass and breaks into white strands on the way down.
        // The strands are long along the fall and scroll with it (the one place where foam may be linear:
        // it is falling water, not surface foam).
        vec2 sp = vec2(vRiverUV.x * 8.0, vRiverUV.y * 1.2);
        float strands = wNoiseY(vec2(sp.x, sp.y - uFallScroll), ${FALL_WRAP}.0) * 0.6
                      + wNoiseY(vec2(sp.x * 2.3 + 4.1, sp.y * 2.0 - uFallScroll * 2.0), ${FALL_WRAP * 2}.0) * 0.4;
        float veilTh = mix(0.66, 0.3, turb);
        float veil = smoothstep(veilTh, veilTh + 0.14, strands) * smoothstep(0.0, 0.35, vFall);
        foam = max(foam * (1.0 - vFall * 0.7), veil);
        foam = clamp(foam, 0.0, 1.0);

        // Froth is not flat white: the grain puts small grey hollows in it.
        vec3 froth = uFoam * (0.8 + 0.2 * smoothstep(0.25, 0.7, grain));
        diffuseColor.rgb = mix(body, froth, foam);
        float waterH = relief * (1.0 + turb * 1.2) + foam * (0.22 + 0.2 * grain);`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.95, foam);`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          // Screen-space bump from the relief/foam height.
          vec3 sx = normalize(dFdx(-vViewPosition));
          vec3 sy = normalize(dFdy(-vViewPosition));
          vec3 r1 = cross(sy, normal);
          vec3 r2 = cross(normal, sx);
          float det = dot(sx, r1);
          vec2 dH = vec2(dFdx(waterH), dFdy(waterH)) * uBump;
          vec3 grad = sign(det) * (dH.x * r1 + dH.y * r2);
          normal = normalize(abs(det) * normal - grad * 14.0);
        }`
      );
  };
  material.customProgramCacheKey = () => 'water_v2';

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
  geo.setAttribute('aRiverUV', new THREE.BufferAttribute(ruv, 2));
}
