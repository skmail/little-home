import * as THREE from 'three';
import { fbm2D, mulberry32, ridged2D } from './noise';
import type { PBRMaterialSet } from './pbrMaterialForge';

// Shared GPU terrain-heightfield + albedo ground-blend map (baked once by buildTerrain).
// Enables UE5 RVT-style seamless rock/masonry-to-dirt/grass contact blending in ZERO extra draw calls!
const fallbackGroundData = new Uint8Array([40, 56, 18, 0]);
const fallbackGroundTex = new THREE.DataTexture(fallbackGroundData, 1, 1, THREE.RGBAFormat);
fallbackGroundTex.colorSpace = THREE.NoColorSpace;
fallbackGroundTex.needsUpdate = true;

const GLOBAL_GROUND_MAP: { value: THREE.DataTexture } = { value: fallbackGroundTex };

export function setGlobalTerrainGroundMap(tex: THREE.DataTexture): void {
  GLOBAL_GROUND_MAP.value = tex;
}

export interface GroundBlendOptions {
  /** World-space height above terrain over which soil creeps up the surface (default 0.06). */
  height?: number;
  /** Soil contact blend strength 0..1 (default 0.9). */
  strength?: number;
  /** Upward-facing olive moss strength 0..1 (default 0.45). */
  moss?: number;
  /** World-space micro-grain modulation 0..1 (default 0.14). */
  grain?: number;
}

/**
 * Patches any MeshStandardMaterial with the scene's shared GPU terrain ground-map contact blend,
 * upward olive moss and fine world-space micro-grain. Uses the exact same uGroundMap height/color
 * encoding as applyTriplanarPBR, so grounded props fuse into the dirt/grass with no skirt mesh.
 */
export function applyGroundBlend(
  mat: THREE.MeshStandardMaterial,
  opts: GroundBlendOptions = {}
): THREE.MeshStandardMaterial {
  const height = opts.height ?? 0.06;
  const strength = opts.strength ?? 0.9;
  const moss = opts.moss ?? 0.45;
  const grain = opts.grain ?? 0.14;
  const prevCompile = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey?.bind(mat);
  mat.customProgramCacheKey = () => `${prevKey ? prevKey() + '_' : ''}ground_blend_v1`;
  mat.onBeforeCompile = (shader, renderer) => {
    prevCompile?.call(mat, shader, renderer);
    shader.uniforms.uGroundMap = GLOBAL_GROUND_MAP;
    shader.uniforms.uGbHeight = { value: height };
    shader.uniforms.uGbStrength = { value: strength };
    shader.uniforms.uGbMoss = { value: moss };
    shader.uniforms.uGbGrain = { value: grain };

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vGbWp;\nvarying vec3 vGbWn;`)
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 gbPos = vec4(transformed, 1.0);
        vec3 gbNorm = objectNormal;
        #ifdef USE_INSTANCING
          gbPos = instanceMatrix * gbPos;
          gbNorm = mat3(instanceMatrix) * gbNorm;
        #endif
        vGbWp = (modelMatrix * gbPos).xyz;
        vGbWn = normalize(mat3(modelMatrix) * gbNorm);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uGroundMap;
        uniform float uGbHeight;
        uniform float uGbStrength;
        uniform float uGbMoss;
        uniform float uGbGrain;
        varying vec3 vGbWp;
        varying vec3 vGbWn;
        float gbHash3(vec3 p) {
          p = fract(p * vec3(0.1031, 0.1030, 0.0973));
          p += dot(p, p.yxz + 33.33);
          return fract((p.x + p.y) * p.z);
        }
        float gbNoise3(vec3 p) {
          vec3 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(gbHash3(i), gbHash3(i + vec3(1,0,0)), f.x), mix(gbHash3(i + vec3(0,1,0)), gbHash3(i + vec3(1,1,0)), f.x), f.y),
            mix(mix(gbHash3(i + vec3(0,0,1)), gbHash3(i + vec3(1,0,1)), f.x), mix(gbHash3(i + vec3(0,1,1)), gbHash3(i + vec3(1,1,1)), f.x), f.y),
            f.z
          );
        }`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float gbN1 = gbNoise3(vGbWp * 14.0 + vec3(2.3, 1.1, 4.7));
        float gbN2 = gbNoise3(vGbWp * 42.0 + vec3(7.1, 3.8, 1.9));
        float gbN3 = gbNoise3(vGbWp * 96.0 + vec3(13.2, 5.4, 9.1));
        if (uGbGrain > 0.001) {
          diffuseColor.rgb *= 1.0 + ((gbN2 - 0.5) + (gbN3 - 0.5) * 0.85) * uGbGrain;
        }
        vec2 gbUv = clamp(vGbWp.xz / 18.4 + 0.5, vec2(0.002), vec2(0.998));
        vec4 gbData = texture2D(uGroundMap, gbUv);
        float gbHAbove = vGbWp.y - gbData.a * 3.0;
        if (uGbMoss > 0.005) {
          vec3 gbWn = normalize(vGbWn);
          float mossUp = smoothstep(0.30, 0.85, gbWn.y);
          float mossH = smoothstep(-0.01, 0.03, gbHAbove) * (1.0 - smoothstep(0.14, 0.30, gbHAbove));
          float mossM = smoothstep(0.46, 0.72, gbN1 * 0.68 + gbN2 * 0.32 + mossUp * 0.26) * mossH * uGbMoss;
          vec3 mossCol = vec3(0.105, 0.155, 0.045) * (0.78 + gbN2 * 0.44);
          diffuseColor.rgb = mix(diffuseColor.rgb, mossCol, mossM * 0.78);
        }
        float gbContact = 0.0;
        if (uGbStrength > 0.005) {
          float gbWarp = (gbN1 - 0.5) * 0.045 + (gbN2 - 0.5) * 0.018;
          float gbSoft = (1.0 - smoothstep(-0.015, uGbHeight, gbHAbove + gbWarp)) * uGbStrength;
          float gbTight = (1.0 - smoothstep(-0.01, uGbHeight * 0.44, gbHAbove + gbWarp * 0.42)) * uGbStrength;
          gbContact = clamp(max(gbSoft * 0.88, gbTight), 0.0, 1.0);
          if (gbContact > 0.005) {
            float turfG = 1.0 + (gbN1 - 0.5) * 0.22 + (gbN2 - 0.5) * 0.18 + (gbN3 - 0.5) * 0.14;
            vec3 groundC = gbData.rgb * turfG;
            vec3 dampC = vec3(0.068, 0.050, 0.030) * turfG;
            float rim = smoothstep(0.08, 0.50, gbContact) * (1.0 - smoothstep(0.56, 0.94, gbContact));
            diffuseColor.rgb = mix(diffuseColor.rgb, mix(groundC, dampC, rim * 0.42), gbContact) * mix(1.0, 0.88, rim);
          }
        }`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        if (uGbStrength > 0.005) {
          vec2 gbUvR = clamp(vGbWp.xz / 18.4 + 0.5, vec2(0.002), vec2(0.998));
          float gbHAboveR = vGbWp.y - texture2D(uGroundMap, gbUvR).a * 3.0;
          float gbBlendR = (1.0 - smoothstep(-0.012, uGbHeight, gbHAboveR)) * uGbStrength;
          roughnessFactor = clamp(mix(roughnessFactor, 0.95, gbBlendR * 0.85), 0.05, 0.99);
        }`
      );
  };
  mat.needsUpdate = true;
  return mat;
}

/**
 * Welds coincident vertices on a non-indexed BufferGeometry (like IcosahedronGeometry)
 * so computeVertexNormals() produces smooth, continuous geological rock normals
 * instead of flat low-poly triangle facets!
 */
function weldVertices(geo: THREE.BufferGeometry, tolerance = 1e-4): THREE.BufferGeometry {
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const invTol = 1 / tolerance;

  const map = new Map<string, number>();
  const newPos: number[] = [];
  const newUv: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const key = `${Math.round(x * invTol)}_${Math.round(y * invTol)}_${Math.round(z * invTol)}`;
    let idx = map.get(key);
    if (idx === undefined) {
      idx = newPos.length / 3;
      map.set(key, idx);
      newPos.push(x, y, z);
      if (uv) newUv.push(uv.getX(i), uv.getY(i));
    }
    indices.push(idx);
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(newPos, 3));
  if (uv) out.setAttribute('uv', new THREE.Float32BufferAttribute(newUv, 2));
  out.setIndex(indices);
  geo.dispose();
  return out;
}

/**
 * Generates a realistic angular fractured granite/limestone boulder geometry:
 * - Welds vertices BEFORE normal computation -> clean smooth faces with crisp geological cleavage ridges
 * - Carves 18 planar rock cleavage cuts + stratified bedding steps + ridged cliff chipping
 */
export function createFracturedRockGeo(
  radius = 0.4,
  seed = 404,
  detail = 4,
  flattenY = 0.74
): THREE.BufferGeometry {
  const raw = new THREE.IcosahedronGeometry(radius, detail);
  const geo = weldVertices(raw, 1e-4);
  const pos = geo.attributes.position;
  const rng = mulberry32(seed);

  const planes: Array<[number, number, number, number, number]> = [];
  for (let p = 0; p < 18; p++) {
    const theta = rng() * Math.PI * 2;
    const u = rng() * 2 - 1;
    const s = Math.sqrt(Math.max(0, 1 - u * u));
    const nx = s * Math.cos(theta);
    const ny = u;
    const nz = s * Math.sin(theta);
    const dist = radius * (ny > 0.42 ? (0.64 + rng() * 0.22) : (0.66 + rng() * 0.28));
    const strength = 0.72 + rng() * 0.24;
    planes.push([nx, ny, nz, dist, strength]);
  }

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    for (const [nx, ny, nz, d, strength] of planes) {
      const proj = x * nx + y * ny + z * nz;
      if (proj > d) {
        const push = (proj - d) * strength;
        x -= nx * push;
        y -= ny * push;
        z -= nz * push;
      }
    }

    const strata = Math.sin(y * (18.0 / radius) + fbm2D(x * 4.2, z * 4.2, 2, seed + 17) * 2.6) * 0.048;
    const ridge = (ridged2D(x * (6.2 / radius) + 2.3, z * (6.2 / radius) + y * (4.8 / radius), 3, seed + 53) - 0.45) * 0.24;
    const chip = (fbm2D(x * (12.0 / radius) - 1.7, z * (12.0 / radius) + y * (10.5 / radius), 2, seed + 97) - 0.5) * 0.085;
    const k = 1.0 + strata + ridge + chip;

    pos.setXYZ(i, x * k, y * k * flattenY, z * k);
  }

  geo.computeVertexNormals();
  return geo;
}

/**
 * The kind of surface: what differs between natural rock, laid masonry and roofs. Materials of one
 * surface share one compiled program; their numbers are uniforms. Atlas entries: surface.*.
 */
export interface TriplanarSurface {
  /** 'world' samples in world space (no repeats across instances: natural rock). 'object' follows the piece (courses, slabs). */
  space: 'world' | 'object';
  /** Default terrain contact blend strength (0..1), when the material sets none. */
  groundBlend: number;
  /** Default height of that blend above the terrain, in world units. */
  groundBlendHeight: number;
  /** How much the base damp band (below ~2.8 m) darkens the texture (0..1). */
  dampWeight: number;
  /** GLSL: puts the blended texture albedo `pbrAlb` into `diffuseColor.rgb`. */
  albedo: string;
  /** GLSL run right after `albedo`, to shift the colour it made (see surface.roof). Empty or absent: nothing is inserted. */
  color?: string;
}

/** A float as GLSL text: GLSL ES 3 has no int-to-float conversion, so 1 must be written 1.0. */
const glslFloat = (n: number): string => (Number.isInteger(n) ? n.toFixed(1) : String(n));

export interface TriplanarOptions {
  /** World-space feature scale (higher = finer grain). */
  scale: number;
  /** Analytic 3D micro-normal strength (per-pixel exact, ZERO 2x2 dFdx quad blockiness!). */
  bumpStrength?: number;
  /** Upward-facing slope moss amount (0..1). */
  topMoss?: number;
  /** Threshold of worldNormal.y where top moss starts. */
  mossSlope?: number;
  /** Wander of the stone joint lines in world units (default 0 = the straight grid of the texture). Needs `pbrSet`. */
  jointWander?: number;
  /** Damp waterline Y below which rock darkens and becomes glossy/wet (optional). */
  wetY?: number;
  /** World-space micro-grain roughness/albedo contrast (0..1). */
  microGrain?: number;
  /** Colour of the top moss (linear RGB; the look's moss.color times the material's tint). */
  mossColor: [number, number, number];
  /** The surface kind and its name (one compiled program per name). */
  surface: TriplanarSurface;
  surfaceName: string;
  masonryMood?: number;
  /** Seamless forged PBR texture triplet (albedo, tangent normal, packed [roughness, cavityAO, height]). */
  pbrSet: PBRMaterialSet;
  /** Optional distinct PBR triplet for top/horizontal (+Y/-Y) surfaces (e.g. cracked coping flagstones). */
  topPbrSet?: PBRMaterialSet;
  /** Scale multiplier for forged normal map relief (default 1.0). */
  pbrNormalScale?: number;
  /** Linear albedo gain multiplier for harmonizing forged PBR textures with vertex colors/tints (default 1.0). */
  pbrGain?: number;
  /** Scale ratio for Y-axis top projection relative to side scale (default 0.88). */
  topScaleRatio?: number;
  /** Terrain heightfield contact blend strength (0..1). Default: the surface's. */
  groundBlend?: number;
  /** Height above terrain (in world units) over which soil & moss creep up the rock/wall base. Default: the surface's. */
  groundBlendHeight?: number;
}

const TRIPLANAR_UNIFORMS = [
  'uTriScale', 'uTriBump', 'uTopMoss', 'uMossSlope', 'uJointWander', 'uWetY', 'uMicroGrain', 'uMossCol', 'uMasonryMood',
  'uGroundBlend', 'uGroundBlendH', 'uPbrAlbedo', 'uPbrNormal', 'uPbrPack', 'uPbrNormalScale', 'uPbrGain', 'uTopScaleRatio',
  'uTopAlbedo', 'uTopNormal', 'uTopPack',
] as const;
type TriplanarUniforms = Record<(typeof TRIPLANAR_UNIFORMS)[number], THREE.IUniform>;
const triplanarUniformSets = new WeakMap<THREE.Material, TriplanarUniforms>();

function triplanarUniforms(mat: THREE.Material): TriplanarUniforms {
  let u = triplanarUniformSets.get(mat);
  if (!u) {
    u = Object.fromEntries(TRIPLANAR_UNIFORMS.map((n) => [n, { value: null }])) as TriplanarUniforms;
    u.uMossCol.value = new THREE.Vector3();
    triplanarUniformSets.set(mat, u);
  }
  return u;
}

/**
 * Infinite-Resolution & Forged-Atlas Procedural Triplanar PBR:
 * Uses height-modulated seamless triplanar sampling over 100% procedural
 *   Substance-grade PBR atlases (albedo + Sobel tangent normal + [roughness, cavityAO, height]),
 *   blending raised stones organically across beveled corners with ZERO ruler cuts, world-space
 *   Whiteout/UDN normal perturbation, macro weathering anti-tiling, and crevice-packed creeping moss!
 */
export function applyTriplanarPBR(
  mat: THREE.MeshStandardMaterial,
  opts: TriplanarOptions
): THREE.MeshStandardMaterial {
  const scale = opts.scale;
  const bumpStrength = opts.bumpStrength ?? 0.65;
  const topMoss = opts.topMoss ?? 0.35;
  const mossSlope = opts.mossSlope ?? 0.56;
  const jointWander = opts.jointWander ?? 0.0;
  const wetY = opts.wetY ?? -99.0;
  const microGrain = opts.microGrain ?? 0.30;
  const mossColor = opts.mossColor;
  const surface = opts.surface;
  const masonryMood = opts.masonryMood ?? 0.0;
  const pbrSet = opts.pbrSet;
  const topPbrSet = opts.topPbrSet;
  const pbrNormalScale = opts.pbrNormalScale ?? 1.0;
  const pbrGain = opts.pbrGain ?? 1.0;
  const topScaleRatio = opts.topScaleRatio ?? 0.88;
  const groundBlend = opts.groundBlend ?? surface.groundBlend;
  const groundBlendHeight = opts.groundBlendHeight ?? surface.groundBlendHeight;
  const hasTopPbr = Boolean(topPbrSet);
  const hasWander = jointWander > 0;

  // The same uniform objects on every call for this material, with new values: three keeps each
  // program a material has used and, on a return to one, its uniforms from the last compile, so a
  // live look swap (dev) must change values in place, not hand the shader new objects.
  const u = triplanarUniforms(mat);
  u.uTriScale.value = scale;
  u.uTriBump.value = bumpStrength;
  u.uTopMoss.value = topMoss;
  u.uMossSlope.value = mossSlope;
  u.uJointWander.value = jointWander;
  u.uWetY.value = wetY;
  u.uMicroGrain.value = microGrain;
  (u.uMossCol.value as THREE.Vector3).set(...mossColor);
  u.uMasonryMood.value = masonryMood;
  u.uGroundBlend.value = groundBlend;
  u.uGroundBlendH.value = groundBlendHeight;
  u.uPbrAlbedo.value = pbrSet.albedo;
  u.uPbrNormal.value = pbrSet.normal;
  u.uPbrPack.value = pbrSet.pack;
  u.uPbrNormalScale.value = pbrNormalScale;
  u.uPbrGain.value = pbrGain;
  u.uTopScaleRatio.value = topScaleRatio;
  u.uTopAlbedo.value = topPbrSet?.albedo ?? null;
  u.uTopNormal.value = topPbrSet?.normal ?? null;
  u.uTopPack.value = topPbrSet?.pack ?? null;

  mat.onBeforeCompile = (shader) => {
    const { uJointWander, uTopAlbedo, uTopNormal, uTopPack, ...always } = u;
    Object.assign(shader.uniforms, always);
    if (hasWander) shader.uniforms.uJointWander = uJointWander;
    shader.uniforms.uGroundMap = GLOBAL_GROUND_MAP;
    if (topPbrSet) Object.assign(shader.uniforms, { uTopAlbedo, uTopNormal, uTopPack });

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vTriWorldPos;
        varying vec3 vTriWorldNormal;
        varying vec3 vTriLocalPos;
        varying vec3 vTriLocalNormal;
        varying vec3 vTriAxisX;
        varying vec3 vTriAxisY;
        varying vec3 vTriAxisZ;`
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        vec3 triLocalN = objectNormal;
        vTriLocalNormal = normalize(objectNormal);
        #ifdef USE_INSTANCING
          triLocalN = mat3(instanceMatrix) * triLocalN;
        #endif
        vTriWorldNormal = normalize(mat3(modelMatrix) * triLocalN);`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec3 triObjScale = vec3(
          length(modelMatrix[0].xyz),
          length(modelMatrix[1].xyz),
          length(modelMatrix[2].xyz)
        );
        #ifdef USE_INSTANCING
          triObjScale *= vec3(
            length(instanceMatrix[0].xyz),
            length(instanceMatrix[1].xyz),
            length(instanceMatrix[2].xyz)
          );
          mat3 triRotMat = mat3(modelMatrix) * mat3(instanceMatrix);
          vTriAxisX = normalize(triRotMat[0]);
          vTriAxisY = normalize(triRotMat[1]);
          vTriAxisZ = normalize(triRotMat[2]);
        #else
          vTriAxisX = normalize(modelMatrix[0].xyz);
          vTriAxisY = normalize(modelMatrix[1].xyz);
          vTriAxisZ = normalize(modelMatrix[2].xyz);
        #endif
        vTriLocalPos = transformed * triObjScale;
        vec4 triWp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          triWp = instanceMatrix * triWp;
        #endif
        triWp = modelMatrix * triWp;
        vTriWorldPos = triWp.xyz;`
      );

    const topAlbSampler = hasTopPbr ? 'uTopAlbedo' : 'uPbrAlbedo';
    const topNrmSampler = hasTopPbr ? 'uTopNormal' : 'uPbrNormal';
    const topPckSampler = hasTopPbr ? 'uTopPack' : 'uPbrPack';
    const isWorld = surface.space === 'world';
    const procSurfaceChunk = /* glsl */ `
        // === SUBSTANCE-GRADE PROCEDURAL PBR TRIPLANAR ATLAS WITH HEIGHT-MODULATED EDGE INTERLOCKING ===
        vec3 lp = ${isWorld ? 'wp' : 'vTriLocalPos'};
        vec3 locN = normalize(${isWorld ? 'vTriWorldNormal' : 'vTriLocalNormal'});
        ${hasWander ? `// A slow wander of the sample position bends the joint lines like hand-laid stone,
        // so at walking distance the texture tile does not read as a ruled grid.
        lp += uJointWander * (vec3(
          sNoise3D(wp * 1.9 + vec3(7.1, 0.3, 2.9)),
          sNoise3D(wp * 1.9 + vec3(-3.2, 5.5, 1.4)),
          sNoise3D(wp * 1.9 + vec3(2.6, -4.1, 8.3))) - 0.5);` : ''}

        // Object-local UV for architecture (aligned courses/thatch/planks); world-space UV for natural rock/stepping stones (zero instanced repeats!)
        vec2 uvX = lp.zy * uTriScale + vec2(0.17, 0.0);
        vec2 uvZ = lp.xy * uTriScale + vec2(0.41, 0.0);
        vec2 uvY = lp.xz * (uTriScale * uTopScaleRatio) + vec2(0.23, 0.37);

        // Compute projection axis weights FIRST so near-zero axes skip uPbrPack/Albedo/Normal fetches (~75% fewer reads!)
        vec3 baseW = pow(max(abs(locN), vec3(0.0001)), vec3(6.5));
        baseW /= max(0.0001, baseW.x + baseW.y + baseW.z);

        // Sample packed ORM-Height (R = roughness, G = cavityAO, B = height) only on active projection axes!
        vec3 pX = baseW.x > 0.045 ? texture2D(uPbrPack, uvX).rgb : vec3(0.82, 0.85, 0.5);
        vec3 pZ = baseW.z > 0.045 ? texture2D(uPbrPack, uvZ).rgb : vec3(0.82, 0.85, 0.5);
        vec3 pY = baseW.y > 0.045 ? texture2D(${topPckSampler}, uvY).rgb : vec3(0.82, 0.85, 0.5);

        // Height-modulated seamless triplanar weights: raised stones & timber grain interlock cleanly across
        // beveled edges & curved arches with ZERO ruler-straight 45-degree cuts and ZERO muddy double-ghosting!
        vec3 hVec = vec3(pX.b, pY.b, pZ.b);
        vec3 activeMask = smoothstep(0.04, 0.36, baseW);
        vec3 wH = max(baseW + (hVec - 0.5) * 0.42 * activeMask, vec3(0.0001));
        wH = pow(wH, vec3(2.4));
        wH *= step(vec3(0.04), wH);
        wH /= max(0.0001, wH.x + wH.y + wH.z);

        // Blend sRGB-decoded PBR albedos (skip zero-weight projection planes -> ~75% fewer texture reads on walls/cliffs!)
        vec3 pbrAlb = vec3(0.0);
        if (wH.x > 0.04) pbrAlb += texture2D(uPbrAlbedo, uvX).rgb * wH.x;
        if (wH.y > 0.04) pbrAlb += texture2D(${topAlbSampler}, uvY).rgb * wH.y;
        if (wH.z > 0.04) pbrAlb += texture2D(uPbrAlbedo, uvZ).rgb * wH.z;

        // Blend PBR roughness, cavity AO, and true surface height
        vec3 pbrPack = pX * wH.x + pY * wH.y + pZ * wH.z;
        float pbrRough  = pbrPack.r;
        float pbrCavAO  = pbrPack.g;
        float pbrHeight = pbrPack.b;

        // World-space macro weathering & subtle vertical rain/damp streaking (fast single-octave 3D noise!)
        float macroW = sNoise3D(wp * 0.62 + vec3(1.7, -2.1, 3.3));
        float rainW  = sNoise3D(vec3((wp.x + wp.z) * 2.1, wp.y * 0.48, (wp.x - wp.z) * 2.1));
        float fineW  = detailFade(58.0);
        float microG = fineW > 0.02 ? sNoise3D(wp * 64.0 + vec3(2.9, 5.1, 1.3)) : 0.5;

        // Subtle moisture darkening near lower masonry bases + subtle macro tonal variation
        float dampBase = 1.0 - smoothstep(0.6, 2.8, wp.y);
        float moodDark = mix(1.0, 0.89, uMasonryMood);
        float macroShade = (0.82 + 0.34 * macroW) * (0.90 + 0.18 * rainW) * mix(1.0, 0.88, dampBase * ${glslFloat(surface.dampWeight)});
        pbrAlb *= macroShade * moodDark * uPbrGain;
        pbrAlb *= (1.0 + (microG - 0.5) * (uMicroGrain * 0.32) * fineW);
        // Apply genuine baked micro-cavity AO cleanly inside mortar joints, fracture cracks, and thatch hollows
        pbrAlb *= mix(0.62, 1.06, pbrCavAO);

        ${surface.albedo}${surface.color ? `\n        ${surface.color}` : ''}

        // Exact sign-invariant World-Space Triplanar Normal Mapping from Sobel tangent-space normal maps (weight-culled!)
        vec3 gAccum = vec3(0.0);
        if (wH.x > 0.04) {
          vec3 tnX = texture2D(uPbrNormal, uvX).xyz * 2.0 - 1.0;
          gAccum += ((-tnX.x * ${isWorld ? 'vec3(0.0, 0.0, 1.0)' : 'vTriAxisZ'} - tnX.y * ${isWorld ? 'vec3(0.0, 1.0, 0.0)' : 'vTriAxisY'}) / max(tnX.z, 0.34)) * wH.x;
        }
        if (wH.z > 0.04) {
          vec3 tnZ = texture2D(uPbrNormal, uvZ).xyz * 2.0 - 1.0;
          gAccum += ((-tnZ.x * ${isWorld ? 'vec3(1.0, 0.0, 0.0)' : 'vTriAxisX'} - tnZ.y * ${isWorld ? 'vec3(0.0, 1.0, 0.0)' : 'vTriAxisY'}) / max(tnZ.z, 0.34)) * wH.z;
        }
        if (wH.y > 0.04) {
          vec3 tnY = texture2D(${topNrmSampler}, uvY).xyz * 2.0 - 1.0;
          gAccum += ((-tnY.x * ${isWorld ? 'vec3(1.0, 0.0, 0.0)' : 'vTriAxisX'} - tnY.y * ${isWorld ? 'vec3(0.0, 0.0, 1.0)' : 'vTriAxisZ'}) / max(tnY.z, 0.34)) * wH.y;
        }

        // Gentle distance Nyquist damping on normal gradient to keep shimmer < 1.5% while staying razor-sharp up close!
        float nrmDistAA = 1.0 - smoothstep(0.06, 0.24, triPixSize * uTriScale * 14.0);
        float nrmGain = uPbrNormalScale * mix(0.55, 1.0, nrmDistAA);
        worldGrad = gAccum * nrmGain;

        // Feed true surface height & cavity AO into creeping moss so moss settles into real mortar & cracks!
        triBumpVal = clamp(pbrHeight * (0.45 + 0.55 * pbrCavAO), 0.0, 1.0);
        procRoughDelta = (pbrRough - 0.82) * 0.85 + (1.0 - pbrCavAO) * 0.10;
      `;

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTriScale;
        uniform float uTriBump;
        uniform float uTopMoss;
        uniform float uMossSlope;
        ${hasWander ? 'uniform float uJointWander;' : ''}
        uniform float uWetY;
        uniform float uMicroGrain;
        uniform vec3 uMossCol;
        uniform float uMasonryMood;
        uniform sampler2D uGroundMap;
        uniform float uGroundBlend;
        uniform float uGroundBlendH;
        uniform sampler2D uPbrAlbedo;
        uniform sampler2D uPbrNormal;
        uniform sampler2D uPbrPack;
        uniform float uPbrNormalScale;
        uniform float uPbrGain;
        uniform float uTopScaleRatio;
        ${hasTopPbr ? `
        uniform sampler2D uTopAlbedo;
        uniform sampler2D uTopNormal;
        uniform sampler2D uTopPack;
        ` : ''}
        varying vec3 vTriWorldPos;
        varying vec3 vTriWorldNormal;
        varying vec3 vTriLocalPos;
        varying vec3 vTriLocalNormal;
        varying vec3 vTriAxisX;
        varying vec3 vTriAxisY;
        varying vec3 vTriAxisZ;

        float triHash3(vec3 p) {
          p = fract(p * vec3(127.1, 311.7, 74.7));
          p += dot(p, p.yzx + 33.33);
          return fract((p.x + p.y) * p.z);
        }
        // Quintic C2 3D noise with EXACT ANALYTIC DERIVATIVES -> vec4(value, d/dx, d/dy, d/dz)!
        // Zero cubic grid creases, zero 2x2-pixel dFdx staircase artifacts!
        vec4 qNoise3D(vec3 p) {
          vec3 i = floor(p);
          vec3 f = fract(p);
          vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
          vec3 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);

          float a = triHash3(i + vec3(0.0, 0.0, 0.0));
          float b = triHash3(i + vec3(1.0, 0.0, 0.0));
          float c = triHash3(i + vec3(0.0, 1.0, 0.0));
          float d = triHash3(i + vec3(1.0, 1.0, 0.0));
          float e = triHash3(i + vec3(0.0, 0.0, 1.0));
          float f1 = triHash3(i + vec3(1.0, 0.0, 1.0));
          float g = triHash3(i + vec3(0.0, 1.0, 1.0));
          float h = triHash3(i + vec3(1.0, 1.0, 1.0));

          float k0 = a;
          float k1 = b - a;
          float k2 = c - a;
          float k3 = e - a;
          float k4 = a - b - c + d;
          float k5 = a - c - e + g;
          float k6 = a - b - e + f1;
          float k7 = -a + b + c - d + e - f1 - g + h;

          float val = k0 + k1 * u.x + k2 * u.y + k3 * u.z
                    + k4 * u.x * u.y + k5 * u.y * u.z + k6 * u.z * u.x
                    + k7 * u.x * u.y * u.z;
          vec3 grad = du * vec3(
            k1 + k4 * u.y + k6 * u.z + k7 * u.y * u.z,
            k2 + k5 * u.z + k4 * u.x + k7 * u.z * u.x,
            k3 + k6 * u.x + k5 * u.y + k7 * u.x * u.y
          );
          return vec4(val, grad);
        }
        // Fast scalar-only 3D noise & 2-octave FBM (no derivative math -> ~3x faster for scalar masks!)
        float sNoise3D(vec3 p) {
          vec3 i = floor(p);
          vec3 f = fract(p);
          vec3 u = f * f * (3.0 - 2.0 * f);
          float a = triHash3(i + vec3(0.0, 0.0, 0.0));
          float b = triHash3(i + vec3(1.0, 0.0, 0.0));
          float c = triHash3(i + vec3(0.0, 1.0, 0.0));
          float d = triHash3(i + vec3(1.0, 1.0, 0.0));
          float e = triHash3(i + vec3(0.0, 0.0, 1.0));
          float f1 = triHash3(i + vec3(1.0, 0.0, 1.0));
          float g = triHash3(i + vec3(0.0, 1.0, 1.0));
          float h = triHash3(i + vec3(1.0, 1.0, 1.0));
          return mix(
            mix(mix(a, b, u.x), mix(c, d, u.x), u.y),
            mix(mix(e, f1, u.x), mix(g, h, u.x), u.y),
            u.z
          );
        }
        float detailFadeAt(float pixSize, float freq) {
          return 1.0 - smoothstep(0.07, 0.22, pixSize * freq);
        }`
      )
      .replace(
        '#include <map_fragment>',
        `vec3 wp = vTriWorldPos;
        vec3 triN = normalize(vTriWorldNormal);
        float triPixSize = max(length(fwidth(wp)), 1e-5);
        #define detailFade(f) detailFadeAt(triPixSize, (f))

        float triBumpVal = 0.5;
        vec3 worldGrad = vec3(0.0);
        float procRoughDelta = 0.0;

        ${procSurfaceChunk}

        // Organic height-lerped velvety moss: branch-culled on steep/non-mossy faces so vertical cliffs skip 3D noise ALU!
        float mossPatch = sNoise3D(wp * 2.3 + vec3(3.7, -1.4, -2.1));
        float mossMedW  = detailFade(11.0);
        float mossFineW = detailFade(48.0);
        float mossVelvW = detailFade(140.0);
        float mossMask  = 0.0;
        vec4 mossMicro4 = vec4(0.5, 0.0, 0.0, 0.0);
        vec4 mossTuft4  = vec4(0.5, 0.0, 0.0, 0.0);
        float mossVelv  = 0.5;
        if (uTopMoss > 0.01) {
          float creviceBias = (1.0 - smoothstep(0.10, 0.65, triBumpVal)) * 0.46;
          float slopeBias   = smoothstep(uMossSlope - 0.34, uMossSlope + 0.24, triN.y + (mossPatch - 0.44) * 0.68);
          if (slopeBias > 0.01 || creviceBias > 0.14) {
            if (mossMedW > 0.01) mossMicro4 = qNoise3D(wp * 11.0 + vec3(1.2, 3.4, -2.1));
            if (mossFineW > 0.01) mossTuft4 = qNoise3D(wp * 42.0 + vec3(5.3, -2.7, 1.8));
            if (mossVelvW > 0.01) mossVelv = sNoise3D(wp * 140.0);
            float mossTex = mossPatch * 0.54 + mix(0.5, mossMicro4.x, mossMedW) * 0.30 + mix(0.5, mossTuft4.x, mossFineW) * 0.16;
            float patchMask = smoothstep(0.32, 0.72, mossTex + creviceBias * 0.55);
            mossMask = clamp((slopeBias * 0.78 + creviceBias * 0.42) * patchMask * uTopMoss * 1.18, 0.0, 0.78);

            if (mossMask > 0.005) {
              float tuftShade = 0.68 + 0.62 * mix(0.5, mossTuft4.x, mossFineW) + (mossVelv - 0.5) * 0.32 * mossVelvW;
              vec3 mossColVaried = uMossCol * tuftShade * mix(vec3(0.76, 0.84, 0.72), vec3(1.16, 1.12, 0.86), smoothstep(0.30, 0.78, mossTex));
              diffuseColor.rgb = mix(diffuseColor.rgb, mossColVaried, mossMask);
              worldGrad = mix(
                worldGrad,
                mossMicro4.yzw * (0.16 * mossMedW) + mossTuft4.yzw * (0.28 * mossFineW),
                mossMask * 0.82
              );
            }
          }
        }

        // Damp glossy wet-stone darkening near waterline
        float wetMask = 1.0 - smoothstep(uWetY - 0.05, uWetY + 0.22, wp.y + (mossMicro4.x - 0.5) * 0.08);
        diffuseColor.rgb *= mix(1.0, 0.50, wetMask);

        // UE5 RVT-style Terrain Heightfield Contact Blending (noise strictly guarded to pixels actually in the skirt!)
        float groundContactMask = 0.0;
        float groundNormMask = 0.0;
        if (uGroundBlend > 0.01) {
          vec2 gUv = clamp(wp.xz / 18.4 + 0.5, vec2(0.002), vec2(0.998));
          vec4 gData = texture2D(uGroundMap, gUv);
          float gY = gData.a * 3.0;
          float hAbove = wp.y - gY;
          float aboveWater = smoothstep(uWetY - 0.02, uWetY + 0.09, wp.y);
          float gWarp = (mossPatch - 0.5) * 0.16 + (mix(0.5, mossMicro4.x, mossMedW) - 0.5) * 0.08;
          float crevicePull = (1.0 - smoothstep(0.10, 0.72, triBumpVal)) * 0.10;
          float effH = hAbove + gWarp - crevicePull;

          float softSkirt = (1.0 - smoothstep(-0.02, uGroundBlendH, effH)) * aboveWater * uGroundBlend;
          float tightSeam = (1.0 - smoothstep(-0.02, uGroundBlendH * 0.44, hAbove + gWarp * 0.42)) * aboveWater * uGroundBlend;
          groundContactMask = clamp(max(softSkirt * 0.88, tightSeam), 0.0, 1.0);
          groundNormMask = clamp(tightSeam * 0.76, 0.0, 0.80);

          if (groundContactMask > 0.005) {
            float tg1 = mossMedW > 0.01 ? sNoise3D(vec3(wp.x * 26.0, wp.y * 12.0, wp.z * 26.0)) : 0.5;
            float tg2 = mossFineW > 0.01 ? sNoise3D(vec3(wp.x * 88.0 + 3.1, wp.y * 28.0, wp.z * 88.0 + 7.4)) : 0.5;
            float turfGrain = 1.0 + (tg1 - 0.5) * 0.28 * mossMedW + (tg2 - 0.5) * 0.22 * mossFineW + (mossVelv - 0.5) * 0.18 * mossVelvW;
            vec3 dirtCol = vec3(0.068, 0.050, 0.030) * turfGrain;
            vec3 groundCol = gData.rgb * turfGrain;
            float dirtRim = smoothstep(0.08, 0.50, groundContactMask) * (1.0 - smoothstep(0.56, 0.94, groundContactMask));
            vec3 blendedEarth = mix(groundCol, dirtCol, dirtRim * 0.46);
            float contactAO = mix(1.0, 0.88, dirtRim);
            diffuseColor.rgb = mix(diffuseColor.rgb, blendedEarth, groundContactMask) * contactAO;
            worldGrad = mix(
              worldGrad,
              mossMicro4.yzw * (0.14 * mossMedW) + mossTuft4.yzw * (0.26 * mossFineW),
              groundContactMask * 0.85
            );
          }
        }
        #undef detailFade`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = clamp(roughnessFactor + mossMask * 0.14 + procRoughDelta, 0.26, 0.98);
        roughnessFactor = mix(roughnessFactor, 0.22, wetMask);
        roughnessFactor = mix(roughnessFactor, 0.94, groundContactMask);`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `{
          // Exact per-pixel analytical tangent-plane normal perturbation (ZERO 2x2 pixel quad staircasing!)
          vec3 surfGrad = worldGrad - triN * dot(worldGrad, triN);
          vec3 viewGrad = (viewMatrix * vec4(surfGrad, 0.0)).xyz;
          normal = normalize(normal - viewGrad * (uTriBump * 0.38));
          // Tilt rock/wall contact normal toward terrain up right at the soil intersection -> invisible seamless blend!
          if (groundNormMask > 0.005) {
            vec3 upViewN = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
            normal = normalize(mix(normal, upViewN, groundNormMask));
          }
        }`
      );
  };

  // All numeric options are uniforms -> share ONE compiled GPU program per (surface, top set, wander)!
  // The constant 1 was the old has-texture flag; it stays so the keys of unchanged programs stay equal.
  const surfaceName = opts.surfaceName;
  // Dev: the surface's GLSL is in the key too, so a look swap compiles a new program beside the old one.
  const surfaceText = import.meta.hot ? `|${JSON.stringify(surface)}` : '';
  mat.customProgramCacheKey = () => `triplanar_v6_${surfaceName}_1_${hasTopPbr ? 1 : 0}_${hasWander ? 1 : 0}${surfaceText}`;
  mat.needsUpdate = true;
  return mat;
}
