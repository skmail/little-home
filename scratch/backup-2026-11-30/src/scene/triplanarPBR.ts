import * as THREE from 'three';
import { fbm2D, mulberry32, ridged2D } from './noise';

/**
 * Generates a realistic angular fractured granite/limestone boulder geometry:
 * - Carves 14 random planar cleavage cuts (half-space rock faces with crisp ridges!)
 * - Adds stratified sedimentary ledge steps + high-frequency ridged micro-chipping
 * - Produces genuine sharp chiseled geological boulders instead of smooth bumpy blobs!
 */
export function createFracturedRockGeo(
  radius = 0.4,
  seed = 404,
  detail = 3,
  flattenY = 0.74
): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(radius, detail);
  const pos = geo.attributes.position;
  const rng = mulberry32(seed);

  // 14 planar rock cleavage half-spaces [nx, ny, nz, planeDist, sharpness]
  const planes: Array<[number, number, number, number, number]> = [];
  for (let p = 0; p < 14; p++) {
    const theta = rng() * Math.PI * 2;
    const u = rng() * 2 - 1;
    const s = Math.sqrt(Math.max(0, 1 - u * u));
    const nx = s * Math.cos(theta);
    const ny = u;
    const nz = s * Math.sin(theta);
    // Keep top ledges slightly flatter (natural stepped rock shelves where moss settles!)
    const dist = radius * (ny > 0.45 ? (0.68 + rng() * 0.20) : (0.72 + rng() * 0.26));
    const strength = 0.58 + rng() * 0.36;
    planes.push([nx, ny, nz, dist, strength]);
  }

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    // 1. Planar cleavage flattening (carves crisp flat/chipped mineral faces meeting at angular edges!)
    for (const [nx, ny, nz, d, strength] of planes) {
      const proj = x * nx + y * ny + z * nz;
      if (proj > d) {
        const push = (proj - d) * strength;
        x -= nx * push;
        y -= ny * push;
        z -= nz * push;
      }
    }

    // 2. Stratified horizontal bedding steps + sharp ridged micro-chipping
    const strata = Math.sin(y * (16.0 / radius) + fbm2D(x * 4.0, z * 4.0, 2, seed + 17) * 2.4) * 0.055;
    const ridge = (ridged2D(x * (5.5 / radius) + 2.3, z * (5.5 / radius) + y * (4.2 / radius), 3, seed + 53) - 0.45) * 0.22;
    const chip = (fbm2D(x * (11.0 / radius) - 1.7, z * (11.0 / radius) + y * (9.5 / radius), 2, seed + 97) - 0.5) * 0.10;
    const k = 1.0 + strata + ridge + chip;

    pos.setXYZ(i, x * k, y * k * flattenY, z * k);
  }

  geo.computeVertexNormals();
  return geo;
}

export interface TriplanarOptions {
  /** World-space texture repeat scale (higher = smaller stones/grain). */
  scale: number;
  /** World-space normal perturbation strength from height/bump map. */
  bumpStrength?: number;
  /** Upward-facing slope moss amount (0..1). */
  topMoss?: number;
  /** Threshold of worldNormal.y where top moss starts. */
  mossSlope?: number;
  /** Damp waterline Y below which rock darkens and becomes glossy/wet (optional). */
  wetY?: number;
  /** World-space micro-grain roughness/albedo contrast (0..1). */
  microGrain?: number;
  /** Optional custom tint for top moss (linear RGB). */
  mossColor?: [number, number, number];
}

/**
 * Upgrades any MeshStandardMaterial with true World-Space Triplanar PBR mapping:
 * - Eliminates UV stretching/squashing on non-uniformly scaled meshes & InstancedMeshes
 * - Computes crisp world-space micro-normal relief from the bumpMap + procedural grain
 * - Adds organic slope-driven velvety moss on upward ledges and damp wetness near waterlines
 * - Preserves full Three.js PBR lighting, shadows, tone-mapping, and instancing!
 */
export function applyTriplanarPBR(
  mat: THREE.MeshStandardMaterial,
  opts: TriplanarOptions
): THREE.MeshStandardMaterial {
  const scale = opts.scale;
  const bumpStrength = opts.bumpStrength ?? 0.45;
  const topMoss = opts.topMoss ?? 0.35;
  const mossSlope = opts.mossSlope ?? 0.56;
  const wetY = opts.wetY ?? -99.0;
  const microGrain = opts.microGrain ?? 0.25;
  const mossColor = opts.mossColor ?? [0.16, 0.24, 0.05];

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTriScale = { value: scale };
    shader.uniforms.uTriBump = { value: bumpStrength };
    shader.uniforms.uTopMoss = { value: topMoss };
    shader.uniforms.uMossSlope = { value: mossSlope };
    shader.uniforms.uWetY = { value: wetY };
    shader.uniforms.uMicroGrain = { value: microGrain };
    shader.uniforms.uMossCol = { value: new THREE.Vector3(...mossColor) };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vTriWorldPos;
        varying vec3 vTriWorldNormal;`
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        vec3 triLocalN = objectNormal;
        #ifdef USE_INSTANCING
          triLocalN = mat3(instanceMatrix) * triLocalN;
        #endif
        vTriWorldNormal = normalize(mat3(modelMatrix) * triLocalN);`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 triWp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          triWp = instanceMatrix * triWp;
        #endif
        triWp = modelMatrix * triWp;
        vTriWorldPos = triWp.xyz;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTriScale;
        uniform float uTriBump;
        uniform float uTopMoss;
        uniform float uMossSlope;
        uniform float uWetY;
        uniform float uMicroGrain;
        uniform vec3 uMossCol;
        varying vec3 vTriWorldPos;
        varying vec3 vTriWorldNormal;

        float triHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }
        float triNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(triHash(i), triHash(i + vec2(1.0, 0.0)), f.x),
            mix(triHash(i + vec2(0.0, 1.0)), triHash(i + vec2(1.0, 1.0)), f.x),
            f.y
          );
        }
        float triFbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          for (int i = 0; i < 3; i++) {
            v += a * triNoise(p);
            p *= 2.07;
            a *= 0.5;
          }
          return v;
        }
        vec3 triWeights(vec3 wn) {
          vec3 w = pow(abs(wn), vec3(6.0));
          return w / max(0.0001, w.x + w.y + w.z);
        }
        vec4 sampleTriColor(sampler2D tex, vec3 wp, vec3 w, float s) {
          // Break up any visual tile repetition with subtle world-space phase jitter + macro weathering modulation!
          float jitter = (triFbm(wp.xz * 0.55 + wp.y * 0.35) - 0.5) * 0.08;
          vec4 cx = texture2D(tex, wp.zy * s + vec2(jitter, 0.0));
          vec4 cy = texture2D(tex, wp.xz * s + vec2(0.0, jitter));
          vec4 cz = texture2D(tex, wp.xy * s + vec2(-jitter, 0.0));
          vec4 col = cx * w.x + cy * w.y + cz * w.z;
          float macroVar = 0.84 + 0.30 * triFbm(wp.xz * 0.85 + vec2(wp.y * 0.65, -wp.y * 0.45));
          col.rgb *= macroVar;
          return col;
        }
        float sampleTriGray(sampler2D tex, vec3 wp, vec3 w, float s) {
          float gx = texture2D(tex, wp.zy * s).r;
          float gy = texture2D(tex, wp.xz * s).r;
          float gz = texture2D(tex, wp.xy * s).r;
          return gx * w.x + gy * w.y + gz * w.z;
        }`
      )
      .replace(
        '#include <map_fragment>',
        `vec3 triN = normalize(vTriWorldNormal);
        vec3 triW = triWeights(triN);
        float triMicro = triFbm(vTriWorldPos.xz * 7.5 + vTriWorldPos.y * 5.2);
        float triMacro = triFbm(vTriWorldPos.xz * 1.15 - vTriWorldPos.y * 0.85);
        float triFine  = triNoise(vTriWorldPos.xz * 26.0 + vTriWorldPos.y * 22.0);
        float triBumpVal = 0.5;
        #ifdef USE_MAP
          vec4 sampledDiffuseColor = sampleTriColor(map, vTriWorldPos, triW, uTriScale);
          diffuseColor *= sampledDiffuseColor;
        #endif
        #ifdef USE_BUMPMAP
          triBumpVal = sampleTriGray(bumpMap, vTriWorldPos, triW, uTriScale);
          // Natural subtle cavity shading in recessed mortar/cracks & crisp highlight on raised stone faces
          float cavityAO = mix(0.76, 1.08, smoothstep(0.08, 0.76, triBumpVal));
          diffuseColor.rgb *= cavityAO;
        #endif
        // World-space mineral grain & natural macro weathering (eliminates any tile repetition!)
        float grainMod = 1.0 + (triMicro - 0.5) * uMicroGrain + (triFine - 0.5) * (uMicroGrain * 0.65) + (triMacro - 0.5) * 0.22;
        diffuseColor.rgb *= grainMod;

        // Organic velvety moss growing naturally on upward-facing ledges & damp crevices!
        float mossNoise = triFbm(vTriWorldPos.xz * 2.4 + vec2(3.7, -2.1)) * 0.65 + triMicro * 0.35;
        float slopeFactor = smoothstep(uMossSlope - 0.14, uMossSlope + 0.18, triN.y + (mossNoise - 0.5) * 0.35);
        float creviceMoss = (1.0 - smoothstep(0.08, 0.42, triBumpVal)) * smoothstep(0.45, 0.78, mossNoise) * 0.55;
        float mossMask = clamp((slopeFactor + creviceMoss * 0.5) * uTopMoss * (0.55 + 0.75 * mossNoise), 0.0, 0.92);
        vec3 mossColVaried = uMossCol * (0.68 + 0.68 * triMicro + 0.28 * triFine);
        diffuseColor.rgb = mix(diffuseColor.rgb, mossColVaried, mossMask);

        // Damp wet-stone darkening near waterline
        float wetMask = 1.0 - smoothstep(uWetY - 0.05, uWetY + 0.22, vTriWorldPos.y + (triMicro - 0.5) * 0.08);
        diffuseColor.rgb *= mix(1.0, 0.56, wetMask);`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        // Rougher in mortar & velvety moss, slightly smoother glossy wet zone near waterline & mineral highlights
        roughnessFactor = clamp(roughnessFactor + mossMask * 0.12 + (1.0 - triBumpVal) * 0.14 - (triFine - 0.5) * 0.08, 0.22, 0.98);
        roughnessFactor = mix(roughnessFactor, 0.24, wetMask);`
      )
      .replace(
        '#include <bumpmap_pars_fragment>',
        `#ifdef USE_BUMPMAP
          uniform sampler2D bumpMap;
          uniform float bumpScale;
        #endif`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#ifdef USE_BUMPMAP
          float triEps = 0.014;
          float h0 = sampleTriGray(bumpMap, vTriWorldPos, triW, uTriScale) + triMicro * 0.22 + triFine * 0.08;
          float hx = sampleTriGray(bumpMap, vTriWorldPos + vec3(triEps, 0.0, 0.0), triW, uTriScale) + triFbm((vTriWorldPos.xz + vec2(triEps, 0.0)) * 7.5 + vTriWorldPos.y * 5.2) * 0.22;
          float hy = sampleTriGray(bumpMap, vTriWorldPos + vec3(0.0, triEps, 0.0), triW, uTriScale) + triFbm(vTriWorldPos.xz * 7.5 + (vTriWorldPos.y + triEps) * 5.2) * 0.22;
          float hz = sampleTriGray(bumpMap, vTriWorldPos + vec3(0.0, 0.0, triEps), triW, uTriScale) + triFbm((vTriWorldPos.xz + vec2(0.0, triEps)) * 7.5 + vTriWorldPos.y * 5.2) * 0.22;
          vec3 worldGrad = vec3(hx - h0, hy - h0, hz - h0) / triEps;
          // Project gradient onto surface tangent plane & transform into view space
          worldGrad -= triN * dot(worldGrad, triN);
          vec3 viewGrad = (viewMatrix * vec4(worldGrad, 0.0)).xyz;
          normal = normalize(normal - viewGrad * (uTriBump * (1.0 - mossMask * 0.45) * 0.032));
        #endif`
      );
  };
  mat.customProgramCacheKey = () =>
    `triplanar_${scale.toFixed(2)}_${bumpStrength.toFixed(2)}_${topMoss.toFixed(2)}_${wetY.toFixed(1)}`;
  mat.needsUpdate = true;
  return mat;
}
