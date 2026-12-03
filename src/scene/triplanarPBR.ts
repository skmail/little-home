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

export type ProceduralSurfaceMode = 'default' | 'rock' | 'masonry' | 'roof' | 'wood';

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
  /** Optional custom tint for top moss (linear RGB). */
  mossColor?: [number, number, number];
  procMode?: ProceduralSurfaceMode;
  stoneRows?: number;
  masonryMood?: number;
  /** Seamless forged PBR texture triplet (albedo, tangent normal, packed [roughness, cavityAO, height]). */
  pbrSet?: PBRMaterialSet;
  /** Optional distinct PBR triplet for top/horizontal (+Y/-Y) surfaces (e.g. cracked coping flagstones). */
  topPbrSet?: PBRMaterialSet;
  /** Scale multiplier for forged normal map relief (default 1.0). */
  pbrNormalScale?: number;
  /** Linear albedo gain multiplier for harmonizing forged PBR textures with vertex colors/tints (default 1.0). */
  pbrGain?: number;
  /** Scale ratio for Y-axis top projection relative to side scale (default 0.88). */
  topScaleRatio?: number;
  /** Terrain heightfield contact blend strength (0..1). Defaults to 1.0 for rock, 0.45 for masonry, 0 otherwise. */
  groundBlend?: number;
  /** Height above terrain (in world units) over which soil & moss creep up the rock/wall base. */
  groundBlendHeight?: number;
}

/**
 * Infinite-Resolution & Forged-Atlas Procedural Triplanar PBR:
 * - When `pbrSet` is provided: uses height-modulated seamless triplanar sampling over 100% procedural
 *   Substance-grade PBR atlases (albedo + Sobel tangent normal + [roughness, cavityAO, height]),
 *   blending raised stones organically across beveled corners with ZERO ruler cuts, world-space
 *   Whiteout/UDN normal perturbation, macro weathering anti-tiling, and crevice-packed creeping moss!
 * - When `pbrSet` is omitted: falls back to exact analytical C2 quintic 3D procedural shading.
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
  const mossColor = opts.mossColor ?? [0.16, 0.24, 0.05];
  const procMode: ProceduralSurfaceMode = opts.procMode ?? 'default';
  const stoneRows = opts.stoneRows ?? 12.0;
  const masonryMood = opts.masonryMood ?? 0.0;
  const pbrSet = opts.pbrSet;
  const topPbrSet = opts.topPbrSet;
  const pbrNormalScale = opts.pbrNormalScale ?? 1.0;
  const pbrGain = opts.pbrGain ?? 1.0;
  const topScaleRatio = opts.topScaleRatio ?? 0.88;
  const groundBlend = opts.groundBlend ?? (procMode === 'rock' ? 1.0 : procMode === 'masonry' ? 0.42 : 0.0);
  const groundBlendHeight = opts.groundBlendHeight ?? (procMode === 'rock' ? 0.28 : 0.14);
  const hasPbr = Boolean(pbrSet);
  const hasTopPbr = Boolean(pbrSet && topPbrSet);
  const hasWander = hasPbr && jointWander > 0;

  if (hasPbr || procMode === 'rock' || procMode === 'masonry' || procMode === 'wood') {
    mat.map = null;
    mat.bumpMap = null;
  }

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTriScale = { value: scale };
    shader.uniforms.uTriBump = { value: bumpStrength };
    shader.uniforms.uTopMoss = { value: topMoss };
    shader.uniforms.uMossSlope = { value: mossSlope };
    if (hasWander) shader.uniforms.uJointWander = { value: jointWander };
    shader.uniforms.uWetY = { value: wetY };
    shader.uniforms.uMicroGrain = { value: microGrain };
    shader.uniforms.uMossCol = { value: new THREE.Vector3(...mossColor) };
    shader.uniforms.uStoneRows = { value: stoneRows };
    shader.uniforms.uMasonryMood = { value: masonryMood };
    shader.uniforms.uGroundMap = GLOBAL_GROUND_MAP;
    shader.uniforms.uGroundBlend = { value: groundBlend };
    shader.uniforms.uGroundBlendH = { value: groundBlendHeight };
    if (pbrSet) {
      shader.uniforms.uPbrAlbedo = { value: pbrSet.albedo };
      shader.uniforms.uPbrNormal = { value: pbrSet.normal };
      shader.uniforms.uPbrPack = { value: pbrSet.pack };
      shader.uniforms.uPbrNormalScale = { value: pbrNormalScale };
      shader.uniforms.uPbrGain = { value: pbrGain };
      shader.uniforms.uTopScaleRatio = { value: topScaleRatio };
      if (topPbrSet) {
        shader.uniforms.uTopAlbedo = { value: topPbrSet.albedo };
        shader.uniforms.uTopNormal = { value: topPbrSet.normal };
        shader.uniforms.uTopPack = { value: topPbrSet.pack };
      }
    }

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

    let procSurfaceChunk = '';
    if (hasPbr) {
      const topAlbSampler = hasTopPbr ? 'uTopAlbedo' : 'uPbrAlbedo';
      const topNrmSampler = hasTopPbr ? 'uTopNormal' : 'uPbrNormal';
      const topPckSampler = hasTopPbr ? 'uTopPack' : 'uPbrPack';
      const isWood = procMode === 'wood';
      const isRoof = procMode === 'roof';
      const isWorldRock = procMode === 'rock';
      procSurfaceChunk = /* glsl */ `
        // === SUBSTANCE-GRADE PROCEDURAL PBR TRIPLANAR ATLAS WITH HEIGHT-MODULATED EDGE INTERLOCKING ===
        vec3 lp = ${isWorldRock ? 'wp' : 'vTriLocalPos'};
        vec3 locN = normalize(${isWorldRock ? 'vTriWorldNormal' : 'vTriLocalNormal'});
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
        float macroShade = (0.82 + 0.34 * macroW) * (0.90 + 0.18 * rainW) * mix(1.0, 0.88, dampBase * ${isRoof ? '0.18' : '0.42'});
        pbrAlb *= macroShade * moodDark * uPbrGain;
        pbrAlb *= (1.0 + (microG - 0.5) * (uMicroGrain * 0.32) * fineW);
        // Apply genuine baked micro-cavity AO cleanly inside mortar joints, fracture cracks, and thatch hollows
        pbrAlb *= mix(0.62, 1.06, pbrCavAO);

        ${isRoof
          ? `// Preserve roof slab golden/emerald tint & eave shading without crushing earthy thatch/twig browns into neon green
        float roofVColLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
        vec3 roofTint = mix(vec3(roofVColLuma), diffuseColor.rgb, 0.42) * 1.48;
        diffuseColor.rgb = roofTint * pbrAlb;`
          : `diffuseColor.rgb *= pbrAlb;`}

        // Exact sign-invariant World-Space Triplanar Normal Mapping from Sobel tangent-space normal maps (weight-culled!)
        vec3 gAccum = vec3(0.0);
        if (wH.x > 0.04) {
          vec3 tnX = texture2D(uPbrNormal, uvX).xyz * 2.0 - 1.0;
          gAccum += ((-tnX.x * ${isWorldRock ? 'vec3(0.0, 0.0, 1.0)' : 'vTriAxisZ'} - tnX.y * ${isWorldRock ? 'vec3(0.0, 1.0, 0.0)' : 'vTriAxisY'}) / max(tnX.z, 0.34)) * wH.x;
        }
        if (wH.z > 0.04) {
          vec3 tnZ = texture2D(uPbrNormal, uvZ).xyz * 2.0 - 1.0;
          gAccum += ((-tnZ.x * ${isWorldRock ? 'vec3(1.0, 0.0, 0.0)' : 'vTriAxisX'} - tnZ.y * ${isWorldRock ? 'vec3(0.0, 1.0, 0.0)' : 'vTriAxisY'}) / max(tnZ.z, 0.34)) * wH.z;
        }
        if (wH.y > 0.04) {
          vec3 tnY = texture2D(${topNrmSampler}, uvY).xyz * 2.0 - 1.0;
          gAccum += ((-tnY.x * ${isWorldRock ? 'vec3(1.0, 0.0, 0.0)' : 'vTriAxisX'} - tnY.y * ${isWorldRock ? 'vec3(0.0, 0.0, 1.0)' : 'vTriAxisZ'}) / max(tnY.z, 0.34)) * wH.y;
        }

        // Gentle distance Nyquist damping on normal gradient to keep shimmer < 1.5% while staying razor-sharp up close!
        float nrmDistAA = 1.0 - smoothstep(0.06, 0.24, triPixSize * uTriScale * 14.0);
        float nrmGain = uPbrNormalScale * mix(0.55, 1.0, nrmDistAA);
        worldGrad = gAccum * nrmGain;

        // Feed true surface height & cavity AO into creeping moss so moss settles into real mortar & cracks!
        triBumpVal = clamp(pbrHeight * (0.45 + 0.55 * pbrCavAO), 0.0, 1.0);
        procRoughDelta = (pbrRough - 0.82) * 0.85 + ${isWood ? '(1.0 - pbrCavAO) * 0.08' : '(1.0 - pbrCavAO) * 0.10'};
      `;
    } else if (procMode === 'rock') {
      procSurfaceChunk = /* glsl */ `
        // === CRISP FRACTURED GRANITE & MOSSY STREAM BOULDERS WITH ANALYTIC 3D CLEAVAGE ===
        vec3 rw = wp * (uTriScale * 1.95);
        vec4 fBroad = qFbm3D(rw * 1.20);
        vec4 fMed   = qFbm3D(rw * 3.45 + vec3(3.7, -1.9, 5.1));
        vec4 fFine  = qFbm3D(wp * 20.0 + vec3(2.1, 4.3, -1.7));

        // Subtle rocky cleavage crevices (darkened fracture lines, NEVER smooth pale marbling veins!)
        float strataFade = detailFade(uTriScale * 9.0);
        float strataP = (wp.y * 9.2 + wp.x * 2.1) * uTriScale + fBroad.x * 3.0 + fMed.x * 1.4;
        float strata = mix(0.5, 0.5 + 0.5 * sin(strataP), strataFade);

        float medFade = detailFade(uTriScale * 6.5);
        float fracCrevice = smoothstep(0.02, 0.22, abs(fMed.x - 0.5) * 2.0);
        float crevice = smoothstep(0.08, 0.48, fMed.x * 0.55 + fBroad.x * 0.45) * mix(0.62, 1.0, fracCrevice);

        // Crisp multi-scale granite mineral grain, dark biotite pits & quartz crystals
        float w1 = detailFade(28.0);
        float w2 = detailFade(92.0);
        float w3 = detailFade(220.0);
        float grain1 = qNoise3D(wp * 46.0 + vec3(1.4, 5.2, 2.7)).x;
        float grain2 = qNoise3D(wp * 124.0 + vec3(6.3, 2.1, 8.4)).x;
        float grain3 = qNoise3D(wp * 260.0 + vec3(3.9, 8.7, 1.2)).x;
        float quartz = smoothstep(0.72, 0.90, grain2) * w2 * 0.22 + smoothstep(0.74, 0.92, grain3) * w3 * 0.14;
        float mica   = smoothstep(0.68, 0.88, 1.0 - grain2) * w2 * 0.28 + smoothstep(0.70, 0.90, 1.0 - grain3) * w3 * 0.18;

        // Authentic weathered cool-slate & warm mountain granite palette
        vec3 darkSlate    = vec3(0.044, 0.049, 0.054);
        vec3 midGranite   = vec3(0.155, 0.164, 0.170);
        vec3 sunlitSilver = vec3(0.325, 0.330, 0.320);
        vec3 warmLichen   = vec3(0.21, 0.222, 0.155);

        float litMix = clamp(fBroad.x * 0.54 + fMed.x * 0.28 + strata * 0.18, 0.0, 1.0);
        vec3 rockCol = mix(darkSlate, midGranite, smoothstep(0.12, 0.56, litMix));
        rockCol = mix(rockCol, sunlitSilver, smoothstep(0.54, 0.92, litMix));
        rockCol = mix(rockCol, warmLichen, smoothstep(0.58, 0.86, fBroad.x) * 0.26);
        rockCol *= mix(0.46, 1.12, crevice);
        rockCol *= (1.0 + (fFine.x - 0.5) * 0.36 * w1 + (grain1 - 0.5) * 0.30 * w1
                     + (grain2 - 0.5) * 0.24 * w2 + (grain3 - 0.5) * 0.16 * w3);
        rockCol *= (1.0 - mica);
        rockCol += vec3(0.28, 0.29, 0.28) * quartz;

        diffuseColor.rgb *= rockCol * 1.42;
        worldGrad = fBroad.yzw * (0.44 * uTriScale)
                  + fMed.yzw   * (0.42 * uTriScale * medFade)
                  + fFine.yzw  * (0.26 * w1);
        triBumpVal = crevice;
        procRoughDelta = (1.0 - crevice) * 0.18 - quartz * 0.20;
      `;
    } else if (procMode === 'masonry') {
      procSurfaceChunk = /* glsl */ `
        // === SEAMLESS HEIGHT-BLENDED TRIPLANAR HAND-HEWN LIMESTONE MASONRY ===
        // Eliminates hard 45-degree if/else cuts! Smoothly blends X, Y, Z stone faces across beveled edges
        // and curved coping stones with unified limestone mineral grain and recessed dusty-lime mortar!
        vec3 lp = vTriLocalPos;
        vec3 locN = normalize(vTriLocalNormal);

        // Soft organic triplanar weights warped subtly by 3D rock noise so edge transitions follow stone grain (ZERO ruler cuts!)
        float w1 = detailFade(22.0);
        float w2 = detailFade(72.0);
        float w3 = detailFade(190.0);
        vec4 edgeWarpN = qFbm3D(wp * 5.2 + vec3(1.7, -2.3, 3.1));
        vec3 blendN = pow(max(abs(locN) + (edgeWarpN.x - 0.5) * 0.14, vec3(0.001)), vec3(3.4));
        blendN /= max(0.0001, blendN.x + blendN.y + blendN.z);

        vec4 ms = vec4(0.0);
        vec3 bevelWorldG = vec3(0.0);
        float cellAA = 0.0;
        float hSun = 0.0;

        if (blendN.y > 0.015) {
          vec2 uvY = lp.xz;
          vec2 gY; float aaY;
          // Harmonized coping/flagstone scale (0.58x wall courses -> unified stone scale across top & side edges!)
          vec4 mY = evalProcFlagstone(uvY, uStoneRows * 0.58, 3.91, gY, aaY);
          vec2 dGY; float dAAY;
          float hY = evalProcFlagstone(uvY + vec2(0.012, 0.010), uStoneRows * 0.58, 3.91, dGY, dAAY).w;
          ms += mY * blendN.y;
          hSun += hY * blendN.y;
          cellAA += aaY * blendN.y;
          bevelWorldG += (vTriAxisX * gY.x + vTriAxisZ * gY.y) * blendN.y;
        }
        if (blendN.x > 0.015) {
          vec2 uvX = lp.zy + vec2(0.13, 0.0);
          vec2 gX; float aaX;
          vec4 mX = evalProcMasonry(uvX, uStoneRows, 1.37, gX, aaX);
          vec2 dGX; float dAAX;
          float hX = evalProcMasonry(uvX + vec2(0.008, 0.014), uStoneRows, 1.37, dGX, dAAX).w;
          ms += mX * blendN.x;
          hSun += hX * blendN.x;
          cellAA += aaX * blendN.x;
          bevelWorldG += (vTriAxisZ * gX.x + vTriAxisY * gX.y) * blendN.x;
        }
        if (blendN.z > 0.015) {
          vec2 uvZ = lp.xy + vec2(0.29, 0.0);
          vec2 gZ; float aaZ;
          vec4 mZ = evalProcMasonry(uvZ, uStoneRows, 7.13, gZ, aaZ);
          vec2 dGZ; float dAAZ;
          float hZ = evalProcMasonry(uvZ + vec2(0.010, 0.014), uStoneRows, 7.13, dGZ, dAAZ).w;
          ms += mZ * blendN.z;
          hSun += hZ * blendN.z;
          cellAA += aaZ * blendN.z;
          bevelWorldG += (vTriAxisX * gZ.x + vTriAxisY * gZ.y) * blendN.z;
        }

        // Rich multi-scale 3D weathered limestone mineral grain, pitting & chisel marks (shared identically across ALL faces!)
        vec4 stoneGrain = qFbm3D(wp * 16.0 + vec3(ms.y * 9.0 * cellAA, ms.z * 6.0 * cellAA, 2.3));
        vec4 fineGrain4 = qFbm3D(wp * 46.0 + vec3(3.1, -1.7, 5.4));
        float finePore  = qNoise3D(wp * 95.0 + vec3(ms.z * 11.0 * cellAA)).x;
        float sandGrit  = qNoise3D(wp * 210.0 + vec3(4.1, 7.3, 2.9)).x;
        float macroWeath = qFbm3D(wp * 0.90 + vec3(1.4, -2.3, 3.1)).x;
        float rainStreak = qFbm3D(vec3((wp.x + wp.z) * 2.8, wp.y * 0.55, (wp.x - wp.z) * 2.8)).x;

        // Subtle realistic per-block depth & soft self-shadowing (NEVER turns mortar into pitch-black cartoon ink!)
        float stoneMask = clamp(ms.x, 0.0, 1.0);
        float blockDepthLit = mix(1.0, mix(0.80, 1.18, clamp(ms.w, 0.0, 1.0)), cellAA);
        float rawSelfShadow = 1.0 - clamp((hSun - ms.w) * 1.15, 0.0, 0.28);
        float blockSelfShadow = mix(1.0, mix(0.86, rawSelfShadow, stoneMask), cellAA);

        // Photorealistic weathered medieval limestone rubble palette (warm cream-ivory, silver-grey & buff taupe)
        float msToneY = mix(0.50, ms.y, cellAA);
        float msToneZ = mix(0.50, ms.z, cellAA);
        float isDarkAccent = smoothstep(0.80, 0.92, ms.y) * cellAA;
        float stoneLuma = mix(0.36 + msToneY * 0.32, 0.20 + msToneZ * 0.12, isDarkAccent);
        stoneLuma *= mix(1.0, 0.91, uMasonryMood);
        vec3 warmTint = mix(vec3(0.95, 0.94, 0.90), vec3(1.08, 1.02, 0.91), msToneZ);
        vec3 stoneCol = vec3(stoneLuma) * warmTint * blockDepthLit;

        // Crisp rocky pitting, mineral quartz flecks & dark limestone pores (kills smooth plastic look up close!)
        float mineralSpeck = (smoothstep(0.70, 0.88, finePore) * 0.16 - smoothstep(0.72, 0.90, 1.0 - finePore) * 0.18) * w2;
        stoneCol *= (0.78 + 0.38 * macroWeath) * (0.86 + 0.26 * rainStreak);
        stoneCol *= (1.0 + (stoneGrain.x - 0.5) * 0.38 * w1 + (fineGrain4.x - 0.5) * 0.30 * w2 + (sandGrit - 0.5) * 0.20 * w3);
        stoneCol += vec3(mineralSpeck);

        // Subtle damp algae & pale lichen patina across weathered stone hollows
        float dampHeight = 1.0 - smoothstep(0.8, 3.0, wp.y);
        float wallMossN = qFbm3D(wp * 2.4 + vec3(2.1, -1.4, 3.7)).x;
        float algaeStain = smoothstep(0.48, 0.84, wallMossN + dampHeight * 0.20 + (1.0 - ms.w) * 0.14 * cellAA) * (0.24 + uMasonryMood * 0.20);
        vec3 agedGreen = vec3(0.11, 0.155, 0.052) * (0.76 + 0.48 * mix(0.5, stoneGrain.x, w1));
        stoneCol = mix(stoneCol, agedGreen, clamp(algaeStain * 0.38, 0.0, 0.40));

        float lichenFade = detailFade(14.0);
        float lichenPatch = smoothstep(0.72, 0.88, qNoise3D(wp * 14.0 + vec3(4.2, 1.1, 7.3)).x) * stoneMask * smoothstep(0.32, 0.72, macroWeath) * lichenFade;
        stoneCol = mix(stoneCol, vec3(0.40, 0.39, 0.30), lichenPatch * 0.32);

        // Warm weathered dusty sandy-lime mortar (authentic recessed limestone mortar — NEVER black Sharpie outlines!)
        vec3 dryMortar  = mix(vec3(0.245, 0.230, 0.200), vec3(0.185, 0.175, 0.152), uMasonryMood);
        vec3 mossMortar = vec3(0.105, 0.138, 0.052);
        float jointMoss = clamp(smoothstep(0.34, 0.74, wallMossN + dampHeight * 0.26) * (0.50 + uMasonryMood * 0.26), 0.0, 0.68);
        vec3 mortarBase = mix(dryMortar, mossMortar, jointMoss) * (0.84 + 0.32 * macroWeath) * (1.0 + (sandGrit - 0.5) * 0.36 * w3 + (finePore - 0.5) * 0.26 * w2);

        float edgeAO = mix(1.0, mix(0.80, 1.05, smoothstep(0.05, 0.58, stoneMask)), cellAA);
        vec3 masonryCol = mix(mortarBase, stoneCol, stoneMask) * edgeAO * blockSelfShadow;

        diffuseColor.rgb *= masonryCol * 1.24;
        // Tactile chiseled limestone relief: balanced stone bevels + crisp multi-scale mineral granulation!
        worldGrad = bevelWorldG * (0.52 * cellAA)
                  + stoneGrain.yzw * (0.34 * w1 * (0.50 + 0.50 * stoneMask))
                  + fineGrain4.yzw * (0.20 * w2 * (0.55 + 0.45 * stoneMask));
        triBumpVal = clamp(stoneMask * (0.45 + 0.55 * ms.w), 0.0, 1.0);
        procRoughDelta = (1.0 - stoneMask) * 0.14 + algaeStain * 0.08 + (0.5 - finePore) * 0.10 * w2;
      `;
    } else if (procMode === 'wood') {
      procSurfaceChunk = /* glsl */ `
        // === OBJECT-LOCAL ALIGNED WEATHERED VERTICAL OAK PLANKS WITH PRE-FRACT FWIDTH AA ===
        vec3 lp = vTriLocalPos;
        vec3 locW = triWeights(normalize(vTriLocalNormal));
        vec2 wuv = lp.zy * locW.x + lp.xy * locW.z + lp.xz * locW.y;
        float plankScale = uTriScale * 7.8;
        float pCoord = wuv.x * plankScale;
        // Continuous pre-fract filter width -> ZERO plank seam moire or shimmer at distance!
        float pFw = max(fwidth(pCoord), 0.0005);
        float plankAA = 1.0 - smoothstep(0.20, 0.54, pFw);
        float seamAA = max(0.028, pFw * 0.90);

        float pIdx = floor(pCoord);
        float pLocal = fract(pCoord);
        float pHash1 = triHash(vec2(pIdx, 13.7));
        float pHash2 = triHash(vec2(pIdx * 1.7, 31.3));

        float seamDist = min(pLocal, 1.0 - pLocal);
        float rawSeamMask = smoothstep(0.012, 0.012 + seamAA, seamDist);
        float seamMask = mix(0.88, rawSeamMask, plankAA);
        float seamSlope = (pLocal < 0.5 ? 1.0 : -1.0) * smoothstep(0.08 + seamAA, 0.012, seamDist) * 0.65 * plankAA;

        float w1 = detailFade(26.0);
        float w2 = detailFade(95.0);
        float w3 = detailFade(220.0);
        float ringAA = 1.0 - smoothstep(0.06, 0.20, pFw * 5.5);
        vec4 grain3 = qFbm3D(vec3(pLocal * 4.5 + pHash1 * 17.0, wuv.y * 1.8 + pHash2 * 9.0, pIdx * 0.7));
        float rings = mix(0.5, sin((pLocal * 11.0 + grain3.x * 4.6) * 3.14159) * 0.5 + 0.5, ringAA);
        float fiberFine = qNoise3D(vec3(pCoord * 24.0, wuv.y * 12.0, 1.3)).x;
        float fiberMicro = qNoise3D(vec3(pCoord * 72.0, wuv.y * 34.0, 4.7)).x;

        float plankTone = mix(0.90, 0.72 + 0.36 * pHash1, plankAA);
        float silvering = qFbm3D(wp * 2.1 + vec3(3.1)).x * 0.24;
        float baseL = (0.28 + 0.12 * mix(0.5, grain3.x, plankAA) + 0.06 * rings
                     + (fiberFine - 0.5) * 0.08 * w2 + (fiberMicro - 0.5) * 0.05 * w3) * plankTone;
        vec3 woodCol = vec3(
          baseL * (1.14 - silvering * 0.10),
          baseL * (0.85 - silvering * 0.02),
          baseL * (0.54 + silvering * 0.12)
        );
        woodCol *= mix(0.18, 1.0, seamMask);

        diffuseColor.rgb *= woodCol * 1.28;
        vec3 seamAxis = vTriAxisZ * locW.x + vTriAxisX * locW.z + vTriAxisX * locW.y;
        worldGrad = seamAxis * seamSlope + grain3.yzw * (0.08 * w1 * plankAA);
        triBumpVal = seamMask;
        procRoughDelta = (1.0 - seamMask) * 0.15;
      `;
    } else if (procMode === 'roof') {
      procSurfaceChunk = /* glsl */ `
        // === SHINGLED ROOF + CRISP VELVETY MOSS FIBERS WITH SMOOTH ANALYTIC NORMALS ===
        #ifdef USE_MAP
          vec4 sampledDiffuseColor = sampleTriColor(map, wp, triW, uTriScale);
          diffuseColor *= sampledDiffuseColor;
        #endif
        #ifdef USE_BUMPMAP
          triBumpVal = sampleTriGray(bumpMap, wp, triW, uTriScale);
        #endif
        float w1 = detailFade(26.0);
        float w2 = detailFade(84.0);
        vec4 rGrain = qFbm3D(wp * 18.0 + vec3(1.9));
        float fineFiber = qNoise3D(wp * 84.0).x;
        float cavityAO = mix(0.76, 1.08, smoothstep(0.08, 0.76, triBumpVal));
        diffuseColor.rgb *= cavityAO * (1.0 + (rGrain.x - 0.5) * 0.22 * w1 + (fineFiber - 0.5) * 0.18 * w2);
        worldGrad = rGrain.yzw * (0.16 * w1);
        procRoughDelta = mix(0.5, rGrain.x, w1) * 0.10;
      `;
    } else {
      procSurfaceChunk = /* glsl */ `
        #ifdef USE_MAP
          vec4 sampledDiffuseColor = sampleTriColor(map, wp, triW, uTriScale);
          diffuseColor *= sampledDiffuseColor;
        #endif
        #ifdef USE_BUMPMAP
          triBumpVal = sampleTriGray(bumpMap, wp, triW, uTriScale);
          float cavityAO = mix(0.78, 1.06, smoothstep(0.08, 0.76, triBumpVal));
          diffuseColor.rgb *= cavityAO;
        #endif
        float w1 = detailFade(22.0);
        float w2 = detailFade(84.0);
        vec4 gMed = qFbm3D(wp * 14.0);
        float gFine = qNoise3D(wp * 84.0).x;
        diffuseColor.rgb *= (1.0 + (gMed.x - 0.5) * uMicroGrain * w1 + (gFine - 0.5) * (uMicroGrain * 0.65) * w2);
        worldGrad = gMed.yzw * (0.14 * w1);
        procRoughDelta = (0.5 - gFine) * 0.08 * w2;
      `;
    }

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
        uniform float uStoneRows;
        uniform float uMasonryMood;
        uniform sampler2D uGroundMap;
        uniform float uGroundBlend;
        uniform float uGroundBlendH;
        ${hasPbr ? `
        uniform sampler2D uPbrAlbedo;
        uniform sampler2D uPbrNormal;
        uniform sampler2D uPbrPack;
        uniform float uPbrNormalScale;
        uniform float uPbrGain;
        uniform float uTopScaleRatio;
        ` : ''}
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

        float triHash(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.53);
          return fract(p.x * p.y);
        }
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
        // 3-octave Quintic C2 3D FBM returning vec4(value, analytic_d/dx, d/dy, d/dz)!
        vec4 qFbm3D(vec3 p) {
          vec4 res = vec4(0.0);
          float amp = 0.54;
          float freq = 1.0;
          for (int i = 0; i < 3; i++) {
            vec4 n = qNoise3D(p * freq + vec3(float(i) * 3.7, float(i) * 1.9, float(i) * 2.3));
            res.x += amp * n.x;
            res.yzw += amp * freq * n.yzw;
            freq *= 2.07;
            amp *= 0.48;
          }
          return res;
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
        float sFbm2(vec3 p) {
          return sNoise3D(p) * 0.66 + sNoise3D(p * 2.07 + vec3(3.7, 1.9, 2.3)) * 0.34;
        }
        float triNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
          return mix(
            mix(triHash(i), triHash(i + vec2(1.0, 0.0)), u.x),
            mix(triHash(i + vec2(0.0, 1.0)), triHash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }
        float triFbm(vec2 p) {
          float v = 0.0, a = 0.5;
          for (int i = 0; i < 3; i++) {
            v += a * triNoise(p);
            p = mat2(0.8, -0.6, 0.6, 0.8) * p * 2.04 + vec2(1.7, 3.1);
            a *= 0.5;
          }
          return v;
        }
        // Rigid, natural hand-hewn coursed limestone masonry with PRE-FRACT FWIDTH AA & analytic bevel gradient!
        // Razor-sharp chiseled edges up close, smoothly band-limited at overview distance (ZERO moire/flicker!)
        vec4 evalProcMasonry(vec2 uv, float rows, float seedOff, out vec2 bevelGrad, out float cellAA) {
          vec2 p = uv * vec2(rows, rows);
          // Continuous pre-fract filter width -> ZERO cell-boundary derivative spikes!
          vec2 pFw = max(fwidth(p), vec2(0.0005));
          float fw = max(pFw.x, pFw.y);
          float aa = max(0.032, fw * 0.85);
          // Separate albedo course visibility (stays legible at overview distance!) from bevel normal AA (fades earlier to prevent specular shimmer)
          cellAA = 1.0 - smoothstep(0.34, 0.82, fw);
          float bevelAA = 1.0 - smoothstep(0.16, 0.44, fw);

          // Organic hand-laid medieval fieldstone course irregularity (rough natural stones, NEVER ruler-drawn bricks!)
          float wX = (triNoise(p * 1.9 + vec2(seedOff, 2.3)) - 0.5) * 0.095;
          float wY = (triNoise(p * 1.9 + vec2(5.1, seedOff)) - 0.5) * 0.075;
          vec2 pw = p + vec2(wX, wY);

          float row = floor(pw.y);
          float rv = fract(pw.y);

          float rowHash = triHash(vec2(row, seedOff * 3.7));
          float widthScale = mix(0.46, 0.86, fract(rowHash * 5.13));
          float stagger = mod(row, 2.0) * 0.5 + (rowHash - 0.5) * 0.42;
          float colCoord = pw.x * widthScale + stagger;
          float col = floor(colCoord);
          float cu = fract(colCoord);

          // Organic per-block length & hand-dressed joint variation
          float jL = (triHash(vec2(col, row + seedOff)) - 0.5) * 0.20;
          float jR = (triHash(vec2(col + 1.0, row + seedOff)) - 0.5) * 0.20;
          float localU = (cu - jL) / max(0.28, 1.0 + jR - jL);
          if (localU < 0.0) { col -= 1.0; localU = 1.0 + localU; }
          else if (localU > 1.0) { col += 1.0; localU = localU - 1.0; }

          float h1 = triHash(vec2(col + seedOff * 1.9, row * 2.3 + 4.1));
          float h2 = triHash(vec2(col * 3.1 + 7.7, row + seedOff * 5.3));
          float h3 = triHash(vec2(col * 5.7 + 2.3, row * 4.1 + seedOff * 7.1));

          // Organic rough hand-chiseled rock edge nibble & rounded medieval stone shoulders (ZERO sharp rectangular bricks!)
          float chipFade = 1.0 - smoothstep(0.07, 0.22, fw * 7.5);
          float edgeChip = (triNoise(p * 6.5 + vec2(h1 * 9.0, h2 * 7.0)) - 0.5) * (0.095 * chipFade);
          vec2 centered = vec2(localU - 0.5, rv - 0.5);
          vec2 scaledC = centered * vec2(1.0 / widthScale, 1.0);
          vec2 q = abs(scaledC);
          float roundR = 0.068;
          vec2 halfBox = vec2(0.5 / widthScale - 0.056 - roundR, 0.440 - roundR);
          vec2 dVec = max(q - halfBox, 0.0);
          float cornerDist = length(dVec) + min(max(q.x - halfBox.x, q.y - halfBox.y), 0.0) - roundR + edgeChip;

          // ~24% of old stones have a weathered chipped corner crumbled back into recessed mortar!
          if (h3 > 0.76) {
            vec2 cSign = vec2(h1 > 0.5 ? 1.0 : -1.0, h2 > 0.5 ? 1.0 : -1.0);
            vec2 cPos = centered * cSign;
            float cCut = smoothstep(0.20, 0.44, cPos.x + cPos.y * 0.90);
            cornerDist += cCut * 0.14 * cellAA;
          }

          float rawMask = 1.0 - smoothstep(-aa * 1.4, aa * 1.6, cornerDist);
          float stoneMask = mix(0.82, rawMask, cellAA);

          // Strong physical protruding/recessed rubble depth ("chunky rough limestone blocks catching sunlight!")
          float rawOutIn = (h3 < 0.24) ? 0.22 : (h3 > 0.74 ? 0.94 : (0.44 + h1 * 0.36));
          float blockOutIn = mix(0.58, rawOutIn, cellAA);
          float height = stoneMask * blockOutIn;

          // Broad smooth 3D stone bevel slope normal (rounded bulging rubble stones catching directional key light!)
          float bevelZone = smoothstep(-0.20 - aa, -0.01, cornerDist) * (1.0 - smoothstep(0.01, 0.06 + aa, cornerDist));
          vec2 outDir = (q.x - halfBox.x > q.y - halfBox.y)
            ? vec2(sign(scaledC.x), 0.0)
            : vec2(0.0, sign(scaledC.y));
          // Individual hand-set stone face tilt
          vec2 tiltGrad = vec2((h2 - 0.5), (h1 - 0.5)) * (0.24 * stoneMask * bevelAA);
          bevelGrad = (-outDir * (bevelZone * (0.78 + 0.65 * blockOutIn)) + tiltGrad) * bevelAA;

          return vec4(stoneMask, h1, h2, height);
        }
        // Large irregular weathered medieval limestone flagstones with varied slab lengths, chipped corners & hairline cracks!
        vec4 evalProcFlagstone(vec2 uv, float scaleF, float seedOff, out vec2 bevelGrad, out float cellAA) {
          vec2 p = uv * scaleF;
          vec2 pFw = max(fwidth(p), vec2(0.0005));
          float fw = max(pFw.x, pFw.y);
          float aa = max(0.022, fw * 0.90);
          cellAA = 1.0 - smoothstep(0.24, 0.62, fw);

          float wX = (triNoise(p * 1.6 + vec2(seedOff, 1.7)) - 0.5) * 0.045;
          float wY = (triNoise(p * 1.6 + vec2(4.9, seedOff)) - 0.5) * 0.045;
          vec2 pw = p + vec2(wX, wY);
          float row = floor(pw.y);
          float rv = fract(pw.y);
          float rowHash = triHash(vec2(row, seedOff * 2.9));
          // Varied rectangular medieval paving slab lengths (ashlar flagstones, NOT uniform square tiles!)
          float widthScale = mix(0.46, 0.86, fract(rowHash * 4.71));
          float stagger = mod(row, 2.0) * 0.5 + (rowHash - 0.5) * 0.42;
          float colCoord = pw.x * widthScale + stagger;
          float col = floor(colCoord);
          float cu = fract(colCoord);
          float jL = (triHash(vec2(col, row + seedOff)) - 0.5) * 0.18;
          float jR = (triHash(vec2(col + 1.0, row + seedOff)) - 0.5) * 0.18;
          float localU = (cu - jL) / max(0.32, 1.0 + jR - jL);
          if (localU < 0.0) { col -= 1.0; localU = 1.0 + localU; }
          else if (localU > 1.0) { col += 1.0; localU = localU - 1.0; }

          float h1 = triHash(vec2(col + seedOff * 2.1, row * 3.1 + 1.9));
          float h2 = triHash(vec2(col * 2.7 + 5.3, row + seedOff * 4.3));
          float h3 = triHash(vec2(col * 4.9 + 1.3, row * 2.7 + seedOff * 6.1));

          float chipFade = 1.0 - smoothstep(0.07, 0.22, fw * 8.0);
          float edgeChip = (triNoise(p * 7.5 + vec2(h1 * 8.0, h2 * 6.0)) - 0.5) * (0.032 * chipFade);
          vec2 centered = vec2(localU - 0.5, rv - 0.5);
          vec2 scaledC = centered * vec2(1.0 / widthScale, 1.0);
          vec2 q = abs(scaledC);
          vec2 halfBox = vec2(0.5 / widthScale - 0.042, 0.458);
          vec2 dVec = max(q - halfBox, 0.0);
          float dist = length(dVec) + min(max(q.x - halfBox.x, q.y - halfBox.y), 0.0) + edgeChip;

          // ~24% of old flagstones carry a weathered corner chip or diagonal stress crack!
          if (h3 > 0.76) {
            vec2 cSign = vec2(h1 > 0.5 ? 1.0 : -1.0, h2 > 0.5 ? 1.0 : -1.0);
            vec2 cPos = centered * cSign;
            dist += smoothstep(0.28, 0.48, cPos.x + cPos.y * 0.85) * 0.09 * cellAA;
          }
          float crackN = abs(triNoise(p * 2.4 + vec2(h1 * 13.0, h2 * 9.0)) - 0.5);
          float crack = (1.0 - smoothstep(0.0, max(0.018, fw * 0.85), crackN)) * step(0.68, h3) * 0.48 * cellAA;

          float rawMask = (1.0 - smoothstep(-aa, aa * 1.15, dist)) * (1.0 - crack);
          float mask = mix(0.86, rawMask, cellAA);
          // Subtle foot-worn dishing & per-slab elevation
          float wearDish = 1.0 - smoothstep(0.0, 0.45, length(centered)) * 0.08;
          float height = mask * mix(0.62, (0.44 + 0.38 * h1) * wearDish, cellAA);
          float bevelZone = smoothstep(-0.10 - aa, -0.01, dist) * (1.0 - smoothstep(0.01, 0.04 + aa, dist));
          vec2 outDir = (q.x - halfBox.x > q.y - halfBox.y)
            ? vec2(sign(scaledC.x), 0.0)
            : vec2(0.0, sign(scaledC.y));
          bevelGrad = (-outDir * (bevelZone * 0.65) + vec2(h2 - 0.5, h1 - 0.5) * (0.12 * mask)) * cellAA;
          return vec4(mask, h1, h2, height);
        }
        vec3 triWeights(vec3 wn) {
          vec3 w = pow(abs(wn), vec3(6.0));
          return w / max(0.0001, w.x + w.y + w.z);
        }
        vec4 sampleTriColor(sampler2D tex, vec3 wp, vec3 w, float s) {
          float jitter = (triFbm(wp.xz * 0.55 + wp.y * 0.35) - 0.5) * 0.08;
          vec4 cx = texture2D(tex, wp.zy * s + vec2(jitter, 0.0));
          vec4 cy = texture2D(tex, wp.xz * s + vec2(0.0, jitter));
          vec4 cz = texture2D(tex, wp.xy * s + vec2(-jitter, 0.0));
          vec4 col = cx * w.x + cy * w.y + cz * w.z;
          float macroVar = 0.86 + 0.28 * triFbm(wp.xz * 0.85 + vec2(wp.y * 0.65, -wp.y * 0.45));
          col.rgb *= macroVar;
          return col;
        }
        float sampleTriGray(sampler2D tex, vec3 wp, vec3 w, float s) {
          float gx = texture2D(tex, wp.zy * s).r;
          float gy = texture2D(tex, wp.xz * s).r;
          float gz = texture2D(tex, wp.xy * s).r;
          return gx * w.x + gy * w.y + gz * w.z;
        }
        float detailFadeAt(float pixSize, float freq) {
          return 1.0 - smoothstep(0.07, 0.22, pixSize * freq);
        }`
      )
      .replace(
        '#include <map_fragment>',
        `vec3 wp = vTriWorldPos;
        vec3 triN = normalize(vTriWorldNormal);
        vec3 triW = triWeights(triN);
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
        '#include <bumpmap_pars_fragment>',
        `#ifdef USE_BUMPMAP
          uniform sampler2D bumpMap;
          uniform float bumpScale;
        #endif`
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

  // All numeric options are uniforms -> share ONE compiled GPU program per (procMode, pbr flags)!
  mat.customProgramCacheKey = () => `triplanar_v6_${procMode}_${hasPbr ? 1 : 0}_${hasTopPbr ? 1 : 0}_${hasWander ? 1 : 0}`;
  mat.needsUpdate = true;
  return mat;
}
