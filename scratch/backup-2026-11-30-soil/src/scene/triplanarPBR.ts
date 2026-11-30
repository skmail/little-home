import * as THREE from 'three';
import { fbm2D, mulberry32, ridged2D } from './noise';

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
 * - Welds vertices BEFORE normal computation -> silky smooth organic surfaces with crisp cleavage ridges (ZERO flat polygon facets!)
 * - Carves 14 random planar cleavage cuts (half-space rock faces with weathered beveled shoulders)
 * - Adds stratified sedimentary ledges + high-frequency ridged micro-chipping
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

  // 18 sharp planar cleavage half-spaces carving genuine angular granite rock faces & crisp cliff ridges!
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

    // Crisp planar granite cleavage cuts (sharp geological ridges between flat fractured faces — never rounded mud!)
    for (const [nx, ny, nz, d, strength] of planes) {
      const proj = x * nx + y * ny + z * nz;
      if (proj > d) {
        const push = (proj - d) * strength;
        x -= nx * push;
        y -= ny * push;
        z -= nz * push;
      }
    }

    // Sharp stepped sedimentary strata + angular ridged cliff chipping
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
  /** World-space feature scale (higher = finer stone courses / grain). */
  scale: number;
  /** Screen-space analytic micro-normal strength (uses 1-pixel dFdx/dFdy!). */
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
  /**
   * True infinite-resolution GPU procedural mode:
   * - 'rock'    : pure GPU 3D stratified granite/limestone, organic fracture crevices & quartz/mica grain
   * - 'masonry' : pure GPU irregular hand-laid coursed fieldstone, chiseled bevels, gritty lime mortar & pores
   * - 'roof'    : pure GPU overlapping weathered shingles + fibrous micro-moss tufts
   * - 'wood'    : pure GPU vertical weathered oak plank siding + fine wood fibers & drying splits
   * - 'default' : bitmap triplanar enhanced with infinite-zoom procedural micro-grain & dFdx/dFdy bump
   */
  procMode?: ProceduralSurfaceMode;
  /** For 'masonry': approximate stone courses per world unit (default 12). */
  stoneRows?: number;
  /** For 'masonry': 0 = warm cottage limestone, 1 = weathered medieval castle stone. */
  masonryMood?: number;
}

/**
 * Upgrades any MeshStandardMaterial with true Infinite-Resolution World-Space Triplanar Procedural PBR:
 * - Evaluates geological rock, coursed fieldstone masonry, shingled roofs, and weathered timber
 *   MATHEMATICALLY PER-PIXEL in GLSL (ZERO 512px bitmap blur/pixelation at ANY zoom distance!)
 * - Uses automatic fwidth() bandwidth limiting so ultra-fine pores, quartz crystals, sand grains,
 *   and hairline cracks resolve sharper the closer you zoom in with zero far-field shimmer!
 * - Uses fast Mikkelsen dFdx/dFdy screen-space micro-normals (1 height eval/pixel -> fast & 1px sharp!)
 */
export function applyTriplanarPBR(
  mat: THREE.MeshStandardMaterial,
  opts: TriplanarOptions
): THREE.MeshStandardMaterial {
  const scale = opts.scale;
  const bumpStrength = opts.bumpStrength ?? 0.65;
  const topMoss = opts.topMoss ?? 0.35;
  const mossSlope = opts.mossSlope ?? 0.56;
  const wetY = opts.wetY ?? -99.0;
  const microGrain = opts.microGrain ?? 0.30;
  const mossColor = opts.mossColor ?? [0.16, 0.24, 0.05];
  const procMode: ProceduralSurfaceMode = opts.procMode ?? 'default';
  const stoneRows = opts.stoneRows ?? 12.0;
  const masonryMood = opts.masonryMood ?? 0.0;

  if (procMode === 'rock' || procMode === 'masonry' || procMode === 'wood') {
    mat.map = null;
    mat.bumpMap = null;
  }

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTriScale = { value: scale };
    shader.uniforms.uTriBump = { value: bumpStrength };
    shader.uniforms.uTopMoss = { value: topMoss };
    shader.uniforms.uMossSlope = { value: mossSlope };
    shader.uniforms.uWetY = { value: wetY };
    shader.uniforms.uMicroGrain = { value: microGrain };
    shader.uniforms.uMossCol = { value: new THREE.Vector3(...mossColor) };
    shader.uniforms.uStoneRows = { value: stoneRows };
    shader.uniforms.uMasonryMood = { value: masonryMood };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vTriWorldPos;
        varying vec3 vTriWorldNormal;
        varying vec3 vTriLocalPos;
        varying vec3 vTriLocalNormal;`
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
    if (procMode === 'rock') {
      procSurfaceChunk = /* glsl */ `
        // === INFINITE-RESOLUTION 3D PROCEDURAL COOL SILVER-SLATE GRANITE GEOLOGY (HARD CHISELED ROCK — ZERO MUD!) ===
        vec3 rw = wp * (uTriScale * 2.15);
        float wMacro = triFbm3(rw * 0.90);
        float wMed   = triFbm3(rw * 2.65 + vec3(3.7, -1.9, 5.1));
        vec3 warpOff = vec3(wMacro - 0.5, (wMed - 0.5) * 0.85, (wMacro + wMed - 1.0) * 0.5);

        // 1. Sharp tilted metamorphic/granite cleavage strata & stepped cliff ledges
        float strataP = (wp.y * 12.5 + wp.x * 2.4) * uTriScale + wMacro * 4.0 + wMed * 2.1;
        float strataStep = 0.5 + 0.34 * sin(strataP) + 0.16 * sin(strataP * 2.4 + wMed * 3.0);

        // 2. Crisp dark geological fracture cracks & sharp angular ridges (high-contrast granite clefts!)
        float ridgeBroad = triRidged3(rw * 2.05 + warpOff * 1.55);
        float ridgeSharp = triRidged3(rw * 4.4 - warpOff * 1.35);
        float fissure = smoothstep(0.66, 0.92, triRidged3(rw * vec3(3.2, 5.4, 3.2) + warpOff * 1.95));
        float fineFissure = smoothstep(0.72, 0.95, triRidged3(wp * 18.0 + warpOff * 2.6)) * detailFade(22.0);

        // 3. Distance-adaptive infinite-zoom crystalline granite grain, sharp chipped facets & quartz/mica sparkle!
        float w1 = detailFade(26.0);
        float w2 = detailFade(84.0);
        float w3 = detailFade(220.0);
        float granMed   = triFbm3(wp * 24.0 + vec3(2.1, 4.3, -1.7));
        float granChip  = triRidged3(wp * 54.0 + vec3(6.2, 1.4, 8.1));
        float granFine  = triNoise3(wp * 125.0 + vec3(3.4, 7.1, 2.8));
        float granUltra = triNoise3(wp * 260.0 + vec3(1.9, 9.7, 3.3));
        float quartz    = smoothstep(0.74, 0.90, granFine) * w2 * 0.30 + smoothstep(0.76, 0.92, granUltra) * w3 * 0.22;
        float mica      = smoothstep(0.76, 0.91, 1.0 - granFine) * w2 * 0.28 + smoothstep(0.78, 0.92, granUltra) * w3 * 0.20;

        // Authentic cool silver-slate & charcoal mountain granite palette (matching castle crag reference — ZERO muddy brown!)
        vec3 deepCharcoal  = vec3(0.075, 0.082, 0.094);
        vec3 midSlate      = vec3(0.24, 0.255, 0.270);
        vec3 sunlitSilver  = vec3(0.45, 0.455, 0.450);
        vec3 subtleLichen  = vec3(0.28, 0.28, 0.24);
        float facetLit = smoothstep(0.16, 0.84, ridgeBroad * 0.48 + ridgeSharp * 0.32 + strataStep * 0.20);
        vec3 rockCol = mix(deepCharcoal, midSlate, smoothstep(0.08, 0.55, facetLit));
        rockCol = mix(rockCol, sunlitSilver, smoothstep(0.48, 0.92, facetLit));
        rockCol = mix(rockCol, subtleLichen, smoothstep(0.55, 0.88, wMacro) * 0.22);

        // Deep shadowed rock fissures + crisp sparkling crystalline granite grain
        rockCol *= (1.0 - fissure * 0.64) * (1.0 - fineFissure * 0.42);
        rockCol *= (1.0 + (granMed - 0.5) * 0.40 * w1 + (granChip - 0.5) * 0.42 * w2
                     + (granFine - 0.5) * 0.30 * w2 + (granUltra - 0.5) * 0.22 * w3);
        rockCol *= (1.0 - mica);
        rockCol += vec3(0.34, 0.35, 0.36) * quartz;

        diffuseColor.rgb *= rockCol * 1.48;
        procHeight = strataStep * 0.26 + ridgeBroad * 0.36 + ridgeSharp * 0.24 - fissure * 0.46 - fineFissure * 0.24
                   + granMed * 0.22 * w1 + granChip * 0.18 * w2 + granFine * 0.10 * w2 + granUltra * 0.065 * w3;
        triBumpVal = clamp((1.0 - fissure * 0.82) * (0.40 + 0.60 * ridgeBroad), 0.0, 1.0);
        procRoughDelta = 0.04 + fissure * 0.16 - quartz * 0.38 - ridgeSharp * 0.08;
      `;
    } else if (procMode === 'masonry') {
      procSurfaceChunk = /* glsl */ `
        // === INFINITE-RESOLUTION OBJECT-LOCAL ALIGNED FIELDSTONE & PAVED COPING MASONRY ===
        // Uses object-local scaled coords (lp, locN) so EVERY wall course, parapet coping, merlon cap,
        // and paved stone walkway aligns 100% squarely with its building/wall — ZERO diagonal rotated bricks!
        vec3 lp = vTriLocalPos;
        vec3 locN = normalize(vTriLocalNormal);
        // Subtle deterministic seed offset per wall piece from world position so identical boxes never repeat identically
        vec4 msX = evalProcMasonry(lp.zy + vec2(0.13, 0.0), uStoneRows, 1.37);
        vec4 msZ = evalProcMasonry(lp.xy + vec2(0.29, 0.0), uStoneRows, 7.13);
        // Horizontal tops (parapet walks, keep roof, merlon caps): neatly aligned square/rectangular stone paving slabs!
        vec4 msY = evalProcFlagstone(lp.xz, uStoneRows * 0.62, 3.91);

        vec3 sharpW = pow(abs(locN), vec3(14.0));
        sharpW /= max(0.0001, sharpW.x + sharpW.y + sharpW.z);
        vec4 ms = msX * sharpW.x + msY * sharpW.y + msZ * sharpW.z;

        float w1 = detailFade(34.0);
        float w2 = detailFade(110.0);
        float w3 = detailFade(260.0);
        float chiselFbm  = triFbm3(wp * 24.0 + vec3(ms.y * 13.0));
        float roughChip  = triRidged3(wp * 42.0 + vec3(ms.z * 17.0));
        float poreNoise  = triNoise3(wp * 105.0 + vec3(ms.z * 19.0));
        float sandGrit   = triNoise3(wp * 240.0 + vec3(4.1, 7.3, 2.9));
        float macroWeath = triFbm3(wp * 0.95 + vec3(1.4, -2.3, 3.1));

        float crackN = triRidged3(wp * 19.0 + vec3(ms.y * 23.0, ms.z * 11.0, 0.0));
        float microCrack = smoothstep(0.84, 0.96, crackN) * w1 * ms.x;

        // Grounded authentic weathered medieval limestone/ash-grey palette (NEVER chalky white-on-black!)
        float isDarkAccent = step(0.85, ms.y);
        float stoneLuma = mix(0.27 + ms.y * 0.23, 0.12 + ms.z * 0.08, isDarkAccent);
        stoneLuma *= mix(1.0, 0.80, uMasonryMood);
        // Warm aged limestone/taupe stone variation
        vec3 warmTint = mix(vec3(0.92, 0.93, 0.94), vec3(1.05, 0.98, 0.86), ms.z);
        vec3 stoneCol = vec3(stoneLuma) * warmTint;

        stoneCol *= (0.80 + 0.36 * macroWeath);
        stoneCol *= (1.0 + (chiselFbm - 0.5) * 0.34 * w1 + (roughChip - 0.5) * 0.26 * w1
                     + (poreNoise - 0.5) * 0.24 * w2 + (sandGrit - 0.5) * 0.14 * w3);
        stoneCol *= (1.0 - microCrack * 0.32);

        // Soft recessed warm-ash sandy lime mortar (natural hairline contrast — ZERO thick black cartoon bars!)
        vec3 mortarBase = mix(vec3(0.11, 0.105, 0.095), vec3(0.085, 0.085, 0.078), uMasonryMood);
        mortarBase *= (0.82 + 0.38 * sandGrit * w3 + 0.25 * poreNoise * w2);

        float stoneMask = ms.x;
        float edgeAO = mix(0.76, 1.03, smoothstep(0.05, 0.72, stoneMask));
        vec3 masonryCol = mix(mortarBase, stoneCol, stoneMask) * edgeAO;

        diffuseColor.rgb *= masonryCol * 0.98;
        procHeight = ms.w * 0.30 + chiselFbm * 0.18 * w1 * stoneMask + roughChip * 0.13 * w1 * stoneMask
                   - microCrack * 0.08 + poreNoise * 0.085 * w2 * stoneMask + sandGrit * 0.07 * w3 * (1.0 - stoneMask * 0.50);
        triBumpVal = stoneMask;
        procRoughDelta = (1.0 - stoneMask) * 0.14 + (0.5 - poreNoise) * 0.10 * w2;
      `;
    } else if (procMode === 'wood') {
      procSurfaceChunk = /* glsl */ `
        // === INFINITE-RESOLUTION OBJECT-LOCAL ALIGNED WEATHERED VERTICAL OAK PLANKS ===
        vec3 lp = vTriLocalPos;
        vec3 locW = triWeights(normalize(vTriLocalNormal));
        vec2 wuv = lp.zy * locW.x + lp.xy * locW.z + lp.xz * locW.y;
        float plankScale = uTriScale * 7.8;
        float pCoord = wuv.x * plankScale;
        float pIdx = floor(pCoord);
        float pLocal = fract(pCoord);
        float pHash1 = triHash(vec2(pIdx, 13.7));
        float pHash2 = triHash(vec2(pIdx * 1.7, 31.3));

        float seamDist = min(pLocal, 1.0 - pLocal);
        float seamMask = smoothstep(0.012, 0.072, seamDist);

        float w1 = detailFade(30.0);
        float w2 = detailFade(105.0);
        float w3 = detailFade(260.0);
        float grainWarp = triFbm(vec2(pLocal * 4.5 + pHash1 * 17.0, wuv.y * 1.8 + pHash2 * 9.0));
        float rings = sin((pLocal * 11.0 + grainWarp * 4.8) * 3.14159) * 0.5 + 0.5;
        float fiberMed = triNoise(vec2(pCoord * 9.0 + pHash1 * 7.0, wuv.y * 7.5));
        float fiberFine = triNoise(vec2(pCoord * 32.0 + pHash2 * 11.0, wuv.y * 18.0));
        float fiberMicro = triNoise(vec2(pCoord * 88.0, wuv.y * 42.0));
        float splitLine = smoothstep(0.86, 0.97, triRidged(vec2(pCoord * 5.2 + pHash2 * 13.0, wuv.y * 1.6))) * w1;

        // Warm weathered honey-driftwood oak harmonized cleanly with the bargeboard & tie-beam!
        float plankTone = 0.72 + 0.36 * pHash1;
        float silvering = triFbm(vec2(wuv.x * 2.2 + 3.1, wuv.y * 1.8 - 1.7)) * 0.24;
        float baseL = (0.28 + 0.12 * grainWarp + 0.06 * rings + (fiberMed - 0.5) * 0.08 * w1
                     + (fiberFine - 0.5) * 0.07 * w2 + (fiberMicro - 0.5) * 0.05 * w3) * plankTone;
        vec3 woodCol = vec3(
          baseL * (1.14 - silvering * 0.10),
          baseL * (0.85 - silvering * 0.02),
          baseL * (0.54 + silvering * 0.12)
        );
        woodCol *= mix(0.18, 1.0, seamMask) * (1.0 - splitLine * 0.42);

        diffuseColor.rgb *= woodCol * 1.28;
        procHeight = seamMask * 0.32 + rings * 0.08 * w1 + fiberMed * 0.10 * w1
                   + fiberFine * 0.07 * w2 + fiberMicro * 0.04 * w3 - splitLine * 0.18;
        triBumpVal = seamMask;
        procRoughDelta = (1.0 - seamMask) * 0.15 + splitLine * 0.12;
      `;
    } else if (procMode === 'roof') {
      procSurfaceChunk = /* glsl */ `
        // === INFINITE-RESOLUTION SHINGLED ROOF + CRISP VELVETY MOSS FIBERS ===
        #ifdef USE_MAP
          vec4 sampledDiffuseColor = sampleTriColor(map, wp, triW, uTriScale);
          diffuseColor *= sampledDiffuseColor;
        #endif
        #ifdef USE_BUMPMAP
          triBumpVal = sampleTriGray(bumpMap, wp, triW, uTriScale);
        #endif
        float w1 = detailFade(34.0);
        float w2 = detailFade(110.0);
        float w3 = detailFade(260.0);
        float roofTuft = triRidged3(wp * 26.0 + vec3(1.9)) * w1;
        float fineFiber = triNoise3(wp * 86.0) * w2;
        float ultraGrain = triNoise3(wp * 210.0) * w3;

        float cavityAO = mix(0.76, 1.08, smoothstep(0.08, 0.76, triBumpVal));
        diffuseColor.rgb *= cavityAO * (0.90 + 0.24 * roofTuft + (fineFiber - 0.5) * 0.22 + (ultraGrain - 0.5) * 0.14);
        procHeight = triBumpVal * 0.45 + roofTuft * 0.16 + fineFiber * 0.09 + ultraGrain * 0.05;
        procRoughDelta = roofTuft * 0.12;
      `;
    } else {
      procSurfaceChunk = /* glsl */ `
        // === DEFAULT TRIPLANAR + INFINITE-ZOOM MICRO-GRAIN ===
        #ifdef USE_MAP
          vec4 sampledDiffuseColor = sampleTriColor(map, wp, triW, uTriScale);
          diffuseColor *= sampledDiffuseColor;
        #endif
        #ifdef USE_BUMPMAP
          triBumpVal = sampleTriGray(bumpMap, wp, triW, uTriScale);
          float cavityAO = mix(0.78, 1.06, smoothstep(0.08, 0.76, triBumpVal));
          diffuseColor.rgb *= cavityAO;
        #endif
        float w1 = detailFade(34.0);
        float w2 = detailFade(110.0);
        float w3 = detailFade(260.0);
        float gMed = triFbm3(wp * 14.0);
        float gFine = triNoise3(wp * 84.0);
        float gUltra = triNoise3(wp * 220.0);
        float grainMod = 1.0 + (gMed - 0.5) * uMicroGrain + (gFine - 0.5) * (uMicroGrain * 0.75) * w2 + (gUltra - 0.5) * (uMicroGrain * 0.45) * w3;
        diffuseColor.rgb *= grainMod;
        procHeight = triBumpVal * 0.48 + gMed * 0.16 * w1 + gFine * 0.09 * w2 + gUltra * 0.05 * w3;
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
        uniform float uWetY;
        uniform float uMicroGrain;
        uniform vec3 uMossCol;
        uniform float uStoneRows;
        uniform float uMasonryMood;
        varying vec3 vTriWorldPos;
        varying vec3 vTriWorldNormal;
        varying vec3 vTriLocalPos;
        varying vec3 vTriLocalNormal;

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
        float triNoise3(vec3 p) {
          vec3 i = floor(p);
          vec3 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float n000 = triHash3(i);
          float n100 = triHash3(i + vec3(1.0, 0.0, 0.0));
          float n010 = triHash3(i + vec3(0.0, 1.0, 0.0));
          float n110 = triHash3(i + vec3(1.0, 1.0, 0.0));
          float n001 = triHash3(i + vec3(0.0, 0.0, 1.0));
          float n101 = triHash3(i + vec3(1.0, 0.0, 1.0));
          float n011 = triHash3(i + vec3(0.0, 1.0, 1.0));
          float n111 = triHash3(i + vec3(1.0, 1.0, 1.0));
          return mix(
            mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
            mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
            f.z
          );
        }
        float triFbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          for (int i = 0; i < 3; i++) {
            v += a * triNoise(p);
            p = mat2(0.8, -0.6, 0.6, 0.8) * p * 2.04 + vec2(1.7, 3.1);
            a *= 0.5;
          }
          return v;
        }
        float triRidged(vec2 p) {
          float v = 0.0;
          float a = 0.55;
          for (int i = 0; i < 2; i++) {
            float n = 1.0 - abs(triNoise(p) * 2.0 - 1.0);
            v += a * n * n;
            p *= 2.13;
            a *= 0.45;
          }
          return v;
        }
        float triFbm3(vec3 p) {
          float v = 0.0;
          float a = 0.52;
          for (int i = 0; i < 3; i++) {
            v += a * triNoise3(p);
            p = p * 2.05 + vec3(3.1, 1.7, 2.3);
            a *= 0.5;
          }
          return v;
        }
        float triRidged3(vec3 p) {
          float v = 0.0;
          float a = 0.55;
          for (int i = 0; i < 2; i++) {
            float n = 1.0 - abs(triNoise3(p) * 2.0 - 1.0);
            v += a * n * n;
            p = p * 2.12 + vec3(2.3, 4.1, 1.3);
            a *= 0.45;
          }
          return v;
        }
        // Infinite-resolution irregular hand-laid coursed limestone masonry evaluator!
        vec4 evalProcMasonry(vec2 uv, float rows, float seedOff) {
          vec2 p = uv * vec2(rows, rows);
          float wX = (triNoise(p * 1.45 + vec2(seedOff, 2.3)) - 0.5) * 0.16;
          float wY = (triNoise(p * 1.35 + vec2(5.1, seedOff)) - 0.5) * 0.14;
          vec2 pw = p + vec2(wX, wY);

          float row = floor(pw.y);
          float rv = fract(pw.y);

          float rowHash = triHash(vec2(row, seedOff * 3.7));
          float widthScale = mix(0.56, 0.78, fract(rowHash * 5.13));
          float stagger = mod(row, 2.0) * 0.5 + (rowHash - 0.5) * 0.42;
          float colCoord = pw.x * widthScale + stagger;
          float col = floor(colCoord);
          float cu = fract(colCoord);

          float jL = (triHash(vec2(col, row + seedOff)) - 0.5) * 0.14;
          float jR = (triHash(vec2(col + 1.0, row + seedOff)) - 0.5) * 0.14;
          float localU = (cu - jL) / max(0.25, 1.0 + jR - jL);
          if (localU < 0.0) { col -= 1.0; localU = 1.0 + localU; }
          else if (localU > 1.0) { col += 1.0; localU = localU - 1.0; }

          float h1 = triHash(vec2(col + seedOff * 1.9, row * 2.3 + 4.1));
          float h2 = triHash(vec2(col * 3.1 + 7.7, row + seedOff * 5.3));

          vec2 q = abs(vec2(localU - 0.5, rv - 0.5)) * vec2(1.0 / widthScale, 1.0);
          vec2 halfBox = vec2(0.5 / widthScale - 0.068, 0.432);
          vec2 dVec = max(q - halfBox, 0.0);
          float cornerDist = length(dVec) + min(max(q.x - halfBox.x, q.y - halfBox.y), 0.0);
          float stoneMask = 1.0 - smoothstep(-0.032, 0.044, cornerDist);

          float pillow = clamp(1.0 - smoothstep(-0.22, 0.03, cornerDist), 0.0, 1.0);
          float height = stoneMask * (0.54 + 0.22 * h1 + 0.24 * pillow);
          return vec4(stoneMask, h1, h2, height);
        }
        // Aligned rectangular flagstone paving evaluator for horizontal parapet walks, keep roofs & merlon caps!
        vec4 evalProcFlagstone(vec2 uv, float scaleF, float seedOff) {
          vec2 p = uv * scaleF;
          float wX = (triNoise(p * 1.4 + vec2(seedOff, 1.7)) - 0.5) * 0.12;
          float wY = (triNoise(p * 1.4 + vec2(4.9, seedOff)) - 0.5) * 0.12;
          vec2 pw = p + vec2(wX, wY);
          float row = floor(pw.y);
          float rv = fract(pw.y);
          float stagger = mod(row, 2.0) * 0.5;
          float col = floor(pw.x + stagger);
          float cu = fract(pw.x + stagger);
          float h1 = triHash(vec2(col + seedOff * 2.1, row * 3.1 + 1.9));
          float h2 = triHash(vec2(col * 2.7 + 5.3, row + seedOff * 4.3));
          vec2 q = abs(vec2(cu - 0.5, rv - 0.5));
          vec2 halfBox = vec2(0.435, 0.435);
          vec2 dVec = max(q - halfBox, 0.0);
          float dist = length(dVec) + min(max(q.x - halfBox.x, q.y - halfBox.y), 0.0);
          float mask = 1.0 - smoothstep(-0.030, 0.042, dist);
          float height = mask * (0.58 + 0.24 * h1 + 0.18 * clamp(1.0 - smoothstep(-0.22, 0.03, dist), 0.0, 1.0));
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
        vec3 triPerturbNormal(vec3 surfPos, vec3 surfNorm, float height, float scale) {
          vec3 vSigmaX = dFdx(surfPos);
          vec3 vSigmaY = dFdy(surfPos);
          vec3 R1 = cross(vSigmaY, surfNorm);
          vec3 R2 = cross(surfNorm, vSigmaX);
          float fDet = dot(vSigmaX, R1);
          vec2 dHdxy = vec2(dFdx(height), dFdy(height)) * scale;
          vec3 vGrad = sign(fDet) * (dHdxy.x * R1 + dHdxy.y * R2);
          return normalize(abs(fDet) * surfNorm - vGrad);
        }
        float detailFadeAt(float pixSize, float freq) {
          return 1.0 - smoothstep(0.16, 0.52, pixSize * freq);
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
        float procHeight = 0.5;
        float procRoughDelta = 0.0;

        ${procSurfaceChunk}

        // Crisp organic tufted velvety moss on upward ledges & crevices (domain-warped FBM fibers — ZERO polka dots!)
        float mossPatch = triFbm(wp.xz * 2.4 + vec2(3.7, -2.1));
        float mossMicro = triFbm3(wp * 9.5 + vec3(1.2, 3.4, -2.1));
        float mossTuft  = triRidged3(wp * 28.0 + vec3(mossMicro * 2.4)) * detailFade(34.0);
        float mossFine  = triNoise3(wp * 95.0) * detailFade(105.0);
        float mossTex   = mossPatch * 0.52 + mossMicro * 0.30 + mossTuft * 0.18;

        float slopeFactor = smoothstep(uMossSlope - 0.12, uMossSlope + 0.16, triN.y + (mossTex - 0.5) * 0.38);
        float creviceMoss = (1.0 - smoothstep(0.08, 0.44, triBumpVal)) * smoothstep(0.46, 0.76, mossTex) * 0.55;
        float mossMask = clamp((slopeFactor + creviceMoss * 0.5) * uTopMoss * (0.50 + 0.85 * mossTex), 0.0, 0.94);
        // Break moss edge organically into fine fibrous clumps when zoomed in!
        mossMask = smoothstep(0.10, 0.84, mossMask + (mossTuft - 0.48) * 0.24 * step(0.04, mossMask));

        vec3 mossColVaried = uMossCol * (0.58 + 0.55 * mossMicro + 0.45 * mossTuft + 0.24 * mossFine);
        diffuseColor.rgb = mix(diffuseColor.rgb, mossColVaried, mossMask);
        procHeight = mix(procHeight, procHeight * 0.35 + 0.25 + mossTuft * 0.24 + mossFine * 0.09, mossMask);

        // Damp glossy wet-stone darkening near waterline
        float wetMask = 1.0 - smoothstep(uWetY - 0.05, uWetY + 0.22, wp.y + (mossMicro - 0.5) * 0.08);
        diffuseColor.rgb *= mix(1.0, 0.50, wetMask);
        #undef detailFade`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = clamp(roughnessFactor + mossMask * 0.14 + procRoughDelta, 0.18, 0.98);
        roughnessFactor = mix(roughnessFactor, 0.20, wetMask);`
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
          float nScale = uTriBump * (1.0 - mossMask * 0.25) * ${procMode === 'rock' ? '0.036' : '0.017'};
          normal = triPerturbNormal(-vViewPosition, normal, procHeight, nScale);
        }`
      );
  };

  mat.customProgramCacheKey = () =>
    `triplanar_v3_${procMode}_${scale.toFixed(2)}_${bumpStrength.toFixed(2)}_${topMoss.toFixed(2)}_${wetY.toFixed(1)}_${stoneRows.toFixed(1)}_${masonryMood.toFixed(1)}`;
  mat.needsUpdate = true;
  return mat;
}
