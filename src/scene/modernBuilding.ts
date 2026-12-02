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
import { applyTriplanarPBR, createFracturedRockGeo } from './triplanarPBR';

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
 * Generates silky-smooth fair-faced architectural cast concrete PBR maps matched to reference_modern.jpg:
 *   - Albedo: pale warm alabaster/limestone architectural concrete (#d8d4cb .. #e6e2da) with soft silky
 *     mineral clouding, whisper-faint formwork panel seams & delicate subtle tie-rod dimples (ZERO harsh grit!)
 *   - NormalMap: gentle low-amplitude tangent-space relief so concrete reads smooth, architectural & clean.
 *   - RoughnessMap: soft satin-matte architectural cast finish (0.72..0.82).
 */
function createBoardConcreteTextures(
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

  // Broad architectural cast-in-place panel courses (4 large smooth panels, NOT busy wood planks!)
  const panelCount = 4;
  const panelH = size / panelCount;

  for (let y = 0; y < size; y++) {
    const panelIdx = Math.floor(y / panelH);
    const localY = (y % panelH) / panelH;
    const seamDist = Math.min(localY, 1 - localY);
    const hSeam = 1.0 - smoothstep(0.0, 0.012, seamDist);
    const panelHash = (((Math.sin(panelIdx * 12.9898 + 4.1) * 43758.5453) % 1) + 1) % 1;
    const panelShift = (panelIdx % 2) * 0.5;

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const au = u * Math.PI * 2;
      const av = v * Math.PI * 2;
      const cu = Math.cos(au), su = Math.sin(au);
      const cv = Math.cos(av), sv = Math.sin(av);

      // Soft silky troweled architectural concrete clouding (low contrast, painterly mineral blend)
      const macro = fbm2D(cu * 1.2 + cv * 0.6 + 3.1, su * 1.2 + sv * 0.6 - 1.9, 3, 41);
      const mid = fbm2D(cu * 3.2 - sv * 1.6 + 7.2, su * 3.2 + cv * 1.6 + 2.4, 3, 73);
      const fine = fbm2D(cu * 11.0 + cv * 5.0, su * 11.0 + sv * 5.0, 2, 109);
      const rainWash = fbm2D(cu * 5.5 + 1.3, sv * 0.9 + 5.7, 2, 137);

      // Whisper-subtle vertical panel joint
      const buttPhase = ((u * 2.0 + panelShift) % 1.0 + 1.0) % 1.0;
      const vSeam = 1.0 - smoothstep(0.0, 0.006, Math.min(buttPhase, 1.0 - buttPhase));

      // Delicate subtle architectural tie-rod dimples (small & understated)
      const tieU = (((u * 2.0 + (panelIdx % 2) * 0.5 + 0.25) % 1.0) + 1.0) % 1.0 - 0.5;
      const tieV = localY - 0.5;
      const tieR = Math.hypot(tieU * 2.0, tieV * 0.95);
      const tieHole = 1.0 - smoothstep(0.010, 0.024, tieR);

      const seamMask = Math.max(hSeam, vSeam * 0.65);
      // Smooth architectural fair-faced warm-grey concrete (#c9c4bb .. #dbd6ce) with rich velvety midtones!
      let shade = 0.77 + (macro - 0.5) * 0.12 + (mid - 0.5) * 0.05 + (fine - 0.5) * 0.025;
      shade += (panelHash - 0.5) * 0.024;
      shade -= (rainWash - 0.5) * 0.036;
      shade -= seamMask * 0.055;
      shade -= tieHole * 0.10;

      const warmShift = (macro - 0.5) * 0.025;
      const r = Math.max(0, Math.min(255, Math.round(shade * (244 + warmShift * 26))));
      const g = Math.max(0, Math.min(255, Math.round(shade * (238 + warmShift * 14))));
      const b = Math.max(0, Math.min(255, Math.round(shade * (226 - warmShift * 16))));

      const hVal = 0.56 + (mid - 0.5) * 0.06 + (fine - 0.5) * 0.04 - seamMask * 0.16 - tieHole * 0.22;
      heights[y * size + x] = Math.max(0, Math.min(1, hVal));

      const rough = Math.max(
        0,
        Math.min(255, Math.round((0.74 + (macro - 0.5) * 0.08 + (fine - 0.5) * 0.05 + seamMask * 0.08) * 255))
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
  const normCanvas = heightToNormalCanvas(heights, size, 1.35);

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
    const coveGlow = 0.78 + 0.22 * Math.pow(v, 1.3) - (1.0 - smoothstep(0.0, 0.12, v)) * 0.10;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const micro = fbm2D(x * 0.09 + 2.3, y * 0.09 + 1.1, 3, 503);
      // Very gentle architectural wall-wash scallop from recessed ceiling downlights
      const wash = 0.94 + 0.07 * Math.cos((u * 3.0) * Math.PI * 2) * Math.pow(v, 1.5);
      const t = coveGlow * wash + (micro - 0.5) * 0.045;
      const idx = (y * S + x) * 4;
      // Soft, warm creamy linen / sunlit travertine plaster (cozy & warm — never harsh yellow or orange!)
      img.data[idx] = Math.max(0, Math.min(255, Math.round(t * 250)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.round(t * 237)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.round(t * 216)));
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
  _particles: ParticleField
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
      color: 0xd0cbc2,
      map: concTex.map,
      normalMap: concTex.normalMap,
      normalScale: new THREE.Vector2(0.30, 0.30),
      roughnessMap: concTex.roughnessMap,
      roughness: 0.90,
      metalness: 0.02,
      envMapIntensity: 0.46,
    })
  );

  // Softly shaded architectural concrete for lower foundation piers, diagonal struts & culvert arch
  const darkConcreteMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xa29c92,
      map: concTex.map,
      normalMap: concTex.normalMap,
      normalScale: new THREE.Vector2(0.36, 0.36),
      roughnessMap: concTex.roughnessMap,
      roughness: 0.92,
      metalness: 0.02,
      envMapIntensity: 0.38,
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

  // Natural warm European oak plank flooring (soft organic warmth — zero orange neon cast!)
  const interiorWoodMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xebd3b0,
      map: oakTex.map,
      normalMap: oakTex.normalMap,
      normalScale: new THREE.Vector2(0.46, 0.46),
      roughnessMap: oakTex.roughnessMap,
      roughness: 0.64,
      emissive: new THREE.Color(0xd8b88c),
      emissiveMap: oakTex.map,
      emissiveIntensity: 0.36,
      metalness: 0.04,
      envMapIntensity: 0.36,
    })
  );

  // Soft, warm creamy linen / sunlit alabaster plaster walls (cozy & inviting — zero harsh yellow/orange!)
  const wallTex = createInteriorWallTexture(track);
  const interiorWallMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xf7eee0,
      map: wallTex,
      emissive: new THREE.Color(0xf3dfc2),
      emissiveMap: wallTex,
      emissiveIntensity: 0.44,
      roughness: 0.86,
      metalness: 0.02,
    })
  );

  // Shaded architectural studio ground-floor interior (cool-warm limestone gallery plaster)
  const lowerInteriorMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x7a736a,
      map: wallTex,
      emissive: new THREE.Color(0xb8aa96),
      emissiveMap: wallTex,
      emissiveIntensity: 0.12,
      roughness: 0.86,
      metalness: 0.03,
    })
  );

  // Recessed warm-white 2900K architectural ceiling downlight discs & linear cove LED strips
  const downlightMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xfff6e8,
      emissive: new THREE.Color(0xffe2be),
      emissiveIntensity: 1.55,
      roughness: 0.24,
    })
  );

  // Architectural tinted reflective glazing (clear view into clean minimalist interiors + crisp sky reflection!)
  const glassMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0x18262e,
      roughness: 0.08,
      metalness: 0.08,
      transparent: true,
      opacity: 0.22,
      reflectivity: 0.88,
      envMapIntensity: 1.35,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );

  // Smoked architectural laminated glass balcony balustrades (refined satin reflection — zero harsh point-light glare orbs!)
  const balconyGlassMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0x3b4d56,
      roughness: 0.18,
      metalness: 0.08,
      transparent: true,
      opacity: 0.28,
      reflectivity: 0.72,
      envMapIntensity: 1.15,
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

  /**
   * Architectural flush oiled-walnut interior passage door mounted on a Z = const wall face (facing `dirZ` = +1 or -1).
   * Features dark anodized shadow-gap jambs/header, recessed walnut leaf with crisp relief panel stiles,
   * slim brushed-brass escutcheon & lever handle, and ZERO coplanar face overlaps!
   */
  const addInteriorDoorZ = (
    xCenter: number,
    floorY: number,
    zFace: number,
    doorW: number,
    doorH: number,
    dirZ: 1 | -1 = 1
  ) => {
    const jW = 0.028; // dark steel jamb width
    const jD = 0.026; // projection proud of wall
    const hw = doorW * 0.5;
    const zNear = zFace + dirZ * 0.002;
    const zJambFar = zFace + dirZ * (0.002 + jD);
    const z0J = Math.min(zNear, zJambFar);
    const z1J = Math.max(zNear, zJambFar);
    // Left & right vertical dark anodized door jambs + top header (clean 2mm separation at corners!)
    addBox(xCenter - hw - jW, floorY, z0J, xCenter - hw, floorY + doorH, z1J, steelMat, false, true);
    addBox(xCenter + hw, floorY, z0J, xCenter + hw + jW, floorY + doorH, z1J, steelMat, false, true);
    addBox(xCenter - hw - jW, floorY + doorH + 0.002, z0J, xCenter + hw + jW, floorY + doorH + jW, z1J, steelMat, false, true);
    // Recessed solid oiled-walnut door leaf (clean 4mm shadow gap inside jambs!)
    const l0 = Math.min(zFace + dirZ * 0.003, zFace + dirZ * 0.021);
    const l1 = Math.max(zFace + dirZ * 0.003, zFace + dirZ * 0.021);
    const lx0 = xCenter - hw + 0.004;
    const lx1 = xCenter + hw - 0.004;
    addBox(lx0, floorY + 0.003, l0, lx1, floorY + doorH - 0.004, l1, walnutDoorMat, false, true);
    // Subtle vertical architectural batten stiles on walnut door leaf (depth +6mm proud of leaf -> zero coplanar!)
    const b0 = Math.min(zFace + dirZ * 0.023, zFace + dirZ * 0.029);
    const b1 = Math.max(zFace + dirZ * 0.023, zFace + dirZ * 0.029);
    const insetX = Math.min(0.055, doorW * 0.16);
    addBox(lx0 + insetX, floorY + 0.036, b0, lx1 - insetX, floorY + 0.052, b1, walnutDoorMat, false, true);
    addBox(lx0 + insetX, floorY + doorH - 0.056, b0, lx1 - insetX, floorY + doorH - 0.040, b1, walnutDoorMat, false, true);
    // Brushed-brass architectural escutcheon backplate + lever handle on latch side (+X side of leaf)
    const hY = floorY + doorH * 0.44;
    const hX = lx1 - Math.min(0.065, doorW * 0.18);
    const e0 = Math.min(zFace + dirZ * 0.023, zFace + dirZ * 0.029);
    const e1 = Math.max(zFace + dirZ * 0.023, zFace + dirZ * 0.029);
    addBox(hX - 0.011, hY - 0.042, e0, hX + 0.011, hY + 0.042, e1, brassHardwareMat, false, false);
    const n0 = Math.min(zFace + dirZ * 0.031, zFace + dirZ * 0.045);
    const n1 = Math.max(zFace + dirZ * 0.031, zFace + dirZ * 0.045);
    addBox(hX - 0.006, hY - 0.006, n0, hX + 0.006, hY + 0.006, n1, brassHardwareMat, false, false);
    const lv0 = Math.min(zFace + dirZ * 0.047, zFace + dirZ * 0.057);
    const lv1 = Math.max(zFace + dirZ * 0.047, zFace + dirZ * 0.057);
    addBox(hX - 0.068, hY - 0.007, lv0, hX + 0.010, hY + 0.007, lv1, brassHardwareMat, false, false);
  };

  /**
   * Architectural flush oiled-walnut interior passage door mounted on an X = const wall face (facing `dirX` = +1 or -1).
   */
  const addInteriorDoorX = (
    zCenter: number,
    floorY: number,
    xFace: number,
    doorW: number,
    doorH: number,
    dirX: 1 | -1 = 1
  ) => {
    const jW = 0.028;
    const jD = 0.026;
    const hw = doorW * 0.5;
    const xNear = xFace + dirX * 0.002;
    const xJambFar = xFace + dirX * (0.002 + jD);
    const x0J = Math.min(xNear, xJambFar);
    const x1J = Math.max(xNear, xJambFar);
    addBox(x0J, floorY, zCenter - hw - jW, x1J, floorY + doorH, zCenter - hw, steelMat, false, true);
    addBox(x0J, floorY, zCenter + hw, x1J, floorY + doorH, zCenter + hw + jW, steelMat, false, true);
    addBox(x0J, floorY + doorH + 0.002, zCenter - hw - jW, x1J, floorY + doorH + jW, zCenter + hw + jW, steelMat, false, true);
    const l0 = Math.min(xFace + dirX * 0.003, xFace + dirX * 0.021);
    const l1 = Math.max(xFace + dirX * 0.003, xFace + dirX * 0.021);
    const lz0 = zCenter - hw + 0.004;
    const lz1 = zCenter + hw - 0.004;
    addBox(l0, floorY + 0.003, lz0, l1, floorY + doorH - 0.004, lz1, walnutDoorMat, false, true);
    const b0 = Math.min(xFace + dirX * 0.023, xFace + dirX * 0.029);
    const b1 = Math.max(xFace + dirX * 0.023, xFace + dirX * 0.029);
    const insetZ = Math.min(0.055, doorW * 0.16);
    addBox(b0, floorY + 0.036, lz0 + insetZ, b1, floorY + 0.052, lz1 - insetZ, walnutDoorMat, false, true);
    addBox(b0, floorY + doorH - 0.056, lz0 + insetZ, b1, floorY + doorH - 0.040, lz1 - insetZ, walnutDoorMat, false, true);
    const hY = floorY + doorH * 0.44;
    const hZ = lz1 - Math.min(0.065, doorW * 0.18);
    const e0 = Math.min(xFace + dirX * 0.023, xFace + dirX * 0.029);
    const e1 = Math.max(xFace + dirX * 0.023, xFace + dirX * 0.029);
    addBox(e0, hY - 0.042, hZ - 0.011, e1, hY + 0.042, hZ + 0.011, brassHardwareMat, false, false);
    const n0 = Math.min(xFace + dirX * 0.031, xFace + dirX * 0.045);
    const n1 = Math.max(xFace + dirX * 0.031, xFace + dirX * 0.045);
    addBox(n0, hY - 0.006, hZ - 0.006, n1, hY + 0.006, hZ + 0.006, brassHardwareMat, false, false);
    const lv0 = Math.min(xFace + dirX * 0.047, xFace + dirX * 0.057);
    const lv1 = Math.max(xFace + dirX * 0.047, xFace + dirX * 0.057);
    addBox(lv0, hY - 0.007, hZ - 0.068, lv1, hY + 0.007, hZ + 0.010, brassHardwareMat, false, false);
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
    // Monolithic outer concrete parapet ring + bottom slab with ZERO coplanar overlaps between segments
    addBox(x0, slabBotY, z0, x1, soilY - 0.012, z1, concreteMat);
    addBox(x0, soilY - 0.010, z0, x1, copingTopY, z0 + lipT, concreteMat);
    addBox(x0, soilY - 0.010, z1 - lipT, x1, copingTopY, z1, concreteMat);
    addBox(x0, soilY - 0.010, z0 + lipT + 0.002, x0 + lipT, copingTopY, z1 - lipT - 0.002, concreteMat);
    addBox(x1 - lipT, soilY - 0.010, z0 + lipT + 0.002, x1, copingTopY, z1 - lipT - 0.002, concreteMat);
    // Recessed dark soil bed cleanly inset on all 5 faces (zero coplanar contact with concrete slab or rims!)
    addBox(
      x0 + lipT + 0.005,
      soilY - 0.006,
      z0 + lipT + 0.005,
      x1 - lipT - 0.005,
      soilY + 0.025,
      z1 - lipT - 0.005,
      roofSoilMat,
      false,
      true
    );
    greenBeds.push({
      x0: x0 + lipT + 0.05,
      x1: x1 - lipT - 0.05,
      z0: z0 + lipT + 0.05,
      z1: z1 - lipT - 0.05,
      y: soilY + 0.026,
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
    // Fixed vertical mullions (clean 2mm vertical inset from head/sill tracks -> ZERO coplanar faces!)
    for (let i = 0; i <= bays; i++) {
      const mx = x0 + ((x1 - x0) * i) / bays;
      addBox(mx - mW * 0.5, y0 + 0.040, z - 0.030, mx + mW * 0.5, y1 - 0.044, z + 0.030, steelMat);
    }
    // Operable offset sliding glass patio door leaf on the outer track!
    const bayW = (x1 - x0) / bays;
    if (opts.doorBay !== undefined) {
      const slide = opts.doorSlide ?? 0.0;
      const dx0 = x0 + opts.doorBay * bayW + slide;
      const dx1 = dx0 + bayW;
      const dz = z + 0.026; // distinct outer track -> zero coplanar overlap!
      const sW = 0.026;
      // 4-sided aluminum sliding door sash frame (rails inset 2mm in Z & 2mm in X/Y -> ZERO coplanar overlap!)
      addBox(dx0, y0 + 0.040, dz - 0.015, dx0 + sW, y1 - 0.044, dz + 0.015, steelMat);
      addBox(dx1 - sW, y0 + 0.040, dz - 0.015, dx1, y1 - 0.044, dz + 0.015, steelMat);
      addBox(dx0 + sW + 0.002, y0 + 0.042, dz - 0.012, dx1 - sW - 0.002, y0 + 0.072, dz + 0.012, steelMat);
      addBox(dx0 + sW + 0.002, y1 - 0.074, dz - 0.012, dx1 - sW - 0.002, y1 - 0.046, dz + 0.012, steelMat);
      // Slim vertical brushed-brass architectural pull handles on BOTH exterior & interior sides of sliding door!
      const hMidY = y0 + (y1 - y0) * 0.44;
      const hX = dx0 + sW + 0.024;
      addBox(hX - 0.008, hMidY - 0.14, dz + 0.026, hX + 0.008, hMidY + 0.14, dz + 0.040, brassHardwareMat, false, false);
      addBox(hX - 0.005, hMidY - 0.11, dz + 0.014, hX + 0.005, hMidY - 0.095, dz + 0.024, brassHardwareMat, false, false);
      addBox(hX - 0.005, hMidY + 0.095, dz + 0.014, hX + 0.005, hMidY + 0.11, dz + 0.024, brassHardwareMat, false, false);
      addBox(hX - 0.008, hMidY - 0.14, dz - 0.040, hX + 0.008, hMidY + 0.14, dz - 0.026, brassHardwareMat, false, false);
      addBox(hX - 0.005, hMidY - 0.11, dz - 0.024, hX + 0.005, hMidY - 0.095, dz - 0.014, brassHardwareMat, false, false);
      addBox(hX - 0.005, hMidY + 0.095, dz - 0.024, hX + 0.005, hMidY + 0.11, dz - 0.014, brassHardwareMat, false, false);
      // Door glass pane
      const dg = addBox(dx0 + sW + 0.002, y0 + 0.074, dz - 0.004, dx1 - sW - 0.002, y1 - 0.076, dz + 0.004, glassMat, false, false);
      dg.renderOrder = 3;
    }
    // Fixed glass sheet on inner track
    const gMesh = addBox(x0 + 0.02, y0 + 0.042, z - 0.016, x1 - 0.02, y1 - 0.046, z - 0.004, glassMat, false, false);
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
      addBox(x - 0.030, y0 + 0.040, mz - mW * 0.5, x + 0.030, y1 - 0.044, mz + mW * 0.5, steelMat);
    }
    const bayW = (z1 - z0) / bays;
    if (opts.doorBay !== undefined) {
      const slide = opts.doorSlide ?? 0.0;
      const dz0 = z0 + opts.doorBay * bayW + slide;
      const dz1 = dz0 + bayW;
      const dx = x - 0.026;
      const sW = 0.026;
      addBox(dx - 0.015, y0 + 0.040, dz0, dx + 0.015, y1 - 0.044, dz0 + sW, steelMat);
      addBox(dx - 0.015, y0 + 0.040, dz1 - sW, dx + 0.015, y1 - 0.044, dz1, steelMat);
      addBox(dx - 0.012, y0 + 0.042, dz0 + sW + 0.002, dx + 0.012, y0 + 0.072, dz1 - sW - 0.002, steelMat);
      addBox(dx - 0.012, y1 - 0.074, dz0 + sW + 0.002, dx + 0.012, y1 - 0.046, dz1 - sW - 0.002, steelMat);
      // Slim vertical brushed-brass pull bars on BOTH exterior & interior sides cleanly clear of standoffs
      const hMidY = y0 + (y1 - y0) * 0.44;
      const hZ = dz1 - sW - 0.024;
      addBox(dx - 0.040, hMidY - 0.14, hZ - 0.008, dx - 0.026, hMidY + 0.14, hZ + 0.008, brassHardwareMat, false, false);
      addBox(dx - 0.024, hMidY - 0.11, hZ - 0.005, dx - 0.014, hMidY - 0.095, hZ + 0.005, brassHardwareMat, false, false);
      addBox(dx - 0.024, hMidY + 0.095, hZ - 0.005, dx - 0.014, hMidY + 0.11, hZ + 0.005, brassHardwareMat, false, false);
      addBox(dx + 0.026, hMidY - 0.14, hZ - 0.008, dx + 0.040, hMidY + 0.14, hZ + 0.008, brassHardwareMat, false, false);
      addBox(dx + 0.014, hMidY - 0.11, hZ - 0.005, dx + 0.024, hMidY - 0.095, hZ + 0.005, brassHardwareMat, false, false);
      addBox(dx + 0.014, hMidY + 0.095, hZ - 0.005, dx + 0.024, hMidY + 0.11, hZ + 0.005, brassHardwareMat, false, false);
      const dg = addBox(dx - 0.004, y0 + 0.074, dz0 + sW + 0.002, dx + 0.004, y1 - 0.076, dz1 - sW - 0.002, glassMat, false, false);
      dg.renderOrder = 3;
    }
    const gMesh = addBox(x + 0.004, y0 + 0.042, z0 + 0.02, x + 0.016, y1 - 0.046, z1 - 0.02, glassMat, false, false);
    gMesh.renderOrder = 3;
  };

  // Helper: smoked glass balcony balustrade with slim anodized handrail and concealed floor shoe (zero corner overlap!)
  const addBalconyRailing = (pts: Array<[number, number]>, baseYLocal: number, railH = 0.36) => {
    const postR = 0.015;
    for (let i = 0; i < pts.length; i++) {
      const [px, pz] = pts[i];
      addBox(px - postR, baseYLocal + 0.002, pz - postR, px + postR, baseYLocal + railH, pz + postR, steelMat);
      if (i < pts.length - 1) {
        const [nx, nz] = pts[i + 1];
        const dx = nx - px;
        const dz = nz - pz;
        const len = Math.hypot(dx, dz);
        const spanLen = Math.max(0.02, len - postR * 2 - 0.006);
        const ang = Math.atan2(dx, dz);
        const bar = new THREE.Mesh(track(new THREE.BoxGeometry(0.020, 0.018, spanLen)), steelMat);
        bar.position.set((px + nx) * 0.5, baseYLocal + railH - 0.016, (pz + nz) * 0.5);
        bar.rotation.y = ang;
        bar.castShadow = true;
        group.add(bar);
        const shoe = new THREE.Mesh(track(new THREE.BoxGeometry(0.020, 0.016, spanLen)), steelMat);
        shoe.position.set((px + nx) * 0.5, baseYLocal + 0.014, (pz + nz) * 0.5);
        shoe.rotation.y = ang;
        group.add(shoe);
        const panel = new THREE.Mesh(
          track(new THREE.BoxGeometry(0.010, railH - 0.056, Math.max(0.04, spanLen - 0.008))),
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
  // 2. LOWER-LEFT GROUND FLOOR VOLUME + FOUNDATION PLINTH
  // =========================================================================
  addBox(-1.95, -0.85, -1.45, 0.25, 0.156, 0.84, darkConcreteMat);
  // Thick cantilevered lower-floor concrete floor slab (ends cleanly at x=0.314 before entry landing at 0.320!)
  addBox(-2.12, 0.16, -1.64, 0.314, 0.34, 1.00, concreteMat);
  // Signature thick vertical concrete structural corner pier at front-center corner (-X / +Z)
  addBox(-2.12, 0.342, 0.62, -1.72, 1.376, 1.00, concreteMat);
  addBox(-2.08, -0.75, 0.64, -1.74, 0.150, 0.96, darkConcreteMat);
  // Rear concrete shear walls
  addBox(-2.02, 0.342, -1.60, -1.72, 1.376, -1.32, concreteMat);
  addBox(-1.718, 0.342, -1.58, 0.312, 1.376, -1.36, darkConcreteMat);
  // Clean minimalist lower-floor architectural gallery space (strictly inside curtain walls, ZERO coplanar overlaps!)
  addBox(-1.70, 0.345, -1.35, 0.28, 0.372, 0.72, lowerInteriorMat, false, true);
  addBox(-1.70, 0.376, -1.35, 0.28, 1.318, -1.26, lowerInteriorMat, false, true);
  // Architectural baseboard shadow reveal & recessed ceiling wash strip in lower studio
  addBox(-1.68, 1.322, -1.24, 0.22, 1.366, 0.62, lowerInteriorMat, false, false);
  // Architectural oiled-walnut interior passage doors connecting Ground Studio to rear hall & entry foyer!
  addInteriorDoorZ(-0.56, 0.375, -1.260, 0.44, 0.84, 1);
  addInteriorDoorX(-0.18, 0.375, 0.326, 0.42, 0.84, -1);
  // Lower-floor architectural glazing + operable courtyard sliding glass door (+Z face), cleanly butt-jointed!
  addSlidingCurtainWallX(-1.314, 0.614, 0.342, 1.376, -1.86, 3, { mullionW: 0.034 });
  addSlidingCurtainWallZ(-1.714, 0.28, 0.342, 1.376, 0.80, 3, { mullionW: 0.034, doorBay: 1, doorSlide: -0.14 });

  // Clean recessed dark-concrete cantilevered foundation plinth (zero fake culvert / dry-grass waterfall!)
  const waterExcl = new Set<THREE.Object3D>();

  // =========================================================================
  // 3. MAIN SECOND-FLOOR CANTILEVERED LEFT VOLUME (OPEN OAK INTERIOR + SLIDING PATIO DOORS + GREEN ROOF)
  // =========================================================================
  addBox(-2.34, 1.38, -1.96, 0.618, 1.56, 1.18, concreteMat);
  // Crisp steel corner structural column (strictly between concrete slab 1.56 and fascia 2.48!)
  addBox(-2.22, 1.564, 0.90, -2.02, 2.474, 1.10, steelMat);
  // Exterior architectural fair-faced concrete rear shear wall + right cheek wall sealing Level 2 cleanly from behind!
  addBox(-2.14, 1.564, -1.96, 0.618, 2.474, -1.804, concreteMat);
  addBox(0.444, 1.564, -1.800, 0.618, 2.474, -1.254, darkConcreteMat);
  // Clean open minimalist warm oak interior floor, soft alabaster plaster walls & cove ceiling (ZERO coplanar faces!)
  addBox(-1.990, 1.564, -1.794, 0.436, 1.592, 0.850, interiorWoodMat, false, true);
  addBox(-1.990, 1.596, -1.794, 0.314, 2.416, -1.66, interiorWallMat, false, true);
  addBox(0.320, 1.596, -1.656, 0.436, 2.416, 0.72, interiorWallMat, false, true);
  addBox(-1.990, 2.420, -1.794, 0.436, 2.468, 0.850, interiorWallMat, false, false);
  // Architectural vertical acoustic oak slat accent panel along rear feature wall + interior passage doors!
  addAcousticSlatsZ(-1.82, -0.58, 1.602, 2.410, -1.654, 16);
  // Flush walnut rear gallery door (+Z) & stairwell hallway door (-X) connecting Level-2 to the central core!
  addInteriorDoorZ(-0.14, 1.595, -1.660, 0.44, 0.75, 1);
  addInteriorDoorX(-0.24, 1.595, 0.320, 0.46, 0.75, -1);
  // Subtle slim interior steel structural post inside room for architectural depth
  addBox(-0.62, 1.596, -0.58, -0.54, 2.416, -0.50, steelMat);
  // Warm architectural recessed ceiling downlights + linear cove wash bar
  for (const [lx, lz] of [[-1.55, -0.95], [-0.55, -0.95], [-1.55, 0.16], [-0.55, 0.16]]) {
    const dl = new THREE.Mesh(track(new THREE.CylinderGeometry(0.052, 0.052, 0.018, 10)), downlightMat);
    dl.position.set(lx, 2.410, lz);
    group.add(dl);
  }
  addBox(-1.94, 2.404, -1.63, 0.26, 2.416, -1.58, downlightMat, false, false);

  // Operable multi-track sliding glass patio doors opening onto wrap-around Level-2 balcony (clean corner butt joint!)
  addSlidingCurtainWallX(-1.74, 0.850, 1.562, 2.476, -2.04, 3, { mullionW: 0.030, doorBay: 1, doorSlide: -0.14 });
  addSlidingCurtainWallZ(-1.990, 0.34, 1.562, 2.476, 0.90, 3, { mullionW: 0.030, doorBay: 0, doorSlide: 0.12 });

  // Wrap-around cantilevered smoked-glass balustrade
  addBalconyRailing(
    [
      [-2.30, -1.86],
      [-2.30, 1.14],
      [-1.58, 1.14],
    ],
    1.562,
    0.36
  );
  // Concrete planter box ledge along front-right edge of level 2 (cleanly clear of curtain wall track at z=0.944!)
  addBox(-1.56, 1.566, 0.952, 0.25, 1.76, 1.178, concreteMat);
  addBox(-1.50, 1.70, 0.986, 0.18, 1.78, 1.14, roofSoilMat, false, true);
  // Dark anodized fascia band cleanly below Level-2 green-roof tray (zero coplanar face overlap!)
  addBox(-2.36, 2.48, -2.00, 0.62, 2.58, 1.22, steelMat);
  // Level-2 green-roof parapet tray cleanly seated at y = 2.582..2.84 (strictly below penthouse floor at 2.865!)
  addGreenRoofTray(-2.34, -1.98, 0.60, 1.20, 2.582, 2.84, 0.15, 1.15);

  // =========================================================================
  // 4. CENTRAL RECESSED ENTRY CORE + GROUNDED REAR STAIR TOWER + PIVOT FRONT DOOR
  // =========================================================================
  // Monolithic ground-to-penthouse architectural concrete stair/service core supporting the penthouse & right wing!
  //   Lower base grounded deep into hillside (split cleanly under Level-2 slab at x=0.62 -> ZERO coplanar faces!)
  addBox(0.320, -0.85, -1.96, 0.618, 1.376, -0.886, darkConcreteMat);
  addBox(0.624, -0.85, -1.96, 1.62, 1.556, -0.886, darkConcreteMat);
  addBox(1.284, -0.85, -0.880, 1.62, 1.556, -0.264, darkConcreteMat);
  //   Upper concrete core shaft rising cleanly from Level-2 up to the Penthouse plinth (y = 1.560..2.838)
  addBox(0.624, 1.560, -1.96, 1.62, 2.838, -0.264, darkConcreteMat);
  // Front dark anodized stairwell core tucked cleanly between Level-2 (x<=0.62) & Right-Wing (x>=0.94, y<=2.64)
  addBox(0.624, 1.482, -0.258, 0.936, 2.636, 0.98, steelMat);
  // Entry concrete threshold landing slab (cleanly outside lower slab x=0.314 & rear core z=-0.886!) + +X cheek wall
  addBox(0.320, 0.166, -0.882, 1.28, 0.30, 1.22, concreteMat);
  addBox(1.204, 0.304, -0.880, 1.28, 1.556, 0.880, darkConcreteMat);
  // Soft warm alabaster recessed entry foyer walls & ceiling (cleanly inset from entry portal frame & exterior walls)
  addBox(0.326, 0.304, -0.878, 1.196, 1.394, -0.72, interiorWallMat, false, true);
  addBox(0.326, 0.304, -0.716, 0.376, 1.394, 0.88, interiorWallMat, false, true);
  addBox(1.124, 0.304, -0.716, 1.196, 1.394, 0.88, interiorWallMat, false, true);
  addBox(0.340, 1.400, -0.82, 1.196, 1.472, 0.790, interiorWallMat, false, false);
  // Sleek cantilevered interior timber staircase treads visible inside central foyer core!
  for (let st = 0; st < 6; st++) {
    const ty = 0.46 + st * 0.18;
    const tz = -0.68 + st * 0.14;
    addBox(0.45, ty, tz, 0.86, ty + 0.036, tz + 0.11, walnutDoorMat);
  }
  // GRAND ARCHITECTURAL SLATTED-WALNUT PIVOT MAIN ENTRY DOOR + FULL-HEIGHT GLAZED SIDELIGHT!
  {
    const doorZ = 0.84;
    // Heavy dark anodized architectural entry portal frame (clean non-overlapping jambs & header)
    addBox(0.38, 0.304, doorZ - 0.045, 0.43, 1.386, doorZ + 0.045, steelMat);
    addBox(1.07, 0.304, doorZ - 0.045, 1.12, 1.386, doorZ + 0.045, steelMat);
    addBox(0.38, 1.392, doorZ - 0.045, 1.12, 1.442, doorZ + 0.045, steelMat);
    addBox(0.84, 0.326, doorZ - 0.036, 0.88, 1.386, doorZ + 0.036, steelMat); // mullion dividing door & sidelight
    // Recessed brushed-steel threshold strip
    addBox(0.434, 0.304, doorZ - 0.04, 1.066, 0.322, doorZ + 0.04, steelMat);
    // Solid oiled-walnut architectural pivot door slab (x = 0.435..0.835) with vertical batten grooves!
    addBox(0.435, 0.326, doorZ - 0.022, 0.835, 1.384, doorZ + 0.016, walnutDoorMat);
    for (let sl = 0; sl < 5; sl++) {
      const slX = 0.47 + sl * 0.072;
      addBox(slX, 0.332, doorZ + 0.019, slX + 0.052, 1.378, doorZ + 0.031, walnutDoorMat);
    }
    // Tall signature brushed-brass architectural vertical pull handle cleanly clear of standoffs
    addBox(0.765, 0.56, doorZ + 0.048, 0.785, 1.12, doorZ + 0.066, brassHardwareMat, false, false);
    addBox(0.769, 0.62, doorZ + 0.033, 0.781, 0.642, doorZ + 0.046, brassHardwareMat, false, false);
    addBox(0.769, 1.04, doorZ + 0.033, 0.781, 1.062, doorZ + 0.046, brassHardwareMat, false, false);
    // Adjacent full-height glazed entry sidelight (x = 0.884..1.066) letting warm foyer light pour out!
    const sideGlass = addBox(0.884, 0.326, doorZ - 0.005, 1.066, 1.384, doorZ + 0.005, glassMat, false, false);
    sideGlass.renderOrder = 3;
    // Recessed overhead entry soffit downlight + exterior architectural wall sconce beside door
    const entryLamp = new THREE.Mesh(track(new THREE.CylinderGeometry(0.045, 0.045, 0.02, 10)), downlightMat);
    entryLamp.position.set(0.74, 1.39, 0.98);
    group.add(entryLamp);
    addBox(1.13, 0.966, 0.86, 1.175, 1.12, 0.91, steelMat);
    addBox(1.135, 0.94, 0.865, 1.17, 0.962, 0.905, downlightMat, false, false);
  }

  // Single crisp cantilevered concrete entry step right below the front door threshold landing
  // (transitions directly into the scattered natural limestone stepping stones leading to the stone bridge!)
  group.updateMatrixWorld(true);
  const stepPositions: Array<{ sx: number; sy: number; sz: number; sw: number }> = [];
  {
    const sx = 0.72;
    const sz = 1.38;
    const sw = 0.96;
    const wp = new THREE.Vector3(sx, 0, sz).applyMatrix4(group.matrixWorld);
    const groundLocalY = getTerrainHeight(wp.x, wp.z) - baseY;
    const sy = Math.max(groundLocalY + 0.085, 0.16);
    stepPositions.push({ sx, sy, sz, sw });
    addBox(sx - sw * 0.5, sy - 0.075, sz - 0.125, sx + sw * 0.5, sy, sz + 0.125, concreteMat);
    addBox(sx - sw * 0.44, sy - 0.22, sz - 0.09, sx + sw * 0.44, sy - 0.079, sz + 0.06, darkConcreteMat);
    // Warm recessed under-step architectural LED accent strip
    addBox(sx - sw * 0.38, sy - 0.092, sz + 0.065, sx + sw * 0.38, sy - 0.079, sz + 0.090, downlightMat, false, false);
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
  addBox(0.96, 1.744, -0.18, 1.18, 2.634, 2.02, concreteMat);
  addBox(1.184, 1.744, -0.22, 2.50, 2.634, -0.04, darkConcreteMat);
  // Clean open minimalist warm-oak Right-Wing lounge interior (strictly inside curtain walls, ZERO coplanar faces!)
  addBox(1.186, 1.744, -0.034, 2.390, 1.772, 1.970, interiorWoodMat, false, true);
  addBox(1.186, 1.776, 0.084, 1.26, 2.576, 1.964, interiorWallMat, false, true);
  addBox(1.186, 1.776, -0.034, 2.390, 2.576, 0.080, interiorWallMat, false, true);
  addBox(1.186, 2.580, -0.034, 2.390, 2.628, 1.970, interiorWallMat, false, false);
  // Vertical acoustic oak slats along back wall of right wing + stairwell passage door on left wall (+X)!
  addAcousticSlatsZ(1.36, 2.34, 1.782, 2.564, 0.086, 12);
  addInteriorDoorX(1.04, 1.775, 1.260, 0.46, 0.74, 1);
  for (const [lx, lz] of [[1.62, 1.05], [2.14, 1.05]]) {
    const dl = new THREE.Mesh(track(new THREE.CylinderGeometry(0.050, 0.050, 0.018, 10)), downlightMat);
    dl.position.set(lx, 2.570, lz);
    group.add(dl);
  }
  // Operable multi-track sliding glass balcony doors on front (+Z) & river-side (+X) — clean butt joint at corner!
  addSlidingCurtainWallZ(1.186, 2.390, 1.742, 2.636, 2.02, 2, { mullionW: 0.028, doorBay: 0, doorSlide: 0.14 });
  addSlidingCurtainWallX(-0.034, 1.970, 1.742, 2.636, 2.44, 2, { mullionW: 0.028 });
  addBalconyRailing(
    [
      [1.04, 2.06],
      [1.04, 2.70],
      [2.50, 2.70],
      [2.50, 2.06],
    ],
    1.742,
    0.34
  );
  addBox(0.94, 2.64, -0.26, 2.66, 2.748, 2.52, steelMat);
  addGreenRoofTray(0.96, -0.24, 2.58, 2.38, 2.752, 2.98, 0.14, 1.1);

  // =========================================================================
  // 6. TOP PENTHOUSE CLERESTORY PAVILION + SLIDING TERRACE DOOR + THIRD GREEN ROOF
  //    Bears 100% squarely on Level-2 + grounded Concrete Core Tower (ZERO floating overhangs or detached trays!)
  // =========================================================================
  // Raised dark-anodized plinth base flush with rear concrete shear walls (z = -1.96, x = -0.05..1.62)
  addBox(-0.05, 2.842, -1.96, 1.62, 2.865, -0.38, steelMat);
  // Exterior structural rear & left dark steel walls starting cleanly above plinth (2.869..3.436)
  addBox(-0.05, 2.869, -1.96, 1.62, 3.436, -1.562, steelMat);
  addBox(-0.05, 2.869, -1.556, 0.340, 3.436, -0.40, steelMat);
  // Warm oak penthouse floor strictly inside curtain walls & above plinth (ZERO coplanar overlap!)
  addBox(0.346, 2.872, -1.552, 1.530, 2.898, -0.490, interiorWoodMat, false, true);
  // Interior soft alabaster plaster walls & ceiling cleanly separated from exterior steel & curtain wall tracks
  addBox(0.346, 2.902, -1.552, 1.530, 3.376, -1.44, interiorWallMat, false, true);
  addBox(0.346, 2.902, -1.436, 0.430, 3.376, -0.490, interiorWallMat, false, true);
  addBox(0.346, 3.380, -1.552, 1.530, 3.428, -0.490, interiorWallMat, false, false);
  // Flush walnut penthouse access door connecting directly to the stair core!
  addInteriorDoorZ(0.96, 2.901, -1.440, 0.36, 0.43, 1);
  // Operable sliding glass terrace doors — clean corner butt joint at (1.58, -0.44)
  addSlidingCurtainWallZ(0.346, 1.530, 2.869, 3.436, -0.44, 3, { mullionW: 0.032, doorBay: 1, doorSlide: -0.14 });
  addSlidingCurtainWallX(-1.552, -0.490, 2.869, 3.436, 1.58, 2, { mullionW: 0.032 });
  // Top penthouse green roof tray seated cleanly above walls at y = 3.442..3.72 with balanced architectural eaves
  addGreenRoofTray(-0.26, -2.16, 1.84, -0.18, 3.442, 3.72, 0.15, 1.25);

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
  // 8. DIRECTIONAL DOWNWARD ARCHITECTURAL SPOTLIGHTS (SOFT WARM POOLS, ZERO GLASS GLARE ORBS!)
  // =========================================================================
  const addArchDownSpot = (
    px: number,
    py: number,
    pz: number,
    tx: number,
    ty: number,
    tz: number,
    color: number,
    baseInt: number,
    dist: number,
    angle: number
  ): THREE.SpotLight => {
    const sp = new THREE.SpotLight(color, baseInt, dist, angle, 0.94, 1.7);
    sp.position.set(px, py, pz);
    sp.target.position.set(tx, ty, tz);
    group.add(sp);
    group.add(sp.target);
    return sp;
  };

  // Level-2 recessed ceiling wash aimed softly down onto the oak lounge & wrap-around terrace (2900K soft warm white!)
  const livingLight = addArchDownSpot(-0.98, 2.38, -0.25, -0.98, 1.52, 0.25, 0xffe4c4, 0.32, 4.6, 1.12);
  // Right-wing ceiling wash aimed down onto oak floor & balcony deck (never blasting sideways into balustrade glass!)
  const rightWingLight = addArchDownSpot(1.80, 2.54, 1.10, 1.80, 1.70, 1.72, 0xffe6c8, 0.30, 4.2, 1.05);
  // Entry soffit architectural downlight aimed gently down across the walnut pivot door & single concrete step
  const foyerLight = addArchDownSpot(0.76, 1.38, 1.06, 0.76, 0.05, 1.65, 0xffe0bc, 0.24, 4.2, 0.96);

  scene.add(group);
  group.updateMatrixWorld(true);
  mergeStaticGroupByMaterial(group, track, waterExcl);

  // =========================================================================
  // 8b. SCULPTED NATURAL STEPPING STONES & MOSS PEBBLES LEADING TO STONE BRIDGE
  // =========================================================================
  {
    const stoneWalkMat = applyTriplanarPBR(
      track(
        new THREE.MeshStandardMaterial({
          color: 0xa8a193,
          roughness: 0.88,
          metalness: 0.02,
          envMapIntensity: 0.34,
        })
      ),
      {
        procMode: 'rock',
        scale: 2.2,
        bumpStrength: 0.88,
        pbrNormalScale: 0.90,
        pbrGain: 1.08,
        topMoss: 0.16,
        mossSlope: 0.72,
        microGrain: 0.34,
        groundBlend: 0.56,
        groundBlendHeight: 0.05,
        pbrSet: textures.pbr.naturalStone,
      }
    );

    const makeFlagstoneGeo = (rx: number, rz: number, seed: number): THREE.BufferGeometry => {
      const pts: THREE.Vector2[] = [];
      const verts = 9;
      for (let k = 0; k < verts; k++) {
        const a = (k / verts) * Math.PI * 2;
        const wob = 0.86 + Math.sin(a * 3.0 + seed) * 0.10 + Math.cos(a * 2.0 - seed * 1.7) * 0.08;
        pts.push(new THREE.Vector2(Math.cos(a) * rx * wob, Math.sin(a) * rz * wob));
      }
      const sh = new THREE.Shape(pts);
      const geo = new THREE.ExtrudeGeometry(sh, {
        depth: 0.12,
        curveSegments: 6,
        bevelEnabled: true,
        bevelSize: 0.024,
        bevelThickness: 0.018,
        bevelSegments: 2,
      });
      geo.rotateX(Math.PI * 0.5);
      geo.translate(0, 0.036, 0); // top sits cleanly ~3.6cm above local terrain, 10cm embedded into soil!
      return geo;
    };

    const walkGroup = new THREE.Group();
    walkGroup.name = 'modernBridgeSteppingStones';

    // 9 organically scattered flat-topped limestone stepping stones with clean mossy grass joints,
    // flowing straight from the single concrete entry step (-1.68, -0.06) to the stone arch bridge mouth (-0.10, +1.96)!
    const steppingSpecs: Array<[number, number, number, number, number]> = [
      // [worldX, worldZ, rx, rz, yaw]
      [-1.50, 0.06, 0.24, 0.17,  0.48],
      [-1.24, 0.24, 0.21, 0.16, -0.18],
      [-1.08, 0.48, 0.23, 0.17,  0.34],
      [-0.86, 0.72, 0.20, 0.15, -0.28],
      [-0.68, 0.98, 0.23, 0.16,  0.22],
      [-0.54, 1.24, 0.21, 0.15, -0.24],
      [-0.42, 1.50, 0.22, 0.16,  0.14],
      [-0.24, 1.74, 0.22, 0.16, -0.20],
      [-0.08, 1.98, 0.21, 0.15,  0.16],
    ];
    steppingSpecs.forEach(([sx, sz, rx, rz, yaw], idx) => {
      const fGeo = track(makeFlagstoneGeo(rx, rz, 14.3 + idx * 5.7));
      const fMesh = new THREE.Mesh(fGeo, stoneWalkMat);
      const gy = getTerrainHeight(sx, sz);
      // Match local terrain slope gently so stones nestle naturally without floating corners!
      const gx = (getTerrainHeight(sx + 0.15, sz) - getTerrainHeight(sx - 0.15, sz)) / 0.30;
      const gz = (getTerrainHeight(sx, sz + 0.15) - getTerrainHeight(sx, sz - 0.15)) / 0.30;
      fMesh.position.set(sx, gy, sz);
      fMesh.rotation.order = 'YXZ';
      fMesh.rotation.set(Math.atan(gz) * 0.72, yaw, -Math.atan(gx) * 0.72);
      fMesh.castShadow = true;
      fMesh.receiveShadow = true;
      walkGroup.add(fMesh);
    });

    // 10 small natural mossy accent stones tucked organically along the stepping-stone path edges
    const pebbleSpecs: Array<[number, number, number, number, number]> = [
      [-1.72, 0.28, 0.13, 0.07, 0.11],
      [-1.26, -0.02, 0.14, 0.08, 0.12],
      [-1.42, 0.48, 0.14, 0.08, 0.12],
      [-0.90, 0.36, 0.12, 0.07, 0.10],
      [-1.14, 0.78, 0.14, 0.08, 0.12],
      [-0.58, 0.76, 0.13, 0.07, 0.11],
      [-0.86, 1.24, 0.15, 0.09, 0.13],
      [-0.32, 1.18, 0.12, 0.07, 0.11],
      [-0.64, 1.58, 0.14, 0.08, 0.12],
      [-0.12, 1.50, 0.13, 0.07, 0.11],
    ];
    pebbleSpecs.forEach(([px, pz, sx, sy, sz], idx) => {
      const pGeo = track(createFracturedRockGeo(1.0, 4420 + idx * 29, 3, 0.56));
      const pMesh = new THREE.Mesh(pGeo, stoneWalkMat);
      const gy = getTerrainHeight(px, pz);
      pMesh.position.set(px, gy + sy * 0.18, pz);
      pMesh.scale.set(sx, sy, sz);
      pMesh.rotation.set(0.08 * (idx % 3 - 1), idx * 1.4, 0.06 * ((idx + 1) % 3 - 1));
      pMesh.castShadow = true;
      pMesh.receiveShadow = true;
      walkGroup.add(pMesh);
    });

    scene.add(walkGroup);
    walkGroup.updateMatrixWorld(true);
    mergeStaticGroupByMaterial(walkGroup, track, waterExcl);
  }

  let nightAmt = 0;

  return {
    group,
    setNight: (nightE: number) => {
      nightAmt = nightE;
      interiorWoodMat.emissiveIntensity = 0.36 + nightE * 0.44;
      interiorWallMat.emissiveIntensity = 0.44 + nightE * 0.44;
      lowerInteriorMat.emissiveIntensity = 0.12 + nightE * 0.38;
      downlightMat.emissiveIntensity = 1.55 + nightE * 1.35;
      livingLight.intensity = 0.32 + nightE * 2.05;
      livingLight.distance = 4.6 + nightE * 2.4;
      rightWingLight.intensity = 0.30 + nightE * 1.75;
      rightWingLight.distance = 4.2 + nightE * 2.0;
      foyerLight.intensity = 0.24 + nightE * 1.65;
      foyerLight.distance = 4.2 + nightE * 2.2;
    },
    update: (time: number, _dt: number) => {
      const breathe = 1.0 + Math.sin(time * 1.6) * 0.012;
      livingLight.intensity = (0.32 + nightAmt * 2.05) * breathe;
      rightWingLight.intensity = (0.30 + nightAmt * 1.75) * breathe;
    },
  };
}
