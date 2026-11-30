import * as THREE from 'three';
import { clamp, distanceToPolyline, fbm2D, lerp, ridged2D, smoothstep } from './noise';
import { SCENE_PARAMS } from './params';
import type { ProceduralTextureSet } from './textures';
import { LAYOUT, TAILRACE, TAILRACE_HALF_WIDTH } from './layout';

// S-curve river centerline aligned from iter15 silhouette_iou (lower reach +0.28 right to fix lower_river dxPx=-13.7!)
export const RIVER_CENTERLINE: ReadonlyArray<[number, number]> = [
  [4.18, -8.5],
  [3.62, -6.5],
  [2.98, -4.6],
  [2.62, -2.4],
  [2.25, -0.2],
  [1.85, 1.45],
  [1.3, 3.05],
  [0.42, 4.75],
  [-0.50, 6.55],
  [-1.02, 8.7],
];

// Winding dirt footpaths: village courtyard -> bridge -> castle steps -> front-right rim
export const PATH_LEFT: ReadonlyArray<[number, number]> = [
  [-3.3, 3.0],
  [-2.7, 2.3],
  [-2.2, 1.2],
  [-1.5, 0.8],
  [-0.6, 1.25],
  [0.2, 1.9],
];

export const PATH_RIGHT: ReadonlyArray<[number, number]> = [
  [3.35, 2.7],
  [4.1, 3.05],
  [4.8, 3.6],
  [5.45, 4.45],
  [6.0, 5.3],
  [6.35, 5.75],
];

export const PATH_CASTLE_BRANCH: ReadonlyArray<[number, number]> = [
  [4.15, 3.05],
  [4.75, 2.10],
  [5.28, 1.22],
  [5.68, 0.42],
  [5.88, -0.10],
];

// The two falls: the window in river t over which the bed ramps down, and the total drop.
// The water surface (river.ts) drops inside the same window, but over a much shorter run.
export const RIVER_FALLS = [
  { t0: 0.19, t1: 0.245, drop: 0.34 },
  { t0: 0.725, t1: 0.775, drop: 0.42 },
] as const;

export interface RiverSample {
  dist: number;
  t: number; // 0 (back) .. 1 (front)
  halfWidth: number;
  waterY: number;
  slope: number; // >0 at waterfalls/cascades
  inEddy: number; // 0..1 for front-left side rock pool
}

export function getRiverSample(x: number, z: number): RiverSample {
  const { dist, t } = distanceToPolyline(x, z, RIVER_CENTERLINE);

  // Upper river wider & prominent (fixes R1C2 blue deficit!), tighter under bridge, widening at front outlet
  let halfWidth = 0.72;
  halfWidth += 0.3 * (1 - smoothstep(0.0, 0.42, t));             // wide sparkling upper rapids basin!
  halfWidth -= 0.14 * Math.exp(-Math.pow((t - 0.54) / 0.12, 2));  // narrows gracefully under bridge
  halfWidth += 0.62 * smoothstep(0.72, 0.98, t);                  // fans out at front pool

  // Sharper 3D stepped waterfall elevation profile (true vertical cascade ledges!) + smooth taper to plate well
  const drop1 = smoothstep(RIVER_FALLS[0].t0, RIVER_FALLS[0].t1, t);
  const drop2 = smoothstep(RIVER_FALLS[1].t0, RIVER_FALLS[1].t1, t);
  const gentleSlope = t * 0.06;
  const outletDrop = smoothstep(0.86, 0.99, t) * 0.20;
  const waterY = 1.16 - drop1 * RIVER_FALLS[0].drop - drop2 * RIVER_FALLS[1].drop - gentleSlope - outletDrop;

  // Crisp cascade peaks at upper waterfall (t=0.22) and lower waterfall (t=0.70)
  const c1 = Math.exp(-Math.pow((t - 0.22) / 0.036, 2));
  const c2 = Math.exp(-Math.pow((t - 0.75) / 0.032, 2));
  const slope = clamp(c1 * 0.95 + c2 * 1.0, 0, 1);

  // Open rock-rimmed front-left eddy pool around (-1.92, 4.45)
  const ed = Math.hypot((x - LAYOUT.eddy.x) * 0.95, (z - LAYOUT.eddy.z) * 1.12);
  const inEddy = 1 - smoothstep(0.62, 1.02, ed);

  return { dist, t, halfWidth, waterY, slope, inEddy };
}

export function getPathMask(x: number, z: number): number {
  const d1 = distanceToPolyline(x, z, PATH_LEFT).dist;
  const d2 = distanceToPolyline(x, z, PATH_RIGHT).dist;
  const d3 = distanceToPolyline(x, z, PATH_CASTLE_BRANCH).dist;
  // Tighter winding village lane so lush mossy gardens hug right up to cottage & mill walls!
  const dCourt = Math.hypot((x - LAYOUT.yard.x) * 0.85, (z - LAYOUT.yard.z) * 1.3);
  const m1 = 1 - smoothstep(0.24, 0.54, d1);
  const m2 = 1 - smoothstep(0.28, 0.62, d2);
  const m3 = 1 - smoothstep(0.26, 0.56, d3);
  const mC = 1 - smoothstep(0.45, 0.98, dCourt);
  return Math.max(m1, m2, m3, mC * 0.78);
}

export function getIslandRadiusAtAngle(angle: number): number {
  const base = SCENE_PARAMS.island.radius;
  const wobble =
    Math.sin(angle * 5 + 0.6) * 0.08 +
    Math.cos(angle * 11 - 0.3) * 0.05 +
    Math.sin(angle * 19 + 1.2) * 0.03;
  return base + wobble;
}

function groundBeforeTailrace(x: number, z: number): number {
  const r = Math.hypot(x, z);
  const base = SCENE_PARAMS.island.edgeBaseY + SCENE_PARAMS.island.soilHeight; // ~0.86

  // Organic undulating hills
  const nBroad = fbm2D(x * 0.22 + 3.1, z * 0.22 - 1.7, 4, 17);
  const nDetail = fbm2D(x * 0.75 - 4.2, z * 0.75 + 2.3, 3, 29);
  let h = base + (nBroad - 0.42) * 0.55 + (nDetail - 0.5) * 0.14;

  // 1. Back-left forest hill rises behind the village
  const forestDist = Math.hypot((x + 4.4) * 0.75, (z + 4.8) * 0.85);
  const forestLift = (1 - smoothstep(1.2, 5.2, forestDist)) * 0.92;
  h += forestLift;

  // 2. Village terrace: gently flattened platform around the 3 cottages so foundations sit solidly
  const villDist = Math.hypot((x + 3.2) * 0.6, (z - 0.6) * 0.62);
  const villFlat = 1 - smoothstep(1.5, 2.7, villDist);
  h = lerp(h, 1.02 + (nDetail - 0.5) * 0.05, villFlat * 0.75);

  // 3. Stepped rocky crag under the ruined castle — slightly tighter so exposed fractured granite boulders sit proudly on front!
  const cragDist = Math.hypot((x - LAYOUT.crag.x) * 0.95, (z - LAYOUT.crag.z) * 1.0);
  const cragRock = ridged2D(x * 0.55 + 2, z * 0.55 - 1, 3, 77);
  const cragLift = (1 - smoothstep(0.9, 3.3, cragDist)) * (1.2 + cragRock * 0.3);
  const cragTop = 1 - smoothstep(1.35, 2.15, cragDist);
  h += cragLift;
  h = lerp(h, 1.86, cragTop * 0.85);

  // 4. Front-right wildflower mound & front-left mossy bank
  const rightMeadow = (1 - smoothstep(0.8, 4.0, Math.hypot(x - 3.6, z - 4.3))) * 0.32;
  const leftBank = (1 - smoothstep(0.8, 3.8, Math.hypot(x + 4.2, z - 3.8))) * 0.28;
  h += rightMeadow + leftBank;

  // 5. Gently taper near outer edge of island (except where rocky crag is)
  const edgeFade = smoothstep(7.2, 8.4, r);
  h = lerp(h, Math.max(0.82, h - 0.18), edgeFade * 0.5);

  // 6. Carve the S-curve river gorge cleanly!
  const riv = getRiverSample(x, z);
  const bankFactor = 1 - smoothstep(riv.halfWidth * 0.58, riv.halfWidth * 1.42, riv.dist);
  const bedDepth = 0.42 + 0.16 * (1 - smoothstep(0, riv.halfWidth * 0.6, riv.dist));
  const targetBedY = riv.waterY - bedDepth;
  h = lerp(h, targetBedY, bankFactor);

  // 7. Carve the small front-left rock eddy pool
  if (riv.inEddy > 0.001) {
    h = lerp(h, 0.26, riv.inEddy * 0.92);
  }

  return Math.max(0.18, h);
}

// Water level along the mill tailrace, at TAIL_STEPS + 1 even steps of the polyline parameter.
const TAIL_STEPS = 32;
let tailLevels: Float32Array | null = null;

function tailraceLevels(): Float32Array {
  if (tailLevels) return tailLevels;
  const lv = new Float32Array(TAIL_STEPS + 1);
  const atRiver = new Uint8Array(TAIL_STEPS + 1);
  const segCount = TAILRACE.length - 1;
  const [ex, ez] = TAILRACE[segCount];
  // The stream ends just under the river surface, so its end is never seen as a cut edge.
  const riverLevel = getRiverSample(ex, ez).waterY - 0.01;
  for (let i = 0; i <= TAIL_STEPS; i++) {
    const u = Math.min(segCount - 1e-6, (i / TAIL_STEPS) * segCount);
    const k = Math.floor(u);
    const [ax, az] = TAILRACE[k];
    const [bx, bz] = TAILRACE[k + 1];
    const x = lerp(ax, bx, u - k);
    const z = lerp(az, bz, u - k);
    const len = Math.hypot(bx - ax, bz - az);
    const nx = -(bz - az) / len;
    const nz = (bx - ax) / len;
    // The water is level across the ribbon, so it must sit below the ground on both sides of it.
    let ground = Infinity;
    for (let o = -1; o <= 1; o++) {
      ground = Math.min(ground, groundBeforeTailrace(x + nx * o * TAILRACE_HALF_WIDTH, z + nz * o * TAILRACE_HALF_WIDTH));
    }
    // Through the river bank the stream is already at river level and flat. A stream that still slopes at
    // the mouth takes the light at another angle than the river, and the join shows as a line.
    const riv = getRiverSample(x, z);
    atRiver[i] = riv.dist < riv.halfWidth * 1.42 ? 1 : 0;
    lv[i] = atRiver[i] ? riverLevel : Math.max(riverLevel, ground - 0.05);
    // Water only runs downhill.
    if (i > 0) lv[i] = Math.min(lv[i], lv[i - 1]);
  }
  // Round the steps off (a 3-tap mean of a falling series still falls); the mouth stays pinned.
  const sm = new Float32Array(TAIL_STEPS + 1);
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i <= TAIL_STEPS; i++) {
      sm[i] = atRiver[i] ? riverLevel : (lv[Math.max(0, i - 1)] + lv[i] + lv[Math.min(TAIL_STEPS, i + 1)]) / 3;
    }
    lv.set(sm);
  }
  tailLevels = lv;
  return lv;
}

/** Water level of the mill tailrace at polyline parameter t (0 wheel pit .. 1 river). */
export function getTailraceWaterY(t: number): number {
  const lv = tailraceLevels();
  const u = clamp(t, 0, 1) * TAIL_STEPS;
  const k = Math.min(TAIL_STEPS - 1, Math.floor(u));
  return lerp(lv[k], lv[k + 1], u - k);
}

export function getTerrainHeight(x: number, z: number): number {
  let h = groundBeforeTailrace(x, z);
  // 8. Mill tailrace: a shallow channel from the wheel pit, cut through the bank down to the river.
  const tr = distanceToPolyline(x, z, TAILRACE);
  if (tr.dist < TAILRACE_HALF_WIDTH) {
    const bed = getTailraceWaterY(tr.t) - 0.07;
    const chan = (1 - smoothstep(0.12, TAILRACE_HALF_WIDTH, tr.dist)) * smoothstep(0.0, 0.1, tr.t);
    if (bed < h) h = lerp(h, bed, chan);
  }
  return h;
}

export function buildTerrain(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T
): THREE.Group {
  const group = new THREE.Group();

  // --- A. Top Terrain Surface (Polar grid: 68 rings x 180 angular segments — EXACT match with skirt!) ---
  const rings = 68;
  const segs = 180;
  const vertCount = (rings + 1) * (segs + 1);
  const positions = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  const cGrassSun = new THREE.Color(0x889432); // warmer golden-olive sunlit meadow turf!
  const cGrassLush = new THREE.Color(0x566422);
  const cForestMoss = new THREE.Color(0x283816);
  const cPathOchre = new THREE.Color(0xb89a64); // brighter warm sunlit sandy-ochre village lane & footpath!
  const cRockGray = new THREE.Color(0x6c6c62);
  const cRiverBed = new THREE.Color(0x1f3632);
  const cWetBank = new THREE.Color(0x303622);
  const tmp = new THREE.Color();

  let ptr = 0;
  let uvPtr = 0;
  for (let ir = 0; ir <= rings; ir++) {
    // Non-linear radial spacing: denser near outer rim & mid terrain
    const fr = ir / rings;
    const rFrac = Math.pow(fr, 0.92);
    for (let is = 0; is <= segs; is++) {
      const ang = (is / segs) * Math.PI * 2;
      const maxR = getIslandRadiusAtAngle(ang);
      const r = rFrac * maxR;
      const x = Math.cos(ang) * r;
      const z = Math.sin(ang) * r;
      const y = getTerrainHeight(x, z);

      positions[ptr] = x;
      positions[ptr + 1] = y;
      positions[ptr + 2] = z;

      uvs[uvPtr] = (x + 9) / 18;
      uvs[uvPtr + 1] = (z + 9) / 18;

      // Compute procedural vertex color based on terrain role
      const n1 = fbm2D(x * 0.45 + 7, z * 0.45 - 5, 3, 313);
      const n2 = fbm2D(x * 1.15 - 2, z * 1.15 + 9, 2, 419);

      // Base grass variation (rich olive-moss + warm sunlit meadow)
      tmp.copy(cGrassLush).lerp(cGrassSun, smoothstep(0.28, 0.78, n1 * 0.75 + n2 * 0.25));

      // Darker deep forest floor on back-left
      const forestMask = 1 - smoothstep(1.8, 6.0, Math.hypot(x + 4.4, z + 3.6));
      tmp.lerp(cForestMoss, forestMask * 0.68);

      // Rocky gray crag under castle
      const cragDist = Math.hypot((x - LAYOUT.crag.x) * 0.92, (z - LAYOUT.crag.z) * 0.95);
      const rockMask = (1 - smoothstep(1.2, 3.4, cragDist)) * smoothstep(0.32, 0.68, ridged2D(x * 0.7, z * 0.7, 3, 55));
      tmp.lerp(cRockGray, rockMask * 0.82);

      // Dirt footpath (warm sandy-ochre)
      const pathM = getPathMask(x, z);
      tmp.lerp(cPathOchre, pathM * (0.78 + 0.2 * n2));

      // Wet dark banks and submerged teal-slate riverbed
      const riv = getRiverSample(x, z);
      const wetMask = 1 - smoothstep(riv.halfWidth * 0.72, riv.halfWidth * 1.38, riv.dist);
      const bedMask = 1 - smoothstep(riv.halfWidth * 0.35, riv.halfWidth * 0.95, riv.dist);
      tmp.lerp(cWetBank, wetMask * 0.55);
      tmp.lerp(cRiverBed, Math.max(bedMask * 0.85, riv.inEddy * 0.85));

      colors[ptr] = tmp.r;
      colors[ptr + 1] = tmp.g;
      colors[ptr + 2] = tmp.b;

      ptr += 3;
      uvPtr += 2;
    }
  }

  const indices: number[] = [];
  const stride = segs + 1;
  for (let ir = 0; ir < rings; ir++) {
    for (let is = 0; is < segs; is++) {
      const a = ir * stride + is;
      const b = (ir + 1) * stride + is;
      const c = (ir + 1) * stride + (is + 1);
      const d = ir * stride + (is + 1);
      indices.push(a, d, b);
      indices.push(b, d, c);
    }
  }

  const topGeo = track(new THREE.BufferGeometry());
  topGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  topGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  topGeo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  topGeo.setIndex(indices);
  topGeo.computeVertexNormals();

  const topMat = track(new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: textures.terrainDetail,
    roughness: 0.92,
    metalness: 0.0,
  }));
  // Infinite-zoom procedural micro-turf, sandy path grit & fine soil pebbles via fwidth-clamped GPU noise + dFdx/dFdy normals!
  topMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vTerWp;`)
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vTerWp = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vTerWp;
        float tHash(vec2 p){ p=fract(p*vec2(127.1,311.7)); p+=dot(p,p+34.53); return fract(p.x*p.y); }
        float tNoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f); return mix(mix(tHash(i),tHash(i+vec2(1,0)),f.x),mix(tHash(i+vec2(0,1)),tHash(i+vec2(1,1)),f.x),f.y); }
        vec3 tPerturb(vec3 sp, vec3 sn, float h, float sc){
          vec3 sx=dFdx(sp), sy=dFdy(sp);
          vec3 r1=cross(sy,sn), r2=cross(sn,sx);
          float det=dot(sx,r1);
          vec2 dh=vec2(dFdx(h),dFdy(h))*sc;
          return normalize(abs(det)*sn - sign(det)*(dh.x*r1 + dh.y*r2));
        }`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        float tPix = max(length(fwidth(vTerWp)), 1e-5);
        float tW1 = 1.0 - smoothstep(0.16, 0.52, tPix * 28.0);
        float tW2 = 1.0 - smoothstep(0.16, 0.52, tPix * 96.0);
        float tW3 = 1.0 - smoothstep(0.16, 0.52, tPix * 240.0);
        float tG1 = tNoise(vTerWp.xz * 26.0);
        float tG2 = tNoise(vTerWp.xz * 88.0 + vec2(3.1, 7.4));
        float tG3 = tNoise(vTerWp.xz * 220.0 + vec2(9.2, 1.8));
        float tPebble = smoothstep(0.76, 0.90, tG2) * tW2 * 0.22;
        float tH = tG1 * 0.35 * tW1 + tG2 * 0.24 * tW2 + tG3 * 0.14 * tW3 + tPebble * 0.20;
        diffuseColor.rgb *= (1.0 + (tG1 - 0.5) * 0.22 * tW1 + (tG2 - 0.5) * 0.18 * tW2 + (tG3 - 0.5) * 0.14 * tW3);
        diffuseColor.rgb += vec3(0.12, 0.11, 0.08) * tPebble;`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        normal = tPerturb(-vViewPosition, normal, tH, 0.016);`
      );
  };
  topMat.customProgramCacheKey = () => 'terrain_micro_v1';
  const topMesh = new THREE.Mesh(topGeo, topMat);
  topMesh.castShadow = true;
  topMesh.receiveShadow = true;
  group.add(topMesh);

  // --- B. Watertight Jagged Exposed Soil, Moss-Overhang & Root Cutout Cliff ---
  // Uses the EXACT same angular segs (180) and locks fy=0 to exact topMesh outer ring -> 100% zero gaps!
  const skirtRows = 12;
  const skirtSegs = segs;
  const sVerts = (skirtRows + 1) * (skirtSegs + 1);
  const sPos = new Float32Array(sVerts * 3);
  const sCol = new Float32Array(sVerts * 3);
  const sUvs = new Float32Array(sVerts * 2);
  let sp = 0;
  let suv = 0;

  // Bright vertex-color multipliers so map (soilColor) * vertexColor yields rich warm umber brown (never pitch black!)
  const cSoilDark = new THREE.Color(0x9a826c);
  const cSoilMid = new THREE.Color(0xe6ccb0);
  const cSoilRoot = new THREE.Color(0xffe8c8);
  const cSoilMoss = new THREE.Color(0x96b652);

  for (let iy = 0; iy <= skirtRows; iy++) {
    const fy = iy / skirtRows; // 0 = exact top terrain outer ring, 1 = bottom resting solidly in plate well
    for (let is = 0; is <= skirtSegs; is++) {
      const ang = (is / skirtSegs) * Math.PI * 2;
      const baseR = getIslandRadiusAtAngle(ang);
      const xTop = Math.cos(ang) * baseR;
      const zTop = Math.sin(ang) * baseR;
      const yTop = getTerrainHeight(xTop, zTop);
      const yBot = SCENE_PARAMS.island.edgeBaseY - 0.04; // seats slightly inside plate well so zero bottom gap!

      // Zero displacement at fy=0 (exact watertight seam with topMesh!), craggy relief across cliff body
      const crag1 = (fbm2D(ang * 16.0, fy * 5.0, 3, 888) - 0.5) * 0.34;
      const crag2 = (ridged2D(ang * 34.0, fy * 9.5, 3, 777) - 0.45) * 0.22;
      const crag3 = (fbm2D(ang * 58.0 + 3.1, fy * 14.0, 2, 619) - 0.5) * 0.10;
      const midEnv = Math.sin(fy * Math.PI); // 0 at fy=0 and fy=1!
      const undercut = -fy * fy * 0.18;
      const r = iy === 0 ? baseR : (baseR + (crag1 + crag2 + crag3) * midEnv + undercut);

      const rivEdge = getRiverSample(xTop, zTop);
      const mouthBlend = 1 - smoothstep(rivEdge.halfWidth * 0.65, rivEdge.halfWidth * 1.48, rivEdge.dist);

      sPos[sp] = Math.cos(ang) * r;
      sPos[sp + 1] = lerp(yTop, yBot, fy);
      sPos[sp + 2] = Math.sin(ang) * r;

      // Vertex-colored depth AO, craggy warm-earth highlights, pale root flecks & overhanging moss transition at top!
      const nCol = fbm2D(ang * 24.0, fy * 8.0, 3, 941);
      const crevice = smoothstep(-0.18, 0.16, crag1 + crag2);
      tmp.copy(cSoilDark).lerp(cSoilMid, crevice * 0.90);
      if (nCol > 0.62 && fy > 0.18 && fy < 0.85) {
        tmp.lerp(cSoilRoot, (nCol - 0.62) * 1.8);
      }
      // Moss drape spilling over top 24% of soil edge
      const mossReach = 0.14 + fbm2D(ang * 28.0, 1.3, 2, 512) * 0.20;
      const mossFade = 1 - smoothstep(mossReach * 0.5, mossReach, fy);
      tmp.lerp(cSoilMoss, mossFade * 0.65 * (1 - mouthBlend));
      // Subtle contact AO where soil meets ceramic plate
      const botAO = 1 - smoothstep(0.70, 1.0, fy) * 0.30;
      tmp.multiplyScalar(botAO);

      sCol[sp] = tmp.r;
      sCol[sp + 1] = tmp.g;
      sCol[sp + 2] = tmp.b;

      sUvs[suv] = (is / skirtSegs) * 2.5;
      sUvs[suv + 1] = fy;

      sp += 3;
      suv += 2;
    }
  }

  // Outward-facing triangle winding for the exposed soil cutaway cliff!
  const sIdx: number[] = [];
  const sStride = skirtSegs + 1;
  for (let iy = 0; iy < skirtRows; iy++) {
    for (let is = 0; is < skirtSegs; is++) {
      const a = iy * sStride + is;
      const b = (iy + 1) * sStride + is;
      const c = (iy + 1) * sStride + (is + 1);
      const d = iy * sStride + (is + 1);
      sIdx.push(a, d, b);
      sIdx.push(b, d, c);
    }
  }

  const skirtGeo = track(new THREE.BufferGeometry());
  skirtGeo.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
  skirtGeo.setAttribute('color', new THREE.BufferAttribute(sCol, 3));
  skirtGeo.setAttribute('uv', new THREE.BufferAttribute(sUvs, 2));
  skirtGeo.setIndex(sIdx);
  skirtGeo.computeVertexNormals();

  const skirtMat = track(new THREE.MeshStandardMaterial({
    color: 0xffe6cc,
    emissive: 0x1e130a,
    emissiveIntensity: 0.42,
    vertexColors: true,
    map: textures.soilColor,
    bumpMap: textures.soilBump,
    bumpScale: 0.26,
    roughness: 0.94,
    metalness: 0.0,
    side: THREE.FrontSide,
  }));
  const skirtMesh = new THREE.Mesh(skirtGeo, skirtMat);
  skirtMesh.name = 'soilCutoutSkirt';
  skirtMesh.castShadow = true;
  skirtMesh.receiveShadow = true;
  group.add(skirtMesh);

  scene.add(group);
  return group;
}
