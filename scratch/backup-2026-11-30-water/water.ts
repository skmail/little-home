import * as THREE from 'three';

// Shared water surface material for the river and the side pool.
// Look taken from the reference: milky grey-teal body, deeper emerald where the water is calm or deep,
// and scattered lace foam whose amount follows a per-vertex turbulence value (falls, rock wakes, banks).
// It is a lit standard material, so it takes the key light and the shadow map like every other surface.
//
// Required geometry attributes:
//   aTurb    float  0 calm .. 1 breaking white water
//   aDepth   float  water depth in world units
//   aRiverUV vec2   (lateral offset, distance along the flow) in world units

export const WATER_PARAMS = {
  deep: 0x1f4a47,
  mid: 0x4c817c,
  milk: 0x93aea6,
  foam: 0xe9ece8,
  roughness: 0.55,
  bump: 0.06,
  flowSpeed: 0.3, // flow-map cycles per second
};

export interface WaterMaterial {
  material: THREE.MeshStandardMaterial;
  setTime: (t: number) => void;
}

export function createWaterMaterial(clipRadius: number): WaterMaterial {
  const uniforms = {
    uTime: { value: 0 },
    uDeep: { value: new THREE.Color(WATER_PARAMS.deep) },
    uMid: { value: new THREE.Color(WATER_PARAMS.mid) },
    uMilk: { value: new THREE.Color(WATER_PARAMS.milk) },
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
        attribute vec2 aRiverUV;
        varying float vTurb;
        varying float vDepth;
        varying vec2 vRiverUV;
        varying vec2 vWorldXZ;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vTurb = aTurb;
        vDepth = aDepth;
        vRiverUV = aRiverUV;
        // Small live swell; stronger in white water.
        float swell = sin(dot(position.xz, vec2(2.6, 3.4)) - uTime * 3.1) * 0.6
                    + sin(dot(position.xz, vec2(-3.8, 2.5)) - uTime * 2.4) * 0.4;
        transformed.y += swell * (0.006 + aTurb * 0.02);
        vWorldXZ = (modelMatrix * vec4(transformed, 1.0)).xz;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform vec3 uDeep;
        uniform vec3 uMid;
        uniform vec3 uMilk;
        uniform vec3 uFoam;
        uniform float uBump;
        uniform float uFlowSpeed;
        uniform float uClipRadius;
        varying float vTurb;
        varying float vDepth;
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
        // x: broad swirl height, y: lace network (ridged), both 0..1
        vec2 wFields(vec2 p) {
          float swirl = wNoise(p * 1.3) * 0.55 + wNoise(p * 2.9 + 7.1) * 0.3 + wNoise(p * 6.3 + 2.4) * 0.15;
          vec2 q = p * 5.2 + vec2(swirl * 1.6, -swirl * 1.3); // domain warp keeps the lace irregular
          float r1 = 1.0 - abs(wNoise(q) * 2.0 - 1.0);
          float r2 = 1.0 - abs(wNoise(q * 2.3 + 3.7) * 2.0 - 1.0);
          float lace = r1 * 0.62 + r2 * 0.38;
          return vec2(swirl, lace);
        }`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        if (length(vWorldXZ) > uClipRadius) discard;

        // Dual-phase flow advection along the river: the pattern moves downstream without sliding as one sheet.
        float ph = uTime * uFlowSpeed;
        float p0 = fract(ph);
        float p1 = fract(ph + 0.5);
        float wMix = abs(1.0 - 2.0 * p0);
        float travel = 0.9 + vTurb * 1.5;
        vec2 f0 = wFields(vec2(vRiverUV.x, vRiverUV.y - travel * p0));
        vec2 f1 = wFields(vec2(vRiverUV.x + 3.7, vRiverUV.y - travel * p1 + 1.9));
        vec2 wf = mix(f0, f1, wMix);
        float swirl = wf.x;
        float lace = wf.y;

        float shallow = exp(-vDepth * 3.0);
        vec3 body = mix(uDeep, uMid, clamp(swirl * 1.15 - 0.12 + shallow * 0.3, 0.0, 1.0));
        body = mix(body, uMilk, clamp(vTurb * 1.1, 0.0, 1.0) * (0.3 + 0.7 * swirl));

        // Scattered lace foam: more of the network shows as turbulence rises; solid white only where water breaks.
        float laceTh = mix(0.96, 0.52, clamp(vTurb, 0.0, 1.0));
        float foam = smoothstep(laceTh, laceTh + 0.12, lace) * smoothstep(0.04, 0.3, vTurb);
        foam = max(foam, smoothstep(0.78, 1.0, vTurb) * (0.55 + 0.45 * lace));
        foam = max(foam, (1.0 - smoothstep(0.0, 0.06, vDepth)) * step(0.62, lace) * 0.7);
        // Soft aerated halo around the lace so foam reads as froth, not as a hard decal.
        foam = max(foam, smoothstep(0.3, 0.95, vTurb * (0.35 + swirl)) * 0.55);
        foam = clamp(foam, 0.0, 1.0);

        diffuseColor.rgb = mix(body, uFoam, foam);
        float waterH = swirl * (1.0 + vTurb * 1.5) + foam * 0.35;`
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
          // Screen-space bump from the swirl/foam height.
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
  material.customProgramCacheKey = () => 'water_v1';

  return {
    material,
    setTime: (t: number) => {
      uniforms.uTime.value = t;
    },
  };
}

/**
 * Adds the water attributes to a UV-mapped strip (mill flume, pour curtain, tailrace) so it can use
 * the same material, and therefore the same colour and foam, as the river.
 */
export function addWaterAttributes(
  geo: THREE.BufferGeometry,
  opts: { turb: number; depth: number; width: number; length: number }
): void {
  const uv = geo.attributes.uv;
  const n = uv.count;
  const turb = new Float32Array(n).fill(opts.turb);
  const depth = new Float32Array(n).fill(opts.depth);
  const ruv = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    ruv[i * 2] = (uv.getX(i) - 0.5) * opts.width;
    ruv[i * 2 + 1] = uv.getY(i) * opts.length;
  }
  geo.setAttribute('aTurb', new THREE.BufferAttribute(turb, 1));
  geo.setAttribute('aDepth', new THREE.BufferAttribute(depth, 1));
  geo.setAttribute('aRiverUV', new THREE.BufferAttribute(ruv, 2));
}
