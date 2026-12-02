import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { LAYOUT } from './layout';
import { fbm2D, mulberry32, smoothstep } from './noise';
import { getTerrainHeight } from './terrain';
import { type WaterMaterial } from './water';
import type { ParticleField } from './particles';
import type { ProceduralTextureSet } from './textures';
import { createCrossedLeafGeo } from './architecture';
import { buildCastleBotanicalIvy } from './botanicalIvy';

export interface ModernBuildingHandle {
  group: THREE.Group;
  update: (time: number, dt: number) => void;
  setNight: (nightE: number) => void;
}

/** Converts a scalar heightfield (0..1) into a crisp tangent-space RGB normal map via wrapped Sobel filter. */
function heightToNormalCanvas(heights: Float32Array, size: number, strength: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const at = (x: number, y: number) => heights[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = at(x - 1, y - 1), tc = at(x, y - 1), tr = at(x + 1, y - 1);
      const ml = at(x - 1, y),                        mr = at(x + 1, y);
      const bl = at(x - 1, y + 1), bc = at(x, y + 1), br = at(x + 1, y + 1);
      const dx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * strength;
      const dy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * strength;
      const dz = 1.0;
      const inv = 1.0 / Math.hypot(dx, dy, dz);
      const idx = (y * size + x) * 4;
      img.data[idx] = Math.max(0, Math.min(255, Math.round((-dx * inv * 0.5 + 0.5) * 255)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.round((dy * inv * 0.5 + 0.5) * 255)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.round((dz * inv * 0.5 + 0.5) * 255)));
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/**
 * Generates high-detail 1024x1024 architectural board-formed concrete PBR maps:
 *   - Albedo: warm limestone-grey cast concrete with timber formwork plank grain, recessed vertical butt seams,
 *     conical tie-rod holes with subtle weathering halos, mineral aggregate pores & rainwater drip patina.
 *   - NormalMap: true tangent-space Sobel normal map (crisp board seams, wood imprint, tie holes, aggregate pitting).
 *   - RoughnessMap: matte rough micro-pitting vs smoother troweled/form-pressed mineral streaks.
 */
function createBoardConcreteTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T
): { map: THREE.CanvasTexture; normalMap: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture } {
  const size = 512; // crisp tiled at uvScale=0.68 -> ~750px/m effective architectural resolution with <80ms gen time!
  const colCanvas = document.createElement('canvas');
  colCanvas.width = size;
  colCanvas.height = size;
  const cCtx = colCanvas.getContext('2d')!;
  const cImg = cCtx.createImageData(size, size);

  const rghCanvas = document.createElement('canvas');
  rghCanvas.width = size;
  rghCanvas.height = size;
  const rCtx = rghCanvas.getContext('2d')!;
  const rImg = rCtx.createImageData(size, size);

  const heights = new Float32Array(size * size);

  const plankCount = 8;
  const plankH = size / plankCount;

  for (let y = 0; y < size; y++) {
    const plankIdx = Math.floor(y / plankH);
    const localY = (y % plankH) / plankH;
    const seamDist = Math.min(localY, 1 - localY);
    const hSeam = 1.0 - smoothstep(0.0, 0.028, seamDist);
    // Subtle per-plank offset and tone shift
    const plankHash = (((Math.sin(plankIdx * 12.9898 + 4.1) * 43758.5453) % 1) + 1) % 1;
    const plankShift = (plankIdx % 2) * 0.5 + (plankHash - 0.5) * 0.14;
    const plankRelief = (plankHash - 0.5) * 0.055;

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const au = u * Math.PI * 2;
      const av = v * Math.PI * 2;
      const cu = Math.cos(au), su = Math.sin(au);
      const cv = Math.cos(av), sv = Math.sin(av);

      // Multi-scale tile-seamless architectural cast concrete noise
      const macro = fbm2D(cu * 1.4 + cv * 0.6 + 3.1, su * 1.4 + sv * 0.6 - 1.9, 3, 41);
      const mid = fbm2D(cu * 4.2 - sv * 2.0 + 7.2, su * 4.2 + cv * 2.0 + 2.4, 3, 73);
      // Horizontal wood formwork grain imprinted into the cast concrete!
      const woodGrain = fbm2D(cu * 1.8 + plankIdx * 2.7, localY * 5.5 + plankIdx * 4.1 + su * 0.5, 2, 193);
      // Vertical mineral rainwater weathering streaks
      const rainStreak = fbm2D(cu * 8.5 + 1.3, sv * 1.1 + 5.7, 2, 137);
      // Fine aggregate speckle & tiny air-bubble bugholes
      const fine = fbm2D(cu * 15.0 + cv * 7.0, su * 15.0 + sv * 7.0, 2, 109);
      const bugHole = smoothstep(0.83, 0.91, fine);

      // Vertical staggered board butt-joint seams
      const buttPhase = ((u * 2.0 + plankShift) % 1.0 + 1.0) % 1.0;
      const vSeam = 1.0 - smoothstep(0.0, 0.011, Math.min(buttPhase, 1.0 - buttPhase));

      // Recessed architectural cone tie-rod holes (2 per board course) with subtle damp halo
      const tieU = (((u * 2.0 + (plankIdx % 2) * 0.5 + 0.25) % 1.0) + 1.0) % 1.0 - 0.5;
      const tieV = localY - 0.5;
      const tieR = Math.hypot(tieU * 2.0, tieV * 0.55);
      const tieHole = 1.0 - smoothstep(0.016, 0.036, tieR);
      const tieHalo = (1.0 - smoothstep(0.030, 0.095, tieR)) * (1.0 - tieHole);

      const seamMask = Math.max(hSeam, vSeam * 0.72);
      // Warm architectural exposed concrete (#a8a092 .. #c6beb0)
      let shade = 0.69 + (macro - 0.5) * 0.16 + (mid - 0.5) * 0.085 + (woodGrain - 0.5) * 0.055;
      shade += (plankHash - 0.5) * 0.055;
      shade -= (rainStreak - 0.45) * 0.05;
      shade -= seamMask * 0.16;
      shade -= tieHole * 0.28 + tieHalo * 0.05;
      shade -= bugHole * 0.15;

      // Subtle cool-mineral vs warm-limestone mottling
      const warmShift = (macro - 0.5) * 0.04;
      const r = Math.max(0, Math.min(255, Math.round(shade * (238 + warmShift * 40))));
      const g = Math.max(0, Math.min(255, Math.round(shade * (229 + warmShift * 20))));
      const b = Math.max(0, Math.min(255, Math.round(shade * (214 - warmShift * 25))));

      const hVal =
        0.58 +
        plankRelief +
        (mid - 0.5) * 0.14 +
        (woodGrain - 0.5) * 0.10 +
        (fine - 0.5) * 0.09 -
        seamMask * 0.34 -
        tieHole * 0.48 -
        bugHole * 0.26;
      heights[y * size + x] = Math.max(0, Math.min(1, hVal));

      const rough = Math.max(
        0,
        Math.min(
          255,
          Math.round((0.80 + (macro - 0.5) * 0.12 + (fine - 0.5) * 0.08 + seamMask * 0.12 + bugHole * 0.14) * 255)
        )
      );

      const idx = (y * size + x) * 4;
      cImg.data[idx] = r;
      cImg.data[idx + 1] = g;
      cImg.data[idx + 2] = b;
      cImg.data[idx + 3] = 255;

      rImg.data[idx] = rough;
      rImg.data[idx + 1] = rough;
      rImg.data[idx + 2] = rough;
      rImg.data[idx + 3] = 255;
    }
  }

  cCtx.putImageData(cImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  const normCanvas = heightToNormalCanvas(heights, size, 2.8);

  const prep = (canvas: HTMLCanvasElement, srgb: boolean) => {
    const tex = track(new THREE.CanvasTexture(canvas));
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = 8;
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  return {
    map: prep(colCanvas, true),
    normalMap: prep(normCanvas, false),
    roughnessMap: prep(rghCanvas, false),
  };
}

/**
 * Generates crisp architectural warm honey-oak plank flooring (albedo + normalMap + roughnessMap)
 * with staggered butt joints, cathedral grain lines, and subtle satin oil finish variation.
 */
function createWarmOakInteriorTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T
): { map: THREE.CanvasTexture; normalMap: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture } {
  const size = 512;
  const colCanvas = document.createElement('canvas');
  colCanvas.width = size;
  colCanvas.height = size;
  const cCtx = colCanvas.getContext('2d')!;
  const cImg = cCtx.createImageData(size, size);

  const rghCanvas = document.createElement('canvas');
  rghCanvas.width = size;
  rghCanvas.height = size;
  const rCtx = rghCanvas.getContext('2d')!;
  const rImg = rCtx.createImageData(size, size);

  const heights = new Float32Array(size * size);

  const planks = 12;
  const pW = size / planks;
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const pIdx = Math.floor(x / pW);
      const localX = (x % pW) / pW;
      const pSeed = (((Math.sin(pIdx * 19.3 + 2.7) * 43758.5453) % 1) + 1) % 1;
      const buttV = ((v * 2.0 + pSeed * 1.7) % 1.0 + 1.0) % 1.0;
      const seamX = 1.0 - smoothstep(0.0, 0.042, Math.min(localX, 1 - localX));
      const seamY = 1.0 - smoothstep(0.0, 0.012, Math.min(buttV, 1 - buttV));
      const seam = Math.max(seamX, seamY * 0.85);

      const boardId = pIdx * 7 + Math.floor(v * 2.0 + pSeed * 1.7);
      const bTone = (((Math.sin(boardId * 41.7 + 1.3) * 43758.5453) % 1) + 1) % 1;
      // Realistic cathedral wood grain rings stretched along Y
      const gBase = fbm2D(localX * 5.2 + boardId * 3.1, v * 3.2 + boardId * 1.7, 3, 211);
      const rings = Math.sin((localX * 9.0 + gBase * 6.5) * Math.PI) * 0.5 + 0.5;
      const fiber = fbm2D(x * 0.35 + boardId, y * 0.04, 2, 317);

      const tone = 0.72 + (bTone - 0.5) * 0.16 + (rings - 0.5) * 0.14 + (fiber - 0.5) * 0.09 - seam * 0.30;
      const idx = (y * size + x) * 4;
      cImg.data[idx] = Math.max(0, Math.min(255, Math.round(tone * 246)));
      cImg.data[idx + 1] = Math.max(0, Math.min(255, Math.round(tone * 188)));
      cImg.data[idx + 2] = Math.max(0, Math.min(255, Math.round(tone * 106)));
      cImg.data[idx + 3] = 255;

      heights[y * size + x] = Math.max(0, Math.min(1, 0.58 + (rings - 0.5) * 0.10 + (fiber - 0.5) * 0.08 - seam * 0.42));

      const rgh = Math.max(0, Math.min(255, Math.round((0.46 + (rings - 0.5) * 0.10 + seam * 0.36) * 255)));
      rImg.data[idx] = rgh;
      rImg.data[idx + 1] = rgh;
      rImg.data[idx + 2] = rgh;
      rImg.data[idx + 3] = 255;
    }
  }
  cCtx.putImageData(cImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  const normCanvas = heightToNormalCanvas(heights, size, 2.2);

  const prep = (c: HTMLCanvasElement, srgb: boolean) => {
    const tex = track(new THREE.CanvasTexture(c));
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(1.8, 1.8);
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.anisotropy = 8;
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  return {
    map: prep(colCanvas, true),
    normalMap: prep(normCanvas, false),
    roughnessMap: prep(rghCanvas, false),
  };
}

/**
 * Generates warm architectural interior plaster & indirect ceiling-cove lighting gradient texture
 * so rooms glow softly from top cove downlights instead of looking like flat orange boxes.
 */
function createInteriorWallTexture(
  track: <T extends { dispose: () => void }>(obj: T) => T
): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    // v = 1 at top ceiling cove, 0 at floor baseboard
    const v = 1.0 - y / (S - 1);
    const coveGlow = 0.64 + 0.38 * Math.pow(v, 1.35) - (1.0 - smoothstep(0.0, 0.10, v)) * 0.18;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const micro = fbm2D(x * 0.08 + 2.3, y * 0.08 + 1.1, 3, 503);
      // Soft architectural wall-wash scallop from recessed ceiling downlights
      const wash = 0.90 + 0.14 * Math.cos((u * 3.0) * Math.PI * 2) * Math.pow(v, 1.6);
      const t = coveGlow * wash + (micro - 0.5) * 0.06;
      const idx = (y * S + x) * 4;
      img.data[idx] = Math.max(0, Math.min(255, Math.round(t * 252)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.round(t * 204)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.round(t * 138)));
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = track(new THREE.CanvasTexture(c));
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function mergeStaticGroupByMaterial(
  root: THREE.Object3D,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  exclude: Set<THREE.Object3D>
): void {
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const relMat = new THREE.Matrix4();
  const buckets = new Map<
    string,
    { mat: THREE.Material; castShadow: boolean; receiveShadow: boolean; meshes: THREE.Mesh[] }
  >();
  const matIds = new Map<THREE.Material, number>();
  let nextId = 1;

  const walk = (obj: THREE.Object3D) => {
    if (exclude.has(obj)) return;
    if (obj instanceof THREE.Mesh && !(obj instanceof THREE.InstancedMesh)) {
      const mat = Array.isArray(obj.material) ? null : obj.material;
      const geo = obj.geometry;
      if (mat && geo && geo.attributes.position) {
        let mid = matIds.get(mat);
        if (mid === undefined) {
          mid = nextId++;
          matIds.set(mat, mid);
        }
        const key = `${mid}_${obj.castShadow ? 1 : 0}_${obj.receiveShadow ? 1 : 0}_${geo.attributes.uv ? 1 : 0}_${obj.renderOrder}`;
        let b = buckets.get(key);
        if (!b) {
          b = { mat, castShadow: obj.castShadow, receiveShadow: obj.receiveShadow, meshes: [] };
          buckets.set(key, b);
        }
        b.meshes.push(obj);
      }
      return;
    }
    for (const c of obj.children) walk(c);
  };
  walk(root);

  for (const b of buckets.values()) {
    if (b.meshes.length < 2) continue;
    const geos: THREE.BufferGeometry[] = [];
    for (const m of b.meshes) {
      const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      relMat.multiplyMatrices(invRoot, m.matrixWorld);
      g.applyMatrix4(relMat);
      if (!g.attributes.normal) g.computeVertexNormals();
      for (const attrName of Object.keys(g.attributes)) {
        if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
          g.deleteAttribute(attrName);
        }
      }
      geos.push(g);
    }
    const merged = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    if (!merged) continue;
    track(merged);
    const mergedMesh = new THREE.Mesh(merged, b.mat);
    mergedMesh.castShadow = b.castShadow;
    mergedMesh.receiveShadow = b.receiveShadow;
    mergedMesh.renderOrder = b.meshes[0].renderOrder;
    root.add(mergedMesh);
    for (const m of b.meshes) m.parent?.remove(m);
  }
}

/**
 * Builds the 3-level cantilevered architectural modern green-roof residence for `?scene=modern`.
 * Clean minimalist architectural interiors (NO furniture blocks), crisp architectural doors (pivot entry door +
 * multi-track sliding patio doors with brushed hardware), board-formed concrete normal/roughness PBR,
 * parapet metal coping flashings, architectural oak slat feature walls, interior floating core stairs,
 * and sculpted 3D veined botanical ivy drapes.
 */
export function buildModernBuilding(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  _water: WaterMaterial,
  particles: ParticleField
): ModernBuildingHandle {
  const group = new THREE.Group();
  group.name = 'modernBuilding';

  const mbX = LAYOUT.modernBuilding.x;
  const mbZ = LAYOUT.modernBuilding.z;
  const baseY = getTerrainHeight(mbX, mbZ) + 0.08;
  group.position.set(mbX, baseY, mbZ);
  group.rotation.y = LAYOUT.modernBuilding.rotY;

  // =========================================================================
  // 1. HIGH-DETAIL PROCEDURAL ARCHITECTURAL PBR MATERIALS
  // =========================================================================
  const concTex = createBoardConcreteTextures(track);
  const concreteMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xdcd4c7,
      map: concTex.map,
      normalMap: concTex.normalMap,
      normalScale: new THREE.Vector2(0.82, 0.82),
      roughnessMap: concTex.roughnessMap,
      roughness: 0.96,
      metalness: 0.03,
      envMapIntensity: 0.44,
    })
  );

  // Deeper weathered architectural concrete for foundation piers, diagonal struts & culvert arch
  const darkConcreteMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x999286,
      map: concTex.map,
      normalMap: concTex.normalMap,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughnessMap: concTex.roughnessMap,
      roughness: 0.98,
      metalness: 0.03,
      envMapIntensity: 0.36,
    })
  );

  // Dark anodized architectural aluminum/steel fascia, door tracks, mullions & parapet coping flashings
  const steelMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x222524,
      roughness: 0.34,
      metalness: 0.72,
      envMapIntensity: 0.85,
    })
  );

  // Warm brushed-brass / satin-champagne architectural door pulls & entry hardware
  const brassHardwareMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xcab082,
      roughness: 0.28,
      metalness: 0.86,
      envMapIntensity: 1.1,
    })
  );

  // Rich oiled walnut timber for the recessed main pivot front door & acoustic vertical slat feature walls
  const oakTex = createWarmOakInteriorTextures(track);
  const walnutDoorMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x8f5b34,
      map: oakTex.map,
      normalMap: oakTex.normalMap,
      normalScale: new THREE.Vector2(0.65, 0.65),
      roughnessMap: oakTex.roughnessMap,
      roughness: 0.62,
      metalness: 0.04,
      envMapIntensity: 0.45,
    })
  );

  // Dark soil substrate inside each green roof parapet tray
  const roofSoilMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x2c2318,
      roughness: 0.96,
      metalness: 0.0,
    })
  );

  // Warm illuminated architectural honey-oak plank flooring (normalMap + roughnessMap + cozy warm radiance!)
  const interiorWoodMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xf4c884,
      map: oakTex.map,
      normalMap: oakTex.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: oakTex.roughnessMap,
      roughness: 0.66,
      emissive: new THREE.Color(0xeb9e3e),
      emissiveMap: oakTex.map,
      emissiveIntensity: 0.72,
      metalness: 0.04,
      envMapIntensity: 0.35,
    })
  );

  // Warm architectural interior plaster walls with indirect ceiling-cove wash gradient!
  const wallTex = createInteriorWallTexture(track);
  const interiorWallMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffe4b8,
      map: wallTex,
      emissive: new THREE.Color(0xf0a64c),
      emissiveMap: wallTex,
      emissiveIntensity: 0.78,
      roughness: 0.82,
      metalness: 0.02,
    })
  );

  // Shaded architectural studio ground-floor interior (cool-warm gallery concrete & muted ambient warmth)
  const lowerInteriorMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x6c6052,
      map: wallTex,
      emissive: new THREE.Color(0x885c2e),
      emissiveMap: wallTex,
      emissiveIntensity: 0.18,
      roughness: 0.82,
      metalness: 0.04,
    })
  );

  // Recessed warm architectural ceiling downlight discs & linear cove LED strips
  const downlightMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xfff3d8,
      emissive: new THREE.Color(0xffc272),
      emissiveIntensity: 2.1,
      roughness: 0.2,
    })
  );

  // Architectural tinted reflective glazing (clear view into clean minimalist interiors + crisp sky reflection!)
  const glassMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0x18262e,
      roughness: 0.07,
      metalness: 0.10,
      transparent: true,
      opacity: 0.22,
      reflectivity: 0.94,
      envMapIntensity: 1.50,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );

  // Smoked architectural laminated glass balcony balustrades
  const balconyGlassMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0x3b4d56,
      roughness: 0.09,
      metalness: 0.14,
      transparent: true,
      opacity: 0.26,
      reflectivity: 0.92,
      envMapIntensity: 1.40,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );

  // Helper: place an axis-aligned box with physical world-scale UVs (zero stretching on concrete/wood!)
  const addBox = (
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    mat: THREE.Material,
    castShadow = true,
    receiveShadow = true,
    uvScale = 0.68
  ): THREE.Mesh => {
    const w = Math.abs(x1 - x0);
    const h = Math.abs(y1 - y0);
    const d = Math.abs(z1 - z0);
    const geo = track(new THREE.BoxGeometry(w, h, d));
    const uvAttr = geo.attributes.uv;
    const normAttr = geo.attributes.normal;
    const posAttr = geo.attributes.position;
    const cx = (x0 + x1) * 0.5;
    const cy = (y0 + y1) * 0.5;
    const cz = (z0 + z1) * 0.5;
    for (let i = 0; i < posAttr.count; i++) {
      const nx = Math.abs(normAttr.getX(i));
      const ny = Math.abs(normAttr.getY(i));
      const px = posAttr.getX(i) + cx;
      const py = posAttr.getY(i) + cy;
      const pz = posAttr.getZ(i) + cz;
      if (ny > 0.5) {
        uvAttr.setXY(i, px * uvScale, pz * uvScale);
      } else if (nx > 0.5) {
        uvAttr.setXY(i, pz * uvScale, py * uvScale);
      } else {
        uvAttr.setXY(i, px * uvScale, py * uvScale);
      }
    }
    uvAttr.needsUpdate = true;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(cx, cy, cz);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    group.add(mesh);
    return mesh;
  };

  // Helper: interior vertical acoustic oak wall-slat feature paneling (architectural texture, NO furniture!)
  const addAcousticSlatsZ = (x0: number, x1: number, y0: number, y1: number, zFace: number, count: number) => {
    const step = (x1 - x0) / count;
    for (let i = 0; i < count; i++) {
      const sx = x0 + (i + 0.5) * step;
      addBox(sx - 0.014, y0, zFace, sx + 0.014, y1, zFace + 0.022, walnutDoorMat, false, true);
    }
  };

  // Helper: green-roof parapet tray with dark anodized aluminum top drip-edge coping cap!
  interface GreenRoofBed {
    x0: number;
    x1: number;
    z0: number;
    z1: number;
    y: number;
    density: number;
  }
  const greenBeds: GreenRoofBed[] = [];

  const addGreenRoofTray = (
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    slabBotY: number,
    copingTopY: number,
    lipT = 0.14,
    density = 1.0
  ) => {
    const soilY = copingTopY - 0.095;
    addBox(x0, slabBotY, z0, x1, soilY - 0.01, z1, concreteMat);
    // 4 concrete parapet walls
    addBox(x0, soilY - 0.01, z0, x1, copingTopY - 0.018, z0 + lipT, concreteMat);
    addBox(x0, soilY - 0.01, z1 - lipT, x1, copingTopY - 0.018, z1, concreteMat);
    addBox(x0, soilY - 0.01, z0 + lipT, x0 + lipT, copingTopY - 0.018, z1 - lipT, concreteMat);
    addBox(x1 - lipT, soilY - 0.01, z0 + lipT, x1, copingTopY - 0.018, z1 - lipT, concreteMat);
    // Crisp dark anodized aluminum coping cap drip-edge flashing along all 4 parapet rims!
    const capO = 0.008;
    addBox(x0 - capO, copingTopY - 0.018, z0 - capO, x1 + capO, copingTopY + 0.004, z0 + lipT + 0.006, steelMat);
    addBox(x0 - capO, copingTopY - 0.018, z1 - lipT - 0.006, x1 + capO, copingTopY + 0.004, z1 + capO, steelMat);
    addBox(x0 - capO, copingTopY - 0.018, z0 + lipT + 0.006, x0 + lipT + 0.006, copingTopY + 0.004, z1 - lipT - 0.006, steelMat);
    addBox(x1 - lipT - 0.006, copingTopY - 0.018, z0 + lipT + 0.006, x1 + capO, copingTopY + 0.004, z1 - lipT - 0.006, steelMat);
    // Recessed dark soil bed
    addBox(x0 + lipT + 0.004, soilY - 0.01, z0 + lipT + 0.004, x1 - lipT - 0.004, soilY + 0.025, z1 - lipT - 0.004, roofSoilMat, false, true);
    greenBeds.push({
      x0: x0 + lipT + 0.05,
      x1: x1 - lipT - 0.05,
      z0: z0 + lipT + 0.05,
      z1: z1 - lipT - 0.05,
      y: soilY + 0.025,
      density,
    });
  };

  /**
   * Architectural multi-track sliding glass door + curtain wall assembly along Z = const.
   * When `slidingDoorBay` is set, renders an operable double-track offset sliding patio door leaf
   * with crisp perimeter sash stiles, recessed floor threshold track, and brushed-brass vertical pull handles!
   */
  const addSlidingCurtainWallZ = (
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    z: number,
    bays: number,
    opts: { mullionW?: number; doorBay?: number; doorSlide?: number } = {}
  ) => {
    const mW = opts.mullionW ?? 0.032;
    // Double-track dark aluminum head & recessed sill threshold
    addBox(x0, y0, z - 0.044, x1, y0 + 0.038, z + 0.044, steelMat);
    addBox(x0, y1 - 0.042, z - 0.044, x1, y1, z + 0.044, steelMat);
    // Fixed vertical mullions
    for (let i = 0; i <= bays; i++) {
      const mx = x0 + ((x1 - x0) * i) / bays;
      addBox(mx - mW * 0.5, y0 + 0.038, z - 0.032, mx + mW * 0.5, y1 - 0.042, z + 0.032, steelMat);
    }
    // Operable offset sliding glass patio door leaf on the outer track!
    const bayW = (x1 - x0) / bays;
    if (opts.doorBay !== undefined) {
      const slide = opts.doorSlide ?? 0.0;
      const dx0 = x0 + opts.doorBay * bayW + slide;
      const dx1 = dx0 + bayW;
      const dz = z + 0.026; // distinct outer track -> zero coplanar overlap!
      const sW = 0.026;
      // 4-sided aluminum sliding door sash frame
      addBox(dx0, y0 + 0.038, dz - 0.015, dx0 + sW, y1 - 0.042, dz + 0.015, steelMat);
      addBox(dx1 - sW, y0 + 0.038, dz - 0.015, dx1, y1 - 0.042, dz + 0.015, steelMat);
      addBox(dx0 + sW, y0 + 0.038, dz - 0.015, dx1 - sW, y0 + 0.072, dz + 0.015, steelMat);
      addBox(dx0 + sW, y1 - 0.074, dz - 0.015, dx1 - sW, y1 - 0.042, dz + 0.015, steelMat);
      // Slim vertical brushed-brass architectural pull handles on both sides of the leading stile!
      const hMidY = y0 + (y1 - y0) * 0.44;
      const hX = dx0 + sW + 0.024;
      addBox(hX - 0.008, hMidY - 0.14, dz + 0.024, hX + 0.008, hMidY + 0.14, dz + 0.038, brassHardwareMat, false, false);
      addBox(hX - 0.007, hMidY - 0.11, dz + 0.012, hX + 0.007, hMidY - 0.095, dz + 0.026, brassHardwareMat, false, false);
      addBox(hX - 0.007, hMidY + 0.095, dz + 0.012, hX + 0.007, hMidY + 0.11, dz + 0.026, brassHardwareMat, false, false);
      // Door glass pane
      const dg = addBox(dx0 + sW, y0 + 0.072, dz - 0.005, dx1 - sW, y1 - 0.074, dz + 0.005, glassMat, false, false);
      dg.renderOrder = 3;
    }
    // Fixed glass sheet on inner track
    const gMesh = addBox(x0 + 0.02, y0 + 0.040, z - 0.016, x1 - 0.02, y1 - 0.044, z - 0.004, glassMat, false, false);
    gMesh.renderOrder = 3;
  };

  const addSlidingCurtainWallX = (
    z0: number,
    z1: number,
    y0: number,
    y1: number,
    x: number,
    bays: number,
    opts: { mullionW?: number; doorBay?: number; doorSlide?: number } = {}
  ) => {
    const mW = opts.mullionW ?? 0.032;
    addBox(x - 0.044, y0, z0, x + 0.044, y0 + 0.038, z1, steelMat);
    addBox(x - 0.044, y1 - 0.042, z0, x + 0.044, y1, z1, steelMat);
    for (let i = 0; i <= bays; i++) {
      const mz = z0 + ((z1 - z0) * i) / bays;
      addBox(x - 0.032, y0 + 0.038, mz - mW * 0.5, x + 0.032, y1 - 0.042, mz + mW * 0.5, steelMat);
    }
    const bayW = (z1 - z0) / bays;
    if (opts.doorBay !== undefined) {
      const slide = opts.doorSlide ?? 0.0;
      const dz0 = z0 + opts.doorBay * bayW + slide;
      const dz1 = dz0 + bayW;
      const dx = x - 0.026;
      const sW = 0.026;
      addBox(dx - 0.015, y0 + 0.038, dz0, dx + 0.015, y1 - 0.042, dz0 + sW, steelMat);
      addBox(dx - 0.015, y0 + 0.038, dz1 - sW, dx + 0.015, y1 - 0.042, dz1, steelMat);
      addBox(dx - 0.015, y0 + 0.038, dz0 + sW, dx + 0.015, y0 + 0.072, dz1 - sW, steelMat);
      addBox(dx - 0.015, y1 - 0.074, dz0 + sW, dx + 0.015, y1 - 0.042, dz1 - sW, steelMat);
      // Slim vertical brushed-brass pull bar
      const hMidY = y0 + (y1 - y0) * 0.44;
      const hZ = dz1 - sW - 0.024;
      addBox(dx - 0.038, hMidY - 0.14, hZ - 0.008, dx - 0.024, hMidY + 0.14, hZ + 0.008, brassHardwareMat, false, false);
      addBox(dx - 0.026, hMidY - 0.11, hZ - 0.007, dx - 0.012, hMidY - 0.095, hZ + 0.007, brassHardwareMat, false, false);
      addBox(dx - 0.026, hMidY + 0.095, hZ - 0.007, dx - 0.012, hMidY + 0.11, hZ + 0.007, brassHardwareMat, false, false);
      const dg = addBox(dx - 0.005, y0 + 0.072, dz0 + sW, dx + 0.005, y1 - 0.074, dz1 - sW, glassMat, false, false);
      dg.renderOrder = 3;
    }
    const gMesh = addBox(x + 0.004, y0 + 0.040, z0 + 0.02, x + 0.016, y1 - 0.044, z1 - 0.02, glassMat, false, false);
    gMesh.renderOrder = 3;
  };

  // Helper: smoked glass balcony balustrade with slim anodized handrail and concealed floor shoe
  const addBalconyRailing = (pts: Array<[number, number]>, baseYLocal: number, railH = 0.36) => {
    const postR = 0.015;
    for (let i = 0; i < pts.length; i++) {
      const [px, pz] = pts[i];
      addBox(px - postR, baseYLocal, pz - postR, px + postR, baseYLocal + railH, pz + postR, steelMat);
      if (i < pts.length - 1) {
        const [nx, nz] = pts[i + 1];
        const dx = nx - px;
        const dz = nz - pz;
        const len = Math.hypot(dx, dz);
        const ang = Math.atan2(dx, dz);
        const bar = new THREE.Mesh(track(new THREE.BoxGeometry(0.022, 0.020, len)), steelMat);
        bar.position.set((px + nx) * 0.5, baseYLocal + railH - 0.010, (pz + nz) * 0.5);
        bar.rotation.y = ang;
        bar.castShadow = true;
        group.add(bar);
        const shoe = new THREE.Mesh(track(new THREE.BoxGeometry(0.022, 0.018, len)), steelMat);
        shoe.position.set((px + nx) * 0.5, baseYLocal + 0.012, (pz + nz) * 0.5);
        shoe.rotation.y = ang;
        group.add(shoe);
        const panel = new THREE.Mesh(
          track(new THREE.BoxGeometry(0.012, railH - 0.052, Math.max(0.04, len - 0.028))),
          balconyGlassMat
        );
        panel.position.set((px + nx) * 0.5, baseYLocal + railH * 0.5, (pz + nz) * 0.5);
        panel.rotation.y = ang;
        panel.renderOrder = 4;
        group.add(panel);
      }
    }
  };

  // =========================================================================
  // 2. LOWER-LEFT GROUND FLOOR VOLUME + FOUNDATION PLINTH + CORRUGATED CULVERT ARCH
  // =========================================================================
  addBox(-1.95, -0.85, -1.45, 0.25, 0.20, 0.84, darkConcreteMat);
  // Thick cantilevered lower-floor concrete floor slab + subtle metal drip edge
  addBox(-2.12, 0.16, -1.64, 0.38, 0.34, 1.00, concreteMat);
  addBox(-2.13, 0.145, -1.65, 0.39, 0.165, 1.01, steelMat);
  // Signature thick vertical concrete structural corner pier at front-center corner (-X / +Z)
  addBox(-2.12, 0.34, 0.62, -1.72, 1.38, 1.00, concreteMat);
  addBox(-2.08, -0.75, 0.64, -1.74, 0.16, 0.96, darkConcreteMat);
  // Rear concrete shear walls
  addBox(-2.02, 0.34, -1.60, -1.72, 1.38, -1.32, concreteMat);
  addBox(-1.72, 0.34, -1.58, 0.32, 1.38, -1.36, darkConcreteMat);
  // Clean minimalist lower-floor architectural gallery space (NO furniture blocks!)
  addBox(-1.70, 0.342, -1.35, 0.28, 0.38, 0.72, lowerInteriorMat, false, true);
  addBox(-1.70, 0.38, -1.35, 0.28, 1.34, -1.26, lowerInteriorMat, false, true);
  // Architectural baseboard shadow reveal & recessed ceiling wash strip in lower studio
  addBox(-1.68, 1.32, -1.24, 0.22, 1.36, 0.62, lowerInteriorMat, false, false);
  // Lower-floor architectural glazing + operable courtyard sliding glass door (+Z face)!
  addSlidingCurtainWallX(-1.32, 0.62, 0.34, 1.38, -1.86, 3, { mullionW: 0.034 });
  addSlidingCurtainWallZ(-1.72, 0.28, 0.34, 1.38, 0.80, 3, { mullionW: 0.034, doorBay: 1, doorSlide: -0.06 });

  // Corrugated ribbed stone/concrete culvert arch + subtle aerated water filaments under lower slab
  const waterExcl = new Set<THREE.Object3D>();
  {
    const culvGroup = new THREE.Group();
    culvGroup.position.set(-1.18, 0.12, 0.82);
    const throatGeo = track(new THREE.CylinderGeometry(0.24, 0.24, 0.42, 14, 1, false, 0, Math.PI));
    throatGeo.rotateZ(Math.PI / 2);
    throatGeo.rotateY(Math.PI / 2);
    const throat = new THREE.Mesh(throatGeo, steelMat);
    throat.position.set(0, -0.18, 0.02);
    culvGroup.add(throat);
    for (let r = 0; r < 6; r++) {
      const archGeo = track(new THREE.TorusGeometry(0.30 - r * 0.007, 0.034, 7, 16, Math.PI));
      const archMesh = new THREE.Mesh(archGeo, darkConcreteMat);
      archMesh.position.set(0, -0.18, 0.20 - r * 0.062);
      archMesh.castShadow = true;
      archMesh.receiveShadow = true;
      culvGroup.add(archMesh);
    }
    const trickleMat = track(
      new THREE.MeshStandardMaterial({
        color: 0xc2d0d2,
        roughness: 0.34,
        metalness: 0.04,
        transparent: true,
        opacity: 0.22,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    for (let s = 0; s < 4; s++) {
      const frac = (s - 1.5) / 1.5;
      const strGeo = track(new THREE.PlaneGeometry(0.055, 0.36, 2, 8));
      const sp = strGeo.attributes.position;
      for (let i = 0; i < sp.count; i++) {
        const py = sp.getY(i);
        const t = (0.18 - py) / 0.36;
        const archH = Math.cos(frac * 0.85) * 0.08;
        sp.setXYZ(i, sp.getX(i) + frac * 0.14, 0.03 - t * t * 0.34 + archH * (1 - t), 0.18 + t * 0.18);
      }
      strGeo.computeVertexNormals();
      const strMesh = new THREE.Mesh(strGeo, trickleMat);
      strMesh.renderOrder = 2;
      culvGroup.add(strMesh);
      waterExcl.add(strMesh);
    }
    group.add(culvGroup);
  }

  // =========================================================================
  // 3. MAIN SECOND-FLOOR CANTILEVERED LEFT VOLUME (OPEN OAK INTERIOR + SLIDING PATIO DOORS + GREEN ROOF)
  // =========================================================================
  addBox(-2.34, 1.38, -1.96, 0.58, 1.56, 1.18, concreteMat);
  // Crisp steel corner structural column
  addBox(-2.22, 1.56, 0.90, -2.02, 2.52, 1.10, steelMat);
  // Clean open minimalist warm honey-oak interior floor, backlit plaster walls & cove ceiling (NO furniture!)
  addBox(-2.06, 1.562, -1.78, 0.44, 1.60, 0.92, interiorWoodMat, false, true);
  addBox(-2.06, 1.60, -1.80, 0.44, 2.48, -1.66, interiorWallMat, false, true);
  addBox(0.32, 1.60, -1.66, 0.46, 2.48, 0.72, interiorWallMat, false, true);
  addBox(-2.14, 2.42, -1.82, 0.48, 2.49, 0.96, interiorWallMat, false, false);
  // Architectural vertical acoustic oak slat accent panel along rear feature wall + recessed ceiling LED cove strip
  addAcousticSlatsZ(-1.82, -0.58, 1.61, 2.41, -1.655, 16);
  // Subtle slim interior steel structural post inside room for architectural depth
  addBox(-0.62, 1.60, -0.58, -0.54, 2.42, -0.50, steelMat);
  // Warm architectural recessed ceiling downlights + linear cove wash bar
  for (const [lx, lz] of [[-1.55, -0.95], [-0.55, -0.95], [-1.55, 0.16], [-0.55, 0.16]]) {
    const dl = new THREE.Mesh(track(new THREE.CylinderGeometry(0.052, 0.052, 0.018, 10)), downlightMat);
    dl.position.set(lx, 2.416, lz);
    group.add(dl);
  }
  addBox(-1.95, 2.405, -1.63, 0.26, 2.42, -1.58, downlightMat, false, false);

  // Operable multi-track sliding glass patio doors opening onto wrap-around Level-2 balcony!
  addSlidingCurtainWallX(-1.74, 0.90, 1.56, 2.48, -2.04, 3, { mullionW: 0.030, doorBay: 1, doorSlide: -0.14 });
  addSlidingCurtainWallZ(-2.02, 0.34, 1.56, 2.48, 0.90, 3, { mullionW: 0.030, doorBay: 0, doorSlide: 0.12 });

  // Wrap-around cantilevered smoked-glass balustrade
  addBalconyRailing(
    [
      [-2.30, -1.86],
      [-2.30, 1.14],
      [-1.58, 1.14],
    ],
    1.56,
    0.36
  );
  // Concrete planter box ledge along front-right edge of level 2
  addBox(-1.58, 1.56, 0.94, 0.25, 1.76, 1.18, concreteMat);
  addBox(-1.585, 1.752, 0.935, 0.255, 1.772, 1.185, steelMat); // thin planter rim flashing
  addBox(-1.50, 1.70, 0.98, 0.18, 1.78, 1.14, roofSoilMat, false, true);
  // Dark anodized fascia band + subtle underside linear soffit wash
  addBox(-2.36, 2.46, -2.00, 0.62, 2.60, 1.22, steelMat);
  // Level-2 green-roof parapet tray with metal coping flashing
  addGreenRoofTray(-2.34, -1.98, 0.60, 1.20, 2.58, 2.84, 0.15, 1.15);

  // =========================================================================
  // 4. CENTRAL RECESSED ENTRY CORE + ARCHITECTURAL PIVOT FRONT DOOR + FLOATING STEPS
  // =========================================================================
  addBox(0.38, 1.48, -1.25, 1.14, 2.68, 0.98, steelMat);
  // Entry concrete threshold landing slab
  addBox(0.24, 0.16, -0.95, 1.28, 0.30, 1.22, concreteMat);
  // Warm glowing recessed entry foyer walls & ceiling
  addBox(0.32, 0.30, -0.88, 1.18, 1.48, -0.72, interiorWallMat, false, true);
  addBox(0.32, 0.30, -0.72, 0.44, 1.48, 0.88, interiorWallMat, false, true);
  addBox(1.10, 0.30, -0.72, 1.20, 1.48, 0.88, interiorWallMat, false, true);
  addBox(0.34, 1.40, -0.82, 1.18, 1.48, 0.94, interiorWallMat, false, false);
  // Sleek cantilevered interior timber staircase treads visible inside central foyer core!
  for (let st = 0; st < 6; st++) {
    const ty = 0.46 + st * 0.18;
    const tz = -0.68 + st * 0.14;
    addBox(0.45, ty, tz, 0.86, ty + 0.036, tz + 0.11, walnutDoorMat);
  }
  // GRAND ARCHITECTURAL SLATTED-WALNUT PIVOT MAIN ENTRY DOOR + FULL-HEIGHT GLAZED SIDELIGHT!
  {
    const doorZ = 0.84;
    // Heavy dark anodized architectural entry portal frame
    addBox(0.38, 0.30, doorZ - 0.045, 0.43, 1.44, doorZ + 0.045, steelMat);
    addBox(1.07, 0.30, doorZ - 0.045, 1.12, 1.44, doorZ + 0.045, steelMat);
    addBox(0.38, 1.39, doorZ - 0.045, 1.12, 1.44, doorZ + 0.045, steelMat);
    addBox(0.84, 0.30, doorZ - 0.036, 0.88, 1.39, doorZ + 0.036, steelMat); // mullion dividing door & sidelight
    // Recessed brushed-steel threshold strip
    addBox(0.43, 0.30, doorZ - 0.04, 1.07, 0.322, doorZ + 0.04, steelMat);
    // Solid oiled-walnut architectural pivot door slab (x = 0.43..0.84) with vertical batten grooves!
    addBox(0.435, 0.324, doorZ - 0.022, 0.835, 1.385, doorZ + 0.018, walnutDoorMat);
    for (let sl = 0; sl < 5; sl++) {
      const slX = 0.47 + sl * 0.072;
      addBox(slX, 0.33, doorZ + 0.018, slX + 0.052, 1.38, doorZ + 0.030, walnutDoorMat);
    }
    // Tall signature brushed-brass architectural vertical pull handle on front of pivot door!
    addBox(0.765, 0.56, doorZ + 0.046, 0.785, 1.12, doorZ + 0.064, brassHardwareMat, false, false);
    addBox(0.767, 0.62, doorZ + 0.026, 0.783, 0.642, doorZ + 0.048, brassHardwareMat, false, false);
    addBox(0.767, 1.04, doorZ + 0.026, 0.783, 1.062, doorZ + 0.048, brassHardwareMat, false, false);
    // Adjacent full-height glazed entry sidelight (x = 0.88..1.07) letting warm foyer light pour out!
    const sideGlass = addBox(0.88, 0.324, doorZ - 0.006, 1.07, 1.385, doorZ + 0.006, glassMat, false, false);
    sideGlass.renderOrder = 3;
    // Recessed overhead entry soffit downlight + exterior architectural wall sconce beside door
    const entryLamp = new THREE.Mesh(track(new THREE.CylinderGeometry(0.045, 0.045, 0.02, 10)), downlightMat);
    entryLamp.position.set(0.74, 1.39, 0.98);
    group.add(entryLamp);
    addBox(1.13, 0.96, 0.86, 1.175, 1.12, 0.91, steelMat);
    addBox(1.135, 0.94, 0.865, 1.17, 0.965, 0.905, downlightMat, false, false);
  }

  // 6 wide floating pale-concrete garden steps anchored cleanly along terrain with subtle under-nose LED accent!
  group.updateMatrixWorld(true);
  const stepCount = 6;
  const stepPositions: Array<{ sx: number; sy: number; sz: number; sw: number }> = [];
  for (let s = 0; s < stepCount; s++) {
    const f = s / (stepCount - 1);
    const sx = 0.72 + f * 0.12;
    const sz = 1.24 + s * 0.28;
    const sw = 0.96 + f * 0.18;
    const wp = new THREE.Vector3(sx, 0, sz).applyMatrix4(group.matrixWorld);
    const groundLocalY = getTerrainHeight(wp.x, wp.z) - baseY;
    const sy = Math.max(groundLocalY + 0.09, 0.20 - f * 0.36);
    stepPositions.push({ sx, sy, sz, sw });
    addBox(sx - sw * 0.5, sy - 0.075, sz - 0.115, sx + sw * 0.5, sy, sz + 0.115, concreteMat);
    addBox(sx - sw * 0.44, sy - 0.18, sz - 0.08, sx + sw * 0.44, sy - 0.075, sz + 0.05, darkConcreteMat);
    // Warm recessed under-step architectural accent strip
    addBox(sx - sw * 0.38, sy - 0.088, sz + 0.055, sx + sw * 0.38, sy - 0.076, sz + 0.078, downlightMat, false, false);
  }

  // =========================================================================
  // 5. RIGHT CANTILEVERED WING OVERHANGING THE STREAM + DIAGONAL CONCRETE STRUTS + SLIDING PATIO DOORS
  // =========================================================================
  const addDiagonalStrut = (topX: number, topZ: number, botX: number, botZ: number, w: number, d: number) => {
    const topP = new THREE.Vector3(topX, 1.62, topZ);
    const botP = new THREE.Vector3(botX, -0.78, botZ);
    const dir = new THREE.Vector3().subVectors(topP, botP);
    const len = dir.length();
    const strutGeo = track(new THREE.BoxGeometry(w, len, d));
    const strut = new THREE.Mesh(strutGeo, darkConcreteMat);
    strut.position.copy(botP).addScaledVector(dir, 0.5);
    strut.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
    strut.castShadow = true;
    strut.receiveShadow = true;
    group.add(strut);
  };
  addDiagonalStrut(1.52, 1.72, 1.12, 1.34, 0.44, 0.34);
  addDiagonalStrut(2.12, 1.68, 1.62, 1.26, 0.38, 0.30);

  addBox(0.96, 1.56, -0.22, 2.54, 1.74, 2.74, concreteMat);
  addBox(0.96, 1.74, -0.18, 1.18, 2.66, 2.02, concreteMat);
  addBox(1.18, 1.74, -0.22, 2.50, 2.66, -0.04, darkConcreteMat);
  // Clean open minimalist golden-oak Right-Wing lounge interior (NO furniture!)
  addBox(1.18, 1.742, -0.02, 2.46, 1.78, 2.08, interiorWoodMat, false, true);
  addBox(1.182, 1.78, -0.02, 1.26, 2.62, 1.98, interiorWallMat, false, true);
  addBox(1.18, 1.78, -0.04, 2.46, 2.62, 0.08, interiorWallMat, false, true);
  addBox(1.18, 2.58, -0.02, 2.48, 2.66, 2.12, interiorWallMat, false, false);
  // Vertical acoustic oak slats along back wall of right wing
  addAcousticSlatsZ(1.36, 2.34, 1.79, 2.56, 0.082, 12);
  for (const [lx, lz] of [[1.62, 1.05], [2.14, 1.05]]) {
    const dl = new THREE.Mesh(track(new THREE.CylinderGeometry(0.050, 0.050, 0.018, 10)), downlightMat);
    dl.position.set(lx, 2.576, lz);
    group.add(dl);
  }
  // Operable multi-track sliding glass balcony doors on front (+Z) & river-side (+X)!
  addSlidingCurtainWallZ(1.18, 2.44, 1.74, 2.64, 2.02, 2, { mullionW: 0.028, doorBay: 0, doorSlide: 0.14 });
  addSlidingCurtainWallX(-0.04, 2.02, 1.74, 2.64, 2.44, 2, { mullionW: 0.028 });
  addBalconyRailing(
    [
      [1.04, 2.06],
      [1.04, 2.70],
      [2.50, 2.70],
      [2.50, 2.06],
    ],
    1.74,
    0.34
  );
  addBox(0.94, 2.64, -0.26, 2.66, 2.75, 2.52, steelMat);
  addGreenRoofTray(0.96, -0.24, 2.58, 2.38, 2.74, 2.98, 0.14, 1.1);

  // =========================================================================
  // 6. TOP PENTHOUSE CLERESTORY PAVILION + SLIDING TERRACE DOOR + THIRD GREEN ROOF
  // =========================================================================
  addBox(-0.05, 2.80, -2.28, 1.88, 3.42, -1.68, steelMat);
  addBox(-0.05, 2.80, -1.68, 0.35, 3.42, -0.42, steelMat);
  addBox(0.32, 2.802, -1.68, 1.86, 2.84, -0.42, interiorWoodMat, false, true);
  addBox(0.32, 2.84, -1.68, 1.86, 3.40, -1.56, interiorWallMat, false, true);
  addBox(0.32, 2.84, -1.56, 0.42, 3.40, -0.44, interiorWallMat, false, true);
  addBox(0.32, 3.35, -1.68, 1.86, 3.42, -0.42, interiorWallMat, false, false);
  addSlidingCurtainWallZ(0.35, 1.86, 2.80, 3.42, -0.44, 3, { mullionW: 0.032, doorBay: 1, doorSlide: -0.08 });
  addSlidingCurtainWallX(-1.68, -0.44, 2.80, 3.42, 1.86, 2, { mullionW: 0.032 });
  addGreenRoofTray(-0.28, -2.54, 2.18, -0.18, 3.42, 3.70, 0.15, 1.25);
  addGreenRoofTray(1.52, -1.78, 2.52, -0.24, 2.98, 3.24, 0.12, 0.8);

  // =========================================================================
  // 7. FINE VELVETY GREEN ROOF MEADOWS + 3D SCULPTED VEINED BOTANICAL IVY DRAPES!
  // =========================================================================
  const rng = mulberry32(44091);
  const foliageGeo = track(createCrossedLeafGeo(0.115));
  const foliageMat = track(
    new THREE.MeshLambertMaterial({
      color: 0xffffff,
      map: textures.leafCluster,
      alphaTest: 0.30,
      alphaToCoverage: true,
      side: THREE.FrontSide,
    })
  );

  const tuftMatrices: THREE.Matrix4[] = [];
  const tuftColors: THREE.Color[] = [];
  const dummy = new THREE.Object3D();

  // Dense fine low-pile sedum, moss & meadow herbs filling every concrete parapet roof bed
  for (const bed of greenBeds) {
    const area = (bed.x1 - bed.x0) * (bed.z1 - bed.z0);
    const count = Math.round(area * 165 * bed.density);
    for (let i = 0; i < count; i++) {
      const gx = bed.x0 + rng() * (bed.x1 - bed.x0);
      const gz = bed.z0 + rng() * (bed.z1 - bed.z0);
      const edgeDist = Math.min(gx - bed.x0, bed.x1 - gx, gz - bed.z0, bed.z1 - gz);
      const isAccent = rng() < 0.10;
      const sc = isAccent ? 0.95 + rng() * 0.65 : 0.52 + rng() * 0.45;
      const yOff = isAccent ? 0.052 : 0.020 + Math.min(0.026, edgeDist * 0.05);
      dummy.position.set(gx, bed.y + yOff, gz);
      dummy.rotation.set((rng() - 0.5) * 0.32, rng() * Math.PI * 2, (rng() - 0.5) * 0.32);
      dummy.scale.set(sc * 1.15, sc * (isAccent ? 1.08 : 0.54), sc * 1.15);
      dummy.updateMatrix();
      tuftMatrices.push(dummy.matrix.clone());

      // Natural architectural sedum green-roof palette (#57642c olive-sage + subtle herbal highlights)
      const h = 0.20 + rng() * 0.058;
      const s = 0.34 + rng() * 0.18;
      const l = (isAccent ? 0.24 : 0.185) + rng() * 0.11;
      tuftColors.push(new THREE.Color().setHSL(h, s, l));
    }
  }
  // Small moss/grass tufts tucked organically along the sides of the floating concrete garden steps
  for (const st of stepPositions) {
    for (const side of [-1, 1]) {
      dummy.position.set(st.sx + side * (st.sw * 0.52 + rng() * 0.08), st.sy - 0.05, st.sz + (rng() - 0.5) * 0.10);
      dummy.rotation.set(0, rng() * Math.PI * 2, 0);
      const sc = 0.56 + rng() * 0.38;
      dummy.scale.set(sc, sc * 0.68, sc);
      dummy.updateMatrix();
      tuftMatrices.push(dummy.matrix.clone());
      tuftColors.push(new THREE.Color().setHSL(0.22 + rng() * 0.04, 0.42, 0.20 + rng() * 0.07));
    }
  }

  const greenRoofInst = new THREE.InstancedMesh(foliageGeo, foliageMat, tuftMatrices.length);
  greenRoofInst.name = 'modernGreenRoofFoliage';
  greenRoofInst.castShadow = true;
  greenRoofInst.receiveShadow = true;
  for (let i = 0; i < tuftMatrices.length; i++) {
    greenRoofInst.setMatrixAt(i, tuftMatrices[i]);
    greenRoofInst.setColorAt(i, tuftColors[i]);
  }
  greenRoofInst.instanceMatrix.needsUpdate = true;
  if (greenRoofInst.instanceColor) greenRoofInst.instanceColor.needsUpdate = true;
  group.add(greenRoofInst);

  // REAL 3D sculpted veined botanical ivy cascades spilling over the concrete parapets & planter box!
  const modernIvy = buildCastleBotanicalIvy(
    [
      // Curtain A: Lush cascade draping over Level-2 front-right green roof parapet
      { x0: -0.08, yTop: 2.86, yBot: 1.84, z0: 1.22, nx: 0, nz: 1, spreadX: 1.48, spreadZ: 0.06, stems: 14, spillTop: true },
      // Curtain B: Lush cascade spilling out of the Level-2 concrete planter box onto lower glazing
      { x0: -0.66, yTop: 1.80, yBot: 1.06, z0: 1.20, nx: 0, nz: 1, spreadX: 1.48, spreadZ: 0.05, stems: 12, spillTop: true },
      // Curtain C: Trailing vines spilling over the inner cheek wall of the Right Wing green roof
      { x0: 0.94, yTop: 2.98, yBot: 2.22, z0: 0.85, nx: -1, nz: 0, spreadX: 0.05, spreadZ: 1.35, stems: 10, spillTop: true },
    ],
    track,
    55201
  );
  modernIvy.name = 'modernBuildingBotanicalIvy';
  group.add(modernIvy);
  waterExcl.add(modernIvy);

  // =========================================================================
  // 8. WARM ARCHITECTURAL INTERIOR PRACTICAL LIGHTS
  // =========================================================================
  const livingLight = new THREE.PointLight(0xffa44c, 0.55, 4.2, 2.0);
  livingLight.position.set(-1.15, 2.18, -0.35);
  group.add(livingLight);

  const rightWingLight = new THREE.PointLight(0xffa852, 0.52, 3.8, 2.0);
  rightWingLight.position.set(1.82, 2.28, 1.15);
  group.add(rightWingLight);

  const foyerLight = new THREE.PointLight(0xff9e44, 0.30, 3.2, 2.0);
  foyerLight.position.set(0.76, 1.12, 0.45);
  group.add(foyerLight);

  scene.add(group);
  group.updateMatrixWorld(true);
  mergeStaticGroupByMaterial(group, track, waterExcl);

  const mistWorld = new THREE.Vector3(-1.12, -0.20, 1.32).applyMatrix4(group.matrixWorld);
  particles.addMist(mistWorld.x, mistWorld.y, mistWorld.z, 0.20, 5, 0.08, 0.14);

  let nightAmt = 0;

  return {
    group,
    setNight: (nightE: number) => {
      nightAmt = nightE;
      interiorWoodMat.emissiveIntensity = 0.72 + nightE * 1.45;
      interiorWallMat.emissiveIntensity = 0.78 + nightE * 1.35;
      lowerInteriorMat.emissiveIntensity = 0.18 + nightE * 0.72;
      downlightMat.emissiveIntensity = 2.1 + nightE * 3.0;
      livingLight.intensity = 0.55 + nightE * 3.8;
      livingLight.distance = 4.2 + nightE * 3.2;
      rightWingLight.intensity = 0.52 + nightE * 3.4;
      rightWingLight.distance = 3.8 + nightE * 2.8;
      foyerLight.intensity = 0.30 + nightE * 2.6;
      foyerLight.distance = 3.2 + nightE * 2.4;
    },
    update: (time: number, _dt: number) => {
      const breathe = 1.0 + Math.sin(time * 1.6) * 0.015;
      livingLight.intensity = (0.55 + nightAmt * 3.8) * breathe;
      rightWingLight.intensity = (0.52 + nightAmt * 3.4) * breathe;
    },
  };
}
