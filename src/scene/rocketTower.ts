import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { LAYOUT } from './layout';
import { fbm2D, mulberry32, smoothstep } from './noise';
import { getTerrainHeight } from './terrain';
import { applyTriplanarPBR, createFracturedRockGeo } from './triplanarPBR';
import type { ProceduralTextureSet } from './textures';
import { createBotanicalIvyLeafMaterial, createBotanicalIvySprigGeo } from './botanicalIvy';

export interface RocketTowerHandle {
  group: THREE.Group;
  chimneyTopWorld: THREE.Vector3;
  rocketRadiusAtY: (y: number) => number;
  update: (time: number, dt: number) => void;
  setNight: (nightE: number) => void;
}

export const ROCKET_TOTAL_HEIGHT = 5.95;

/**
 * Exact continuous retro-ogive fuselage radius profile shared by the Lathe hull,
 * nose collar, windows, hatch doors, viewing balcony, spiral staircase, fins, and ivy.
 * Calibrated to match the stocky, classic rounded retro-rocket silhouette of reference_modern.jpg.
 */
export function rocketRadiusAtY(y: number): number {
  const h = ROCKET_TOTAL_HEIGHT;
  const t = Math.max(0, Math.min(1, y / h));
  if (t < 0.082) {
    // Recessed corrugated rusty thruster engine skirt
    const u = t / 0.082;
    return 0.78 + u * 0.14;
  }
  if (t < 0.12) {
    const u = (t - 0.082) / 0.038;
    return 0.92 + smoothstep(0, 1, u) * 0.10;
  }
  const u = (t - 0.12) / 0.88; // 0..1
  if (u < 0.34) {
    const k = u / 0.34;
    return 1.02 + Math.sin(k * Math.PI * 0.5) * 0.13; // full vintage belly R_max = 1.15
  }
  // Smooth C1-continuous classic rounded retro bullet ogive to dome tip
  const k = (u - 0.34) / 0.66;
  const ogive = Math.pow(Math.max(0, 1 - Math.pow(k, 1.92)), 0.56);
  return Math.max(0.008, 1.15 * ogive);
}

/** Converts a scalar heightfield into a tangent-space RGB normal map (wrapped horizontally for cylinders). */
function cylHeightToNormalCanvas(heights: Float32Array, W: number, H: number, strength: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(W, H);
  const at = (x: number, y: number) => heights[Math.max(0, Math.min(H - 1, y)) * W + ((x + W) % W)];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const tl = at(x - 1, y - 1), tc = at(x, y - 1), tr = at(x + 1, y - 1);
      const ml = at(x - 1, y),                        mr = at(x + 1, y);
      const bl = at(x - 1, y + 1), bc = at(x, y + 1), br = at(x + 1, y + 1);
      const dx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * strength;
      const dy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * strength;
      const dz = 1.0;
      const inv = 1.0 / Math.hypot(dx, dy, dz);
      const idx = (y * W + x) * 4;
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
 * Generates high-detail 768x768 wrap-seamless retro rocket fuselage PBR maps (albedo + Sobel normalMap +
 * roughnessMap + metalnessMap):
 *   - Chalky mottled off-white / weathered pale warm-grey painted riveted steel panels (ZERO barcode stripes!)
 *   - Organic flaking paint islands, irregular burnt-sienna/umber rust blooms & natural rain-drip rust runs
 *   - Subtle hairline riveted panel seams & embossed rivet rows in the normalMap
 *   - Matte oxidized brushed-pewter nose cone cap above v = 0.842
 */
function createRocketHullTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T
): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  metalnessMap: THREE.CanvasTexture;
} {
  const W = 768;
  const H = 768;
  const makeC = () => {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d')!;
    return { c, ctx, img: ctx.createImageData(W, H) };
  };
  const col = makeC();
  const rgh = makeC();
  const mtl = makeC();
  const heights = new Float32Array(W * H);

  // Subtle horizontal hull skin panel rings (nose cone transition cleanly at v = 0.842)
  const ringVs = [0.16, 0.34, 0.52, 0.69, 0.842];
  const strakeCount = 8;

  for (let py = 0; py < H; py++) {
    const v = 1.0 - py / (H - 1); // v=1 top nose tip, v=0 base
    const isNoseCone = smoothstep(0.836, 0.848, v);

    let minRingD = 1.0;
    let ringDrip = 0.0;
    for (const rv of ringVs) {
      const d = Math.abs(v - rv);
      if (d < minRingD) minRingD = d;
      if (v < rv && rv - v < 0.075) {
        ringDrip = Math.max(ringDrip, Math.pow(1.0 - (rv - v) / 0.075, 1.5));
      }
    }
    const hSeam = 1.0 - smoothstep(0.0, 0.0028, minRingD);

    for (let px = 0; px < W; px++) {
      const u = px / W;
      const ang = u * Math.PI * 2;
      const cx = Math.cos(ang);
      const cz = Math.sin(ang);

      // Multi-scale organic speckled weathering & flaking paint (higher-frequency realistic patina, zero smooth red stripes!)
      const warpX = fbm2D(cx * 3.0 + 1.1, cz * 3.0 + v * 5.2, 2, 179) * 0.35;
      const warpY = fbm2D(cx * 3.0 - 2.7, cz * 3.0 + v * 5.2 + 4.3, 2, 223) * 0.35;
      const nMacro = fbm2D(cx * 3.6 + warpX + 3.7, cz * 3.6 + v * 6.8 + warpY, 4, 307);
      const nBlotch = fbm2D(cx * 7.2 - 1.9 + warpX * 0.6, cz * 7.2 + v * 12.5 + 2.4, 3, 521);
      const nDrip = fbm2D(cx * 12.0 + 4.2, cz * 12.0 + v * 3.2 - 1.1, 3, 733);
      const nGrit = fbm2D(cx * 24.0 + 1.2, cz * 24.0 + v * 30.0, 2, 919);

      // Delicate vertical panel hairline seams (very subtle — never thick dark bars!)
      const strakePhase = (u * strakeCount) % 1.0;
      const strakeDist = Math.min(strakePhase, 1.0 - strakePhase);
      const vSeam = (1.0 - smoothstep(0.0, 0.007, strakeDist)) * (1.0 - isNoseCone * 0.85);

      const panelId = Math.floor(u * strakeCount) + Math.floor(v * 5) * 11;
      const panelVar = (((Math.sin(panelId * 31.7 + 1.3) * 43758.5453) % 1) + 1) % 1;

      // Crisp raised dome rivets flanking horizontal panel seams (strongest in normalMap!)
      const rivetPhaseU = Math.abs(((u * strakeCount * 8) % 1) - 0.5);
      const rivetDistV = Math.abs(minRingD - 0.009);
      const rivet = (1.0 - smoothstep(0.06, 0.16, rivetPhaseU)) * (1.0 - smoothstep(0.0012, 0.0038, rivetDistV));

      // Organic gritty rust distribution matching crop_rocket.png:
      const lowerRust = (1.0 - smoothstep(0.08, 0.25, v)) * (0.72 + nBlotch * 0.52);
      const collarRust =
        smoothstep(0.76, 0.842, v) * (1.0 - smoothstep(0.842, 0.885, v)) * smoothstep(0.36, 0.72, nDrip * 0.55 + nBlotch * 0.45) * 1.10;
      const seamRust = ringDrip * smoothstep(0.48, 0.78, nDrip) * 0.65;
      const blotchRust = smoothstep(0.64, 0.82, nMacro * 0.50 + nBlotch * 0.50) * (1.0 - isNoseCone * 0.85) * 0.82;
      const rustMask = Math.max(0, Math.min(1, lowerRust + collarRust + seamRust + blotchRust));

      // Gritty chalky weathered vintage off-white painted steel (toned to match reference luminance — zero bright white blowout!)
      const grime = smoothstep(0.42, 0.80, nBlotch * 0.52 + nMacro * 0.48) * 0.28;
      const pitSpec = smoothstep(0.68, 0.88, nGrit) * 0.14;
      let pR = (168 + (panelVar - 0.5) * 18 + (nMacro - 0.5) * 26 + (nGrit - 0.5) * 22) * (1 - grime - pitSpec);
      let pG = (165 + (panelVar - 0.5) * 16 + (nMacro - 0.5) * 24 + (nGrit - 0.5) * 22) * (1 - grime - pitSpec);
      let pB = (156 + (panelVar - 0.5) * 14 + (nMacro - 0.5) * 20 + (nGrit - 0.5) * 18) * (1 - grime - pitSpec);

      // Matte oxidized pewter-steel nose cone (#767a7c with subtle gritty wear & patina)
      const nR = 118 + (nMacro - 0.5) * 26 + (nBlotch - 0.5) * 18 + (nGrit - 0.5) * 14;
      const nG = 121 + (nMacro - 0.5) * 26 + (nBlotch - 0.5) * 18 + (nGrit - 0.5) * 14;
      const nB = 122 + (nMacro - 0.5) * 24 + (nBlotch - 0.5) * 16 + (nGrit - 0.5) * 12;

      let r = pR * (1 - isNoseCone) + nR * isNoseCone;
      let g = pG * (1 - isNoseCone) + nG * isNoseCone;
      let b = pB * (1 - isNoseCone) + nB * isNoseCone;

      // Gritty dark-umber & oxidized sienna rust (authentic aged iron-oxide, never bright neon orange!)
      const rustEdge = smoothstep(0.32, 0.78, nBlotch * 0.48 + nGrit * 0.52);
      const rR = 64 + rustEdge * 66;
      const rG = 34 + rustEdge * 32;
      const rB = 20 + rustEdge * 15;

      r = r * (1 - rustMask) + rR * rustMask;
      g = g * (1 - rustMask) + rG * rustMask;
      b = b * (1 - rustMask) + rB * rustMask;

      // Subtle mossy patina in damp crevices
      const mossPatina = smoothstep(0.68, 0.86, nMacro) * (1 - isNoseCone) * (1 - rustMask * 0.6) * 0.24;
      r = r * (1 - mossPatina) + 66 * mossPatina;
      g = g * (1 - mossPatina) + 84 * mossPatina;
      b = b * (1 - mossPatina) + 42 * mossPatina;

      // Hairline panel seam shading + subtle rivet highlight
      const seamDark = Math.max(hSeam * 0.42, vSeam * 0.24);
      r = r * (1 - seamDark) + rivet * 12;
      g = g * (1 - seamDark) + rivet * 12;
      b = b * (1 - seamDark) + rivet * 11;

      // Heightfield for Sobel normal map: recessed panel seams, raised paint edges around rust, embossed rivets & grit!
      const paintPeelStep = (1.0 - smoothstep(0.22, 0.48, rustMask)) * 0.14;
      const hVal =
        0.52 +
        paintPeelStep +
        (nGrit - 0.5) * 0.12 +
        rustMask * (nBlotch - 0.45) * 0.24 -
        Math.max(hSeam * 0.46, vSeam * 0.28) +
        rivet * 0.34;
      heights[py * W + px] = Math.max(0, Math.min(1, hVal));

      // Roughness: nose cone satin weathered metal (0.54), painted hull chalky matte (0.76), rust crusty (0.95)
      const roughV = (0.76 * (1 - isNoseCone) + 0.54 * isNoseCone) * (1 - rustMask) + 0.95 * rustMask + (nGrit - 0.5) * 0.08;
      // Metalness: nose cone oxidized pewter (0.44), painted hull low metal (0.12), rust oxide (0.05)
      const metalV = (0.12 * (1 - isNoseCone) + 0.44 * isNoseCone) * (1 - rustMask) + 0.05 * rustMask;

      const idx = (py * W + px) * 4;
      col.img.data[idx] = Math.max(0, Math.min(255, Math.round(r)));
      col.img.data[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      col.img.data[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      col.img.data[idx + 3] = 255;

      const rByte = Math.max(0, Math.min(255, Math.round(roughV * 255)));
      rgh.img.data[idx] = rByte;
      rgh.img.data[idx + 1] = rByte;
      rgh.img.data[idx + 2] = rByte;
      rgh.img.data[idx + 3] = 255;

      const mByte = Math.max(0, Math.min(255, Math.round(metalV * 255)));
      mtl.img.data[idx] = mByte;
      mtl.img.data[idx + 1] = mByte;
      mtl.img.data[idx + 2] = mByte;
      mtl.img.data[idx + 3] = 255;
    }
  }

  col.ctx.putImageData(col.img, 0, 0);
  rgh.ctx.putImageData(rgh.img, 0, 0);
  mtl.ctx.putImageData(mtl.img, 0, 0);
  const normCanvas = cylHeightToNormalCanvas(heights, W, H, 2.8);

  const prep = (c: HTMLCanvasElement, srgb: boolean) => {
    const t = track(new THREE.CanvasTexture(c));
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  };

  return {
    map: prep(col.c, true),
    normalMap: prep(normCanvas, false),
    roughnessMap: prep(rgh.c, false),
    metalnessMap: prep(mtl.c, false),
  };
}

/**
 * Generates realistic weathered painted-and-rusted metal textures (albedo + Sobel normalMap)
 * for rocket tail fins (chalky off-white paint patches + burnt-sienna rust edges).
 */
function createWeatheredFinTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T
): { map: THREE.CanvasTexture; normalMap: THREE.CanvasTexture } {
  const S = 384;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  const heights = new Float32Array(S * S);

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const v = y / S;
      const n1 = fbm2D(Math.cos(u * Math.PI * 2) * 2.2 + 2.1, Math.sin(u * Math.PI * 2) * 2.2 + v * 4.5, 4, 419);
      const n2 = fbm2D(x * 0.12 + 3.7, y * 0.12 - 1.1, 3, 613);
      // Higher chalky paint retention on upper/mid fin faces, heavy dark umber-sienna rust near bottom & edges!
      const paintLeft = smoothstep(0.32, 0.58, n1 * 0.72 + v * 0.32) * 0.88;
      const orange = smoothstep(0.30, 0.74, n2);
      const rR = 76 + orange * 68;
      const rG = 38 + orange * 32;
      const rB = 22 + orange * 14;
      const pTone = 0.86 + (n2 - 0.5) * 0.24;
      const r = rR * (1 - paintLeft) + 178 * pTone * paintLeft;
      const g = rG * (1 - paintLeft) + 174 * pTone * paintLeft;
      const b = rB * (1 - paintLeft) + 165 * pTone * paintLeft;

      const idx = (y * S + x) * 4;
      img.data[idx] = Math.max(0, Math.min(255, Math.round(r)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      img.data[idx + 3] = 255;

      heights[y * S + x] = Math.max(0, Math.min(1, 0.48 + paintLeft * 0.18 + (n2 - 0.5) * 0.26));
    }
  }
  ctx.putImageData(img, 0, 0);
  const normC = cylHeightToNormalCanvas(heights, S, S, 2.4);

  const map = track(new THREE.CanvasTexture(c));
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  map.needsUpdate = true;

  const normalMap = track(new THREE.CanvasTexture(normC));
  normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.anisotropy = 8;
  normalMap.needsUpdate = true;

  return { map, normalMap };
}

/**
 * Procedural warm cozy cabin window glass texture with realistic amber interior depth gradient
 * (luminous warm hearth core, softer amber corners, faint interior shadow warmth — NOT flat pale yellow!).
 */
function createRocketWindowGlowTexture(
  track: <T extends { dispose: () => void }>(obj: T) => T
): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    const v = 1.0 - y / (S - 1); // 0 bottom .. 1 top
    for (let x = 0; x < S; x++) {
      const u = x / (S - 1);
      const dx = (u - 0.5) * 2.0;
      const dy = (v - 0.42) * 2.0;
      const rad = Math.hypot(dx * 0.85, dy);
      const core = Math.exp(-rad * rad * 1.45);
      // Warm interior silhouette hint at very bottom + golden upper lamp glow
      const warm = 0.46 + 0.54 * core + (fbm2D(u * 6.0, v * 6.0, 2, 811) - 0.5) * 0.08;
      const idx = (y * S + x) * 4;
      img.data[idx] = Math.max(0, Math.min(255, Math.round((0.72 + warm * 0.28) * 255)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.round((0.36 + warm * 0.44) * 255)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.round((0.10 + core * 0.34) * 255)));
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function mergeStaticRocketMeshes(
  root: THREE.Object3D,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  exclude?: Set<THREE.Object3D>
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
    if (exclude?.has(obj)) return;
    if (obj instanceof THREE.Mesh && !(obj instanceof THREE.InstancedMesh)) {
      const mat = Array.isArray(obj.material) ? null : obj.material;
      const geo = obj.geometry;
      if (mat && geo && geo.attributes.position) {
        let mid = matIds.get(mat);
        if (mid === undefined) {
          mid = nextId++;
          matIds.set(mat, mid);
        }
        const key = `${mid}_${obj.castShadow ? 1 : 0}_${obj.receiveShadow ? 1 : 0}_${geo.attributes.uv ? 1 : 0}`;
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
    root.add(mergedMesh);
    for (const m of b.meshes) m.parent?.remove(m);
  }
}

/**
 * Builds the weathered retro-sci-fi rocket tower converted into a cozy hillside home (`?scene=modern`).
 */
export function buildRocketTower(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T
): RocketTowerHandle {
  const group = new THREE.Group();
  group.name = 'rocketTower';

  const rx = LAYOUT.rocket.x;
  const rz = LAYOUT.rocket.z;
  const baseY = LAYOUT.rocket.baseY;
  group.position.set(rx, baseY, rz);
  group.rotation.order = 'ZYX';
  group.rotation.z = -0.036;
  group.rotation.y = LAYOUT.rocket.rotY;

  // =========================================================================
  // 1. PROCEDURAL WEATHERED METAL, RUST & INTERIOR GLOW PBR MATERIALS
  // =========================================================================
  const hullTex = createRocketHullTextures(track);
  const hullMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: hullTex.map,
      normalMap: hullTex.normalMap,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughnessMap: hullTex.roughnessMap,
      roughness: 1.0,
      metalnessMap: hullTex.metalnessMap,
      metalness: 1.0,
      envMapIntensity: 0.65,
    })
  );

  const finTex = createWeatheredFinTextures(track);
  const rustFinMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xeee4d8,
      map: finTex.map,
      normalMap: finTex.normalMap,
      normalScale: new THREE.Vector2(0.88, 0.88),
      roughness: 0.82,
      metalness: 0.22,
      envMapIntensity: 0.52,
    })
  );

  // Weathered warm grey-iron for spiral stairs, delicate handrails, balcony struts & window frames (NOT flat pitch-black!)
  const weatheredSteelMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x5c524a,
      roughness: 0.64,
      metalness: 0.58,
      envMapIntensity: 0.58,
    })
  );

  // Rusty corrugated sheet-iron for balcony decking, thruster skirt, exhaust stack & rain canopy visor
  const deckRustMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x7b4c34,
      map: finTex.map,
      normalMap: finTex.normalMap,
      normalScale: new THREE.Vector2(0.75, 0.75),
      roughness: 0.86,
      metalness: 0.34,
      envMapIntensity: 0.44,
    })
  );

  // Weathered pale slate-grey riveted steel for airlock hatch doors (matches crop_rocket.png mid-right door!)
  const hatchSteelMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x868a88,
      normalMap: finTex.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughness: 0.74,
      metalness: 0.42,
      envMapIntensity: 0.52,
    })
  );

  // Warm amber-orange depth-graded glowing cabin window glass!
  const winGlowTex = createRocketWindowGlowTexture(track);
  const windowGlowMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffd28a,
      map: winGlowTex,
      emissive: new THREE.Color(0xff9c38),
      emissiveMap: winGlowTex,
      emissiveIntensity: 1.65,
      roughness: 0.22,
      metalness: 0.05,
    })
  );

  // Fractured charcoal-granite crag boulder material
  const cragRockMat = applyTriplanarPBR(
    track(
      new THREE.MeshStandardMaterial({
        color: 0x787d7a,
        roughness: 0.89,
        metalness: 0.03,
        envMapIntensity: 0.35,
      })
    ),
    {
      procMode: 'rock',
      scale: 2.25,
      bumpStrength: 1.08,
      pbrNormalScale: 1.08,
      pbrGain: 1.14,
      topMoss: 0.22,
      mossSlope: 0.70,
      microGrain: 0.42,
      groundBlend: 0.46,
      groundBlendHeight: 0.12,
      pbrSet: textures.pbr.naturalStone,
    }
  );

  // =========================================================================
  // 2. RETRO OGIVE FUSELAGE + SUBTLE NOSE COLLAR + RIBBED THRUSTER BELL
  // =========================================================================
  const profilePts: THREE.Vector2[] = [];
  const profileSteps = 48;
  profilePts.push(new THREE.Vector2(0.01, -0.04));
  profilePts.push(new THREE.Vector2(0.76, -0.04));
  for (let i = 0; i <= profileSteps; i++) {
    const y = (i / profileSteps) * ROCKET_TOTAL_HEIGHT;
    profilePts.push(new THREE.Vector2(rocketRadiusAtY(y), y));
  }
  const hullGeo = track(new THREE.LatheGeometry(profilePts, 44));
  {
    const pos = hullGeo.attributes.position;
    const uv = hullGeo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      uv.setY(i, Math.max(0, Math.min(1, pos.getY(i) / ROCKET_TOTAL_HEIGHT)));
    }
    uv.needsUpdate = true;
  }
  const hullMesh = new THREE.Mesh(hullGeo, hullMat);
  hullMesh.name = 'rocketFuselage';
  hullMesh.castShadow = true;
  hullMesh.receiveShadow = true;
  group.add(hullMesh);

  // Subtle single riveted steel transition collar at the nose-cone seam (y = 5.00 -> NO thick barrel hoops!)
  const noseCollarY = ROCKET_TOTAL_HEIGHT * 0.842;
  const noseCollar = new THREE.Mesh(
    track(new THREE.TorusGeometry(rocketRadiusAtY(noseCollarY) + 0.002, 0.013, 6, 40)),
    weatheredSteelMat
  );
  noseCollar.rotation.x = Math.PI / 2;
  noseCollar.position.y = noseCollarY;
  group.add(noseCollar);

  // Subtle lower engine collar flange ring at y = 0.56
  const baseCollar = new THREE.Mesh(
    track(new THREE.TorusGeometry(rocketRadiusAtY(0.56) + 0.003, 0.016, 6, 40)),
    deckRustMat
  );
  baseCollar.rotation.x = Math.PI / 2;
  baseCollar.position.y = 0.56;
  group.add(baseCollar);

  // Ribbed rusty thruster engine nozzle skirt at base (y = -0.06..0.54)
  const ribCount = 20;
  for (let i = 0; i < ribCount; i++) {
    const a = (i / ribCount) * Math.PI * 2;
    const rMid = 0.86;
    const rib = new THREE.Mesh(track(new THREE.BoxGeometry(0.052, 0.58, 0.095)), deckRustMat);
    rib.position.set(Math.sin(a) * rMid, 0.24, Math.cos(a) * rMid);
    rib.rotation.y = a;
    rib.rotation.x = -0.14;
    rib.castShadow = true;
    rib.receiveShadow = true;
    group.add(rib);
  }

  // =========================================================================
  // 3. THREE SCULPTED RETRO TAIL FINS (PAINTED + RUSTED) + STOVE EXHAUST STACK
  // =========================================================================
  // Fuller, gracefully curved retro rocket fin with smooth dorsal spine blending into hull
  const finShape = new THREE.Shape();
  finShape.moveTo(0.86, 2.38);
  finShape.bezierCurveTo(1.22, 2.02, 1.56, 1.48, 1.66, 0.58);
  finShape.lineTo(1.66, -0.46);
  finShape.lineTo(1.26, -0.46);
  finShape.quadraticCurveTo(1.20, 0.24, 0.88, 0.54);
  finShape.lineTo(0.72, 0.54);
  finShape.closePath();

  const finGeo = track(
    new THREE.ExtrudeGeometry(finShape, {
      depth: 0.16,
      bevelEnabled: true,
      bevelSegments: 3,
      steps: 1,
      bevelSize: 0.036,
      bevelThickness: 0.044,
    })
  );
  finGeo.translate(0, 0, -0.08);
  // Normalize fin UVs to clean physical meter scale so mottled paint + rust matches the hull!
  {
    const fPos = finGeo.attributes.position;
    const fUv = finGeo.attributes.uv;
    for (let i = 0; i < fPos.count; i++) {
      fUv.setXY(i, fPos.getX(i) * 0.42, (fPos.getY(i) + 0.5) * 0.34);
    }
    fUv.needsUpdate = true;
  }

  // Front-left (-2.76), Front-right (-1.06), Rear-right (+1.04) matching crop_rocket.png
  const finAngles = [-2.76, -1.06, 1.04];
  for (const ang of finAngles) {
    const fin = new THREE.Mesh(finGeo, rustFinMat);
    fin.rotation.y = ang;
    fin.castShadow = true;
    fin.receiveShadow = true;
    group.add(fin);

    // Subtle weathered steel stabilizing rib collar on each fin
    const ribBar = new THREE.Mesh(track(new THREE.BoxGeometry(0.46, 0.046, 0.24)), weatheredSteelMat);
    ribBar.position.set(Math.cos(ang) * 1.15, 0.62, -Math.sin(ang) * 1.15);
    ribBar.rotation.y = ang;
    group.add(ribBar);
  }

  // Cylindrical rusty cast-iron stove exhaust chimney standing right at foot of the front-right fin!
  const frontRightAng = finAngles[1];
  const stackR = 1.72;
  const stackX = Math.cos(frontRightAng) * stackR;
  const stackZ = -Math.sin(frontRightAng) * stackR;
  const stackBaseY = -0.62;
  const stackH = 0.88;
  const stackMesh = new THREE.Mesh(track(new THREE.CylinderGeometry(0.102, 0.122, stackH, 14)), deckRustMat);
  stackMesh.position.set(stackX, stackBaseY + stackH * 0.5, stackZ);
  stackMesh.castShadow = true;
  stackMesh.receiveShadow = true;
  group.add(stackMesh);
  const stackRim = new THREE.Mesh(track(new THREE.TorusGeometry(0.112, 0.020, 6, 14)), weatheredSteelMat);
  stackRim.rotation.x = Math.PI / 2;
  stackRim.position.set(stackX, stackBaseY + stackH, stackZ);
  group.add(stackRim);
  const stackThroat = new THREE.Mesh(track(new THREE.CylinderGeometry(0.086, 0.086, 0.05, 10)), weatheredSteelMat);
  stackThroat.position.set(stackX, stackBaseY + stackH - 0.02, stackZ);
  group.add(stackThroat);

  // =========================================================================
  // 4. RECESSED WARM-AMBER CABIN WINDOWS & RIVETED STEEL HATCH DOORS
  // =========================================================================
  const mountOnHull = (y: number, theta: number, extraOut = 0.0): THREE.Group => {
    const r = rocketRadiusAtY(y) + extraOut;
    const dr = (rocketRadiusAtY(y + 0.05) - rocketRadiusAtY(y - 0.05)) / 0.10;
    const slopePitch = Math.atan2(-dr, 1.0);
    const g = new THREE.Group();
    g.position.set(Math.sin(theta) * r, y, Math.cos(theta) * r);
    g.rotation.order = 'YXZ';
    g.rotation.y = theta;
    g.rotation.x = -slopePitch;
    group.add(g);
    return g;
  };

  const addRocketWindow = (y: number, theta: number, w: number, h: number) => {
    const wg = mountOnHull(y, theta, -0.025);
    const frameD = 0.16;
    const border = 0.038;
    const topBar = new THREE.Mesh(track(new THREE.BoxGeometry(w + border * 2, border, frameD)), weatheredSteelMat);
    topBar.position.set(0, h * 0.5 + border * 0.5, 0.02);
    const botBar = new THREE.Mesh(track(new THREE.BoxGeometry(w + border * 2.4, border * 1.15, frameD + 0.045)), weatheredSteelMat);
    botBar.position.set(0, -h * 0.5 - border * 0.5, 0.042);
    const leftBar = new THREE.Mesh(track(new THREE.BoxGeometry(border, h, frameD)), weatheredSteelMat);
    leftBar.position.set(-w * 0.5 - border * 0.5, 0, 0.02);
    const rightBar = new THREE.Mesh(track(new THREE.BoxGeometry(border, h, frameD)), weatheredSteelMat);
    rightBar.position.set(w * 0.5 + border * 0.5, 0, 0.02);
    // Crisp weathered-steel 2x2 cross mullions
    const vMul = new THREE.Mesh(track(new THREE.BoxGeometry(0.022, h, 0.028)), weatheredSteelMat);
    vMul.position.set(0, 0, 0.068);
    const hMul = new THREE.Mesh(track(new THREE.BoxGeometry(w, 0.022, 0.028)), weatheredSteelMat);
    hMul.position.set(0, 0, 0.068);
    // Warm amber depth-graded cabin window glass
    const pane = new THREE.Mesh(track(new THREE.BoxGeometry(w, h, 0.026)), windowGlowMat);
    pane.position.set(0, 0, 0.036);
    wg.add(topBar, botBar, leftBar, rightBar, vMul, hMul, pane);
  };

  // Upper & Middle glowing cabin windows matching crop_rocket.png positions
  addRocketWindow(4.44, -0.05, 0.34, 0.34);
  addRocketWindow(3.52, -0.16, 0.38, 0.38);

  const addHatchDoor = (
    y: number,
    theta: number,
    w: number,
    h: number,
    opts: { transomGlow?: boolean; portholeGlow?: boolean; awning?: boolean; roundedTop?: boolean } = {}
  ) => {
    const dg = mountOnHull(y, theta, -0.025);
    const border = 0.042;
    const frameD = 0.16;
    const fTop = new THREE.Mesh(track(new THREE.BoxGeometry(w + border * 2, border, frameD)), weatheredSteelMat);
    fTop.position.set(0, h * 0.5 + border * 0.5, 0.02);
    const fBot = new THREE.Mesh(track(new THREE.BoxGeometry(w + border * 2.2, border, frameD + 0.035)), weatheredSteelMat);
    fBot.position.set(0, -h * 0.5 - border * 0.5, 0.032);
    const fL = new THREE.Mesh(track(new THREE.BoxGeometry(border, h, frameD)), weatheredSteelMat);
    fL.position.set(-w * 0.5 - border * 0.5, 0, 0.02);
    const fR = new THREE.Mesh(track(new THREE.BoxGeometry(border, h, frameD)), weatheredSteelMat);
    fR.position.set(w * 0.5 + border * 0.5, 0, 0.02);
    const leaf = new THREE.Mesh(track(new THREE.BoxGeometry(w, h, 0.048)), hatchSteelMat);
    leaf.position.set(0, 0, 0.03);
    leaf.castShadow = true;
    const handle = new THREE.Mesh(track(new THREE.BoxGeometry(0.026, 0.12, 0.036)), weatheredSteelMat);
    handle.position.set(w * 0.32, -0.04, 0.072);
    dg.add(fTop, fBot, fL, fR, leaf, handle);

    if (opts.transomGlow) {
      const tw = w * 0.42, th = h * 0.16;
      const tFrame = new THREE.Mesh(track(new THREE.BoxGeometry(tw + 0.036, th + 0.036, 0.028)), weatheredSteelMat);
      tFrame.position.set(0, h * 0.24, 0.054);
      const tPane = new THREE.Mesh(track(new THREE.BoxGeometry(tw, th, 0.022)), windowGlowMat);
      tPane.position.set(0, h * 0.24, 0.066);
      dg.add(tFrame, tPane);
    }
    if (opts.portholeGlow) {
      const ring = new THREE.Mesh(track(new THREE.TorusGeometry(0.072, 0.016, 6, 14)), weatheredSteelMat);
      ring.position.set(0, h * 0.18, 0.064);
      const disc = new THREE.Mesh(track(new THREE.CircleGeometry(0.064, 12)), windowGlowMat);
      disc.position.set(0, h * 0.18, 0.063);
      dg.add(ring, disc);
    }
    if (opts.awning) {
      // Sleek, thin weathered-rust metal rain visor canopy projecting cleanly over the upper hatch door
      const awn = new THREE.Mesh(track(new THREE.BoxGeometry(0.50, 0.028, 0.40)), deckRustMat);
      awn.position.set(0, h * 0.56, 0.22);
      awn.rotation.x = 0.22;
      awn.castShadow = true;
      dg.add(awn);
      for (const bx of [-0.19, 0.19]) {
        const br = new THREE.Mesh(track(new THREE.BoxGeometry(0.018, 0.018, 0.30)), weatheredSteelMat);
        br.position.set(bx, h * 0.45, 0.14);
        br.rotation.x = -0.44;
        dg.add(br);
      }
    }
  };

  // Lower front entry hatch door (glowing transom)
  addHatchDoor(1.44, -0.18, 0.46, 0.76, { transomGlow: true });
  // Mid-right weathered pale-steel hatch door opening onto spiral stair landing
  addHatchDoor(2.40, 0.45, 0.46, 0.68);
  // Upper-right hatch door with round glowing porthole & sloped rain visor
  addHatchDoor(4.32, 0.88, 0.36, 0.62, { portholeGlow: true, awning: true });

  // =========================================================================
  // 5. UPPER-LEFT CANTILEVERED VIEWING BALCONY (TIGHTER TO HULL, SLIM SINGLE BRACE & FINE WIRE RAILS!)
  // =========================================================================
  {
    const balcY = 4.02;
    const balcAng = -1.46;
    const bg = new THREE.Group();
    bg.position.set(0, balcY, 0);
    bg.rotation.y = balcAng;

    const rHull = rocketRadiusAtY(balcY);
    const deckInner = rHull - 0.10;
    const deckOuter = rHull + 0.68; // tighter authentic overhang matching crop_rocket.png!
    const deckLen = deckOuter - deckInner;
    const deckW = 0.90;

    // Weathered timber/rusted-iron deck slab with slim steel rim channel
    const deck = new THREE.Mesh(track(new THREE.BoxGeometry(deckW, 0.062, deckLen)), deckRustMat);
    deck.position.set(0, 0, deckInner + deckLen * 0.5);
    deck.castShadow = true;
    deck.receiveShadow = true;
    bg.add(deck);

    // Clean angled diagonal steel knee-brace struts anchored into hull
    for (const sx of [-0.28, 0.28]) {
      const topP = new THREE.Vector3(sx, -0.02, deckOuter - 0.12);
      const botP = new THREE.Vector3(sx, -0.58, rHull + 0.05);
      const dir = new THREE.Vector3().subVectors(topP, botP);
      const brace = new THREE.Mesh(track(new THREE.BoxGeometry(0.036, dir.length(), 0.036)), weatheredSteelMat);
      brace.position.copy(botP).addScaledVector(dir, 0.5);
      brace.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
      brace.castShadow = true;
      bg.add(brace);
    }

    // Fine delicate tubular iron railing posts & horizontal wires around 3 exposed edges
    const railH = 0.32;
    const postPts: Array<[number, number]> = [
      [-deckW * 0.47, deckInner + 0.12],
      [-deckW * 0.47, deckOuter - 0.04],
      [0, deckOuter - 0.04],
      [deckW * 0.47, deckOuter - 0.04],
      [deckW * 0.47, deckInner + 0.12],
    ];
    for (let i = 0; i < postPts.length; i++) {
      const [px, pz] = postPts[i];
      const post = new THREE.Mesh(track(new THREE.CylinderGeometry(0.010, 0.010, railH, 5)), weatheredSteelMat);
      post.position.set(px, railH * 0.5 + 0.025, pz);
      bg.add(post);
      if (i < postPts.length - 1) {
        const [nx, nz] = postPts[i + 1];
        const segLen = Math.hypot(nx - px, nz - pz);
        const segAng = Math.atan2(nx - px, nz - pz);
        for (const rh of [railH, railH * 0.50]) {
          const rail = new THREE.Mesh(track(new THREE.BoxGeometry(0.012, 0.012, segLen)), weatheredSteelMat);
          rail.position.set((px + nx) * 0.5, rh + 0.025, (pz + nz) * 0.5);
          rail.rotation.y = segAng;
          bg.add(rail);
        }
      }
    }
    // Small rusted exhaust vent cylinder on outer-left corner of viewing deck
    const vent = new THREE.Mesh(track(new THREE.CylinderGeometry(0.064, 0.070, 0.24, 10)), weatheredSteelMat);
    vent.position.set(-deckW * 0.26, 0.15, deckOuter - 0.16);
    vent.castShadow = true;
    bg.add(vent);

    // Slim hull-hugging steel access ladder behind the balcony
    const ladderPtsL: THREE.Vector3[] = [];
    const ladderPtsR: THREE.Vector3[] = [];
    for (let rung = 0; rung < 6; rung++) {
      const ly = 0.12 + rung * 0.13;
      const lr = rocketRadiusAtY(balcY + ly) + 0.045;
      const bar = new THREE.Mesh(track(new THREE.BoxGeometry(0.20, 0.016, 0.016)), weatheredSteelMat);
      bar.position.set(-0.20, ly, lr);
      bg.add(bar);
      ladderPtsL.push(new THREE.Vector3(-0.30, ly, lr));
      ladderPtsR.push(new THREE.Vector3(-0.10, ly, lr));
    }
    for (const pts of [ladderPtsL, ladderPtsR]) {
      const lCurve = new THREE.CatmullRomCurve3(pts);
      bg.add(new THREE.Mesh(track(new THREE.TubeGeometry(lCurve, 12, 0.010, 5, false)), weatheredSteelMat));
    }

    group.add(bg);
  }

  // =========================================================================
  // 6. TIGHT HULL-HUGGING EXTERNAL HELICAL SPIRAL STAIRCASE (ZERO PROTRUDING LEFT LOOP!)
  // =========================================================================
  {
    // Mid-right landing deck outside the mid-right hatch door (y = 2.02, theta = 0.45)
    const landY = 2.02;
    const landAng = 0.45;
    const rLand = rocketRadiusAtY(landY);
    const landGroup = new THREE.Group();
    landGroup.position.set(0, landY, 0);
    landGroup.rotation.y = landAng;
    const landDeck = new THREE.Mesh(track(new THREE.BoxGeometry(0.92, 0.062, 0.56)), deckRustMat);
    landDeck.position.set(0, 0, rLand + 0.20);
    landDeck.castShadow = true;
    landDeck.receiveShadow = true;
    landGroup.add(landDeck);
    const landBrace = new THREE.Mesh(track(new THREE.BoxGeometry(0.052, 0.44, 0.052)), weatheredSteelMat);
    landBrace.position.set(0, -0.20, rLand + 0.14);
    landBrace.rotation.x = 0.65;
    landGroup.add(landBrace);
    group.add(landGroup);

    // Two-tier sculpted right-side spiral staircase matching crop_rocket.png 1-to-1:
    //  1) Lower-right spiral flight (s=0..0.24, th=0.55->2.25): climbs cleanly out around the right flank (y=2.02->2.62),
    //     then wraps tightly behind the rear hull (s=0.24..0.56, th=2.25->4.95, y=2.62->2.70).
    //  2) Front-to-upper-right sweeping flight (s=0.56..0.88, th=4.95->7.80 [+1.52]): hugs front belly tightly
    //     CLEANLY BELOW the middle glowing window (at front th=-0.16, y=2.84 -> handrail top 3.12 vs window at 3.52!),
    //     then flares wide around the upper-right flank (th=+0.5..+1.55, y=3.08->3.74) and curves cleanly back in
    //     (s=0.88..1.0, th=+1.55->+0.96, y=3.74->4.04) right into the upper-right awning door landing!
    const totalSteps = 68;
    const outerRailPts: THREE.Vector3[] = [];
    const stringerPts: THREE.Vector3[] = [];

    const stairTheta = (s: number) => {
      if (s <= 0.86) {
        return 0.55 + (s / 0.86) * (1.16 * Math.PI * 2); // 0.55 -> 7.84 (+1.56 right flank!)
      }
      // Smooth upper-right return curve curling back inward from right flank (+1.56) into upper door (+0.94)!
      const u = (s - 0.86) / 0.14;
      return 7.84 - smoothstep(0, 1, u) * 0.62;
    };
    const stairY = (s: number) => {
      // At s=0.00 (mid landing): 2.02
      // At s=0.22 (lower-right peak): 2.52
      // At s=0.68 (front face th=-0.16): 2.82 (handrail top 3.10 -> 0.42m CLEAR below middle window at 3.52!)
      // At s=0.86 (upper-right flank th=+1.56): 3.68
      // At s=1.00 (upper door landing th=+0.94): 4.04
      if (s <= 0.68) {
        const lowerCurve = smoothstep(0.0, 0.25, s) * 0.48;
        const gentleFront = (s / 0.68) * 0.32;
        return 2.02 + lowerCurve + gentleFront;
      }
      const u = (s - 0.68) / 0.32;
      return 2.82 + 1.22 * (0.55 * u + 0.45 * smoothstep(0, 1, u));
    };
    const treadWidthAt = (th: number) => {
      const rightness = Math.max(0, Math.sin(th));
      return 0.16 + 0.36 * Math.pow(rightness, 0.78);
    };

    for (let i = 0; i <= totalSteps; i++) {
      const s = i / totalSteps;
      const th = stairTheta(s);
      const sy = stairY(s);
      const tw = treadWidthAt(th);
      const rIn = rocketRadiusAtY(sy) + 0.012;
      const rMid = rIn + tw * 0.5;
      const rOut = rIn + tw;

      outerRailPts.push(new THREE.Vector3(Math.sin(th) * rOut, sy + 0.30, Math.cos(th) * rOut));
      stringerPts.push(new THREE.Vector3(Math.sin(th) * rOut, sy - 0.018, Math.cos(th) * rOut));

      if (i < totalSteps) {
        const tread = new THREE.Mesh(track(new THREE.BoxGeometry(0.145, 0.026, tw)), deckRustMat);
        tread.position.set(Math.sin(th) * rMid, sy, Math.cos(th) * rMid);
        tread.rotation.y = th;
        tread.castShadow = true;
        tread.receiveShadow = true;
        group.add(tread);

        if (i % 2 === 0) {
          const post = new THREE.Mesh(track(new THREE.CylinderGeometry(0.0085, 0.0085, 0.32, 5)), weatheredSteelMat);
          post.position.set(Math.sin(th) * rOut, sy + 0.145, Math.cos(th) * rOut);
          group.add(post);
        }
        if (i % 4 === 0) {
          const brk = new THREE.Mesh(track(new THREE.BoxGeometry(0.024, 0.024, tw * 0.85)), weatheredSteelMat);
          brk.position.set(Math.sin(th) * (rIn + tw * 0.38), sy - 0.032, Math.cos(th) * (rIn + tw * 0.38));
          brk.rotation.y = th;
          group.add(brk);
        }
      }
    }

    const railCurve = new THREE.CatmullRomCurve3(outerRailPts);
    const railTube = new THREE.Mesh(track(new THREE.TubeGeometry(railCurve, 80, 0.013, 6, false)), weatheredSteelMat);
    railTube.castShadow = true;
    group.add(railTube);

    const midRailPts = outerRailPts.map((p) => new THREE.Vector3(p.x, p.y - 0.14, p.z));
    const midRailTube = new THREE.Mesh(
      track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(midRailPts), 72, 0.008, 5, false)),
      weatheredSteelMat
    );
    group.add(midRailTube);

    const strCurve = new THREE.CatmullRomCurve3(stringerPts);
    const strTube = new THREE.Mesh(track(new THREE.TubeGeometry(strCurve, 80, 0.022, 6, false)), weatheredSteelMat);
    strTube.castShadow = true;
    group.add(strTube);

    // Upper-right landing platform right outside the awning hatch door (theta = 0.88, y = 4.02)
    const uLand = new THREE.Group();
    uLand.position.set(0, 4.02, 0);
    uLand.rotation.y = 0.88;
    const rUL = rocketRadiusAtY(4.02);
    const uDeck = new THREE.Mesh(track(new THREE.BoxGeometry(0.64, 0.056, 0.50)), deckRustMat);
    uDeck.position.set(0, 0, rUL + 0.22);
    uDeck.castShadow = true;
    uLand.add(uDeck);
    group.add(uLand);
  }

  // =========================================================================
  // 7. MULTI-SCALE ANGULAR CRAG BOULDERS & WORN CURVED FLAGSTONE ENTRY STEPS
  // =========================================================================
  scene.add(group);
  group.updateMatrixWorld(true);

  const cragGroup = new THREE.Group();
  cragGroup.name = 'rocketCragAndSteps';
  const rng = mulberry32(77319);

  // Tightly clustered multi-scale jagged granite crag boulders hugging the rocket base & fins
  const boulderSpecs: Array<[number, number, number, number, number, number]> = [
    // Prominent rocky bluff flanking left side of rocket base & left fin
    [5.18,  0.32, 0.68, 0.96, 0.62, 0.16],
    [5.40, -0.52, 0.72, 1.08, 0.68, 0.14],
    [4.88,  0.96, 0.48, 0.56, 0.46, 0.14],
    [5.42,  1.22, 0.34, 0.34, 0.32, 0.10],
    // Crag outcrops on front-right & right flank (under smoke drift!)
    [7.52,  0.92, 0.72, 0.86, 0.64, 0.14],
    [7.24,  1.66, 0.54, 0.62, 0.52, 0.12],
    [7.78,  0.08, 0.74, 0.94, 0.64, 0.12],
    [7.88,  1.45, 0.46, 0.52, 0.44, 0.10],
    [6.94, -1.16, 0.78, 0.96, 0.70, 0.12],
    [5.86, -1.24, 0.66, 0.84, 0.62, 0.14],
    // Smaller tumbled crag stones tucking fins & stairs seamlessly into mossy turf
    [6.15,  1.48, 0.30, 0.28, 0.28, 0.08],
    [7.46,  2.16, 0.36, 0.34, 0.34, 0.08],
    [6.82,  2.05, 0.28, 0.24, 0.26, 0.08],
    [5.28,  1.68, 0.30, 0.26, 0.28, 0.08],
  ];
  boulderSpecs.forEach(([bx, bz, sx, sy, sz, sink], i) => {
    const bGeo = track(createFracturedRockGeo(1.0, 9100 + i * 37, 3, 0.64));
    const bMesh = new THREE.Mesh(bGeo, cragRockMat);
    const by = getTerrainHeight(bx, bz) - sink;
    bMesh.position.set(bx, by + sy * 0.34, bz);
    bMesh.scale.set(sx, sy, sz);
    bMesh.rotation.set((rng() - 0.5) * 0.32, rng() * Math.PI * 2, (rng() - 0.5) * 0.32);
    bMesh.castShadow = true;
    bMesh.receiveShadow = true;
    cragGroup.add(bMesh);
  });

  // 8 weathered mossy fieldstone steps curving organically down from rocket engine base to meadow path!
  const stepMat = applyTriplanarPBR(
    track(
      new THREE.MeshStandardMaterial({
        color: 0xa69d8b,
        roughness: 0.91,
        metalness: 0.02,
        envMapIntensity: 0.32,
      })
    ),
    {
      procMode: 'rock',
      scale: 2.0,
      bumpStrength: 0.92,
      pbrNormalScale: 0.94,
      pbrGain: 1.08,
      topMoss: 0.22,
      mossSlope: 0.68,
      microGrain: 0.34,
      groundBlend: 0.58,
      groundBlendHeight: 0.06,
      pbrSet: textures.pbr.naturalStone,
    }
  );
  const stepCount = 8;
  for (let s = 0; s < stepCount; s++) {
    const f = s / (stepCount - 1);
    const sx = 6.22 - f * 0.64 + Math.sin(f * Math.PI) * 0.14;
    const sz = 1.04 + f * 1.72;
    const sy = getTerrainHeight(sx, sz) + 0.025;
    const sw = 0.86 + f * 0.20 + (rng() - 0.5) * 0.08;
    const stGeo = track(new THREE.BoxGeometry(sw, 0.095, 0.22));
    const stMesh = new THREE.Mesh(stGeo, stepMat);
    stMesh.position.set(sx, sy, sz);
    stMesh.rotation.set((rng() - 0.5) * 0.04, -0.34 + f * 0.18 + (rng() - 0.5) * 0.06, (rng() - 0.5) * 0.04);
    stMesh.castShadow = true;
    stMesh.receiveShadow = true;
    cragGroup.add(stMesh);
  }
  scene.add(cragGroup);

  // =========================================================================
  // 8. REAL 3D SCULPTED VEINED BOTANICAL IVY OVERGROWTH (2 draw calls: stems + 3-lobed veined sprigs!)
  // =========================================================================
  {
    const ivyRng = mulberry32(61423);
    const stemMat = track(
      new THREE.MeshStandardMaterial({
        color: 0x3b3324,
        roughness: 0.92,
        metalness: 0.0,
      })
    );
    const ivySprigGeo = track(createBotanicalIvySprigGeo());
    const ivyLeafMat = createBotanicalIvyLeafMaterial(track);

    const ivyMats: THREE.Matrix4[] = [];
    const ivyCols: THREE.Color[] = [];
    const stemGeos: THREE.BufferGeometry[] = [];
    const dummy = new THREE.Object3D();
    const zAxis = new THREE.Vector3(0, 0, 1);
    const outN = new THREE.Vector3();
    const tmpQ = new THREE.Quaternion();
    const jitE = new THREE.Euler();
    const jitQ = new THREE.Quaternion();

    // Keep glowing window panes & hatch doors cleanly unobstructed by ivy!
    const nearWindow = (y: number, th: number): boolean => {
      const wrapD = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
      if (Math.abs(y - 4.42) < 0.28 && wrapD(th, -0.05) < 0.36) return true; // upper glowing window
      if (Math.abs(y - 3.48) < 0.30 && wrapD(th, -0.15) < 0.34) return true; // mid glowing window
      if (Math.abs(y - 1.44) < 0.46 && wrapD(th, -0.18) < 0.30) return true; // lower front door
      if (Math.abs(y - 4.32) < 0.42 && wrapD(th, 0.88) < 0.38) return true;  // upper-right awning door!
      if (Math.abs(y - 2.40) < 0.42 && wrapD(th, 0.45) < 0.34) return true;  // mid-right hatch door!
      return false;
    };

    interface IvyZone {
      yTop: number;
      yBot: number;
      thMin: number;
      thMax: number;
      stems: number;
      hanging?: boolean;
      outOffset?: number;
      sprigsPerStep?: number;
    }

    // Five natural English ivy overgrowth curtains tuned tightly to crop_rocket.png:
    const zones: IvyZone[] = [
      // Zone A: Delicate thin ivy runner climbing along the far-left edge of the nose cone
      { yTop: 5.56, yBot: 4.66, thMin: -1.32, thMax: -0.78, stems: 3, sprigsPerStep: 2 },
      // Zone B: Lush emerald cascade draping between upper window & upper-right door down over spiral stairs
      { yTop: 4.24, yBot: 2.94, thMin: 0.14, thMax: 0.72, stems: 10, sprigsPerStep: 3 },
      // Zone C: Restrained left-flank tendrils creeping down below the viewing balcony onto the left fin
      { yTop: 3.62, yBot: 1.40, thMin: -1.26, thMax: -0.58, stems: 6, sprigsPerStep: 2 },
      // Zone D: Dense hanging ivy curtain spilling below mid-right landing behind the front-right fin
      { yTop: 2.04, yBot: 0.50, thMin: 0.24, thMax: 0.90, stems: 9, hanging: true, outOffset: 0.08, sprigsPerStep: 3 },
      // Zone E: Rear-flank climbing vines for 360° visual richness
      { yTop: 4.35, yBot: 1.55, thMin: 2.10, thMax: 3.40, stems: 5, sprigsPerStep: 2 },
    ];

    for (const z of zones) {
      for (let s = 0; s < z.stems; s++) {
        const frac = z.stems === 1 ? 0.5 : s / (z.stems - 1);
        const thBase = z.thMin + (z.thMax - z.thMin) * frac + (ivyRng() - 0.5) * 0.08;
        const y0 = z.yTop - ivyRng() * 0.18;
        const y1 = z.yBot + ivyRng() * 0.28;
        const pts: THREE.Vector3[] = [];
        const segs = 13;
        const swayPhase = ivyRng() * Math.PI * 2;
        const perStep = z.sprigsPerStep ?? 3;

        for (let k = 0; k <= segs; k++) {
          const t = k / segs;
          const y = y0 + (y1 - y0) * t;
          const th = thBase + Math.sin(t * 5.0 + swayPhase) * 0.10;
          const rHull = rocketRadiusAtY(y);
          const rOut = z.hanging
            ? rHull + (z.outOffset ?? 0.05) + Math.sin(t * Math.PI) * 0.12
            : rHull + 0.024 + (ivyRng() - 0.5) * 0.012;
          pts.push(new THREE.Vector3(Math.sin(th) * rOut, y, Math.cos(th) * rOut));

          if (!nearWindow(y, th)) {
            for (let c = 0; c < perStep; c++) {
              const jTh = th + (ivyRng() - 0.5) * 0.11;
              const jY = y + (ivyRng() - 0.5) * 0.09;
              const jR = rOut + 0.015 + ivyRng() * 0.038;
              outN.set(Math.sin(jTh), 0.12, Math.cos(jTh)).normalize();
              tmpQ.setFromUnitVectors(zAxis, outN);
              jitE.set((ivyRng() - 0.5) * 0.65, (ivyRng() - 0.5) * 0.65, (ivyRng() - 0.5) * 1.1);
              jitQ.setFromEuler(jitE);
              tmpQ.multiply(jitQ);

              dummy.position.set(Math.sin(jTh) * jR, jY, Math.cos(jTh) * jR);
              dummy.quaternion.copy(tmpQ);
              const sc = (0.95 + ivyRng() * 0.58) * (1.0 - t * 0.18);
              dummy.scale.set(sc, sc * (0.95 + ivyRng() * 0.25), sc);
              dummy.updateMatrix();
              ivyMats.push(dummy.matrix.clone());
              // Restrained dark English-ivy forest-olive tones matching crop_rocket.png
              ivyCols.push(
                new THREE.Color().setHSL(
                  0.235 + ivyRng() * 0.042,
                  0.42 + ivyRng() * 0.14,
                  0.15 + (1 - t) * 0.08 + ivyRng() * 0.05
                )
              );
            }
          }
        }
        const curve = new THREE.CatmullRomCurve3(pts);
        stemGeos.push(new THREE.TubeGeometry(curve, 14, 0.012, 4, false));
      }
    }

    if (stemGeos.length > 0) {
      const mergedStems = mergeGeometries(stemGeos, false);
      for (const g of stemGeos) g.dispose();
      if (mergedStems) {
        track(mergedStems);
        const stemMesh = new THREE.Mesh(mergedStems, stemMat);
        stemMesh.name = 'rocketIvyStems';
        group.add(stemMesh);
      }
    }

    const ivyInst = new THREE.InstancedMesh(ivySprigGeo, ivyLeafMat, ivyMats.length);
    ivyInst.name = 'rocketIvySculptedLeaves';
    ivyInst.castShadow = false;
    ivyInst.receiveShadow = true;
    for (let i = 0; i < ivyMats.length; i++) {
      ivyInst.setMatrixAt(i, ivyMats[i]);
      ivyInst.setColorAt(i, ivyCols[i]);
    }
    ivyInst.instanceMatrix.needsUpdate = true;
    if (ivyInst.instanceColor) ivyInst.instanceColor.needsUpdate = true;
    group.add(ivyInst);
  }

  // =========================================================================
  // 9. WARM MODERN GARDEN PATH BOLLARD LIGHTS
  // =========================================================================
  const bollardLampMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffe4aa,
      emissive: new THREE.Color(0xffb44a),
      emissiveIntensity: 2.2,
      roughness: 0.22,
    })
  );
  const bollardBodyMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x453528,
      roughness: 0.72,
      metalness: 0.35,
    })
  );
  const bollardSpots: Array<[number, number]> = [
    [4.65, 2.38],
    [5.35, 3.68],
    [7.25, 4.92],
    [-0.52, 2.15],
  ];
  const bollardLights: THREE.PointLight[] = [];
  const bollardGroup = new THREE.Group();
  bollardGroup.name = 'modernPathBollards';
  for (let i = 0; i < bollardSpots.length; i++) {
    const [bx, bz] = bollardSpots[i];
    const by = getTerrainHeight(bx, bz);
    const post = new THREE.Mesh(track(new THREE.CylinderGeometry(0.040, 0.046, 0.34, 8)), bollardBodyMat);
    post.position.set(bx, by + 0.14, bz);
    post.castShadow = true;
    bollardGroup.add(post);
    const glow = new THREE.Mesh(track(new THREE.CylinderGeometry(0.042, 0.042, 0.092, 8)), bollardLampMat);
    glow.position.set(bx, by + 0.33, bz);
    bollardGroup.add(glow);
    const cap = new THREE.Mesh(track(new THREE.CylinderGeometry(0.050, 0.050, 0.026, 8)), bollardBodyMat);
    cap.position.set(bx, by + 0.39, bz);
    bollardGroup.add(cap);
    if (i === 0 || i === 1) {
      const pt = new THREE.PointLight(0xffa642, 0.22, 2.2, 2.0);
      pt.position.set(bx, by + 0.42, bz);
      bollardGroup.add(pt);
      bollardLights.push(pt);
    }
  }
  scene.add(bollardGroup);
  mergeStaticRocketMeshes(bollardGroup, track);

  const chimneyTopWorld = new THREE.Vector3(stackX, stackBaseY + stackH + 0.06, stackZ).applyMatrix4(
    group.matrixWorld
  );

  const rocketCabinLight = new THREE.PointLight(0xff9c3e, 0.32, 3.6, 2.0);
  rocketCabinLight.position.set(0.0, 2.6, 1.45);
  group.add(rocketCabinLight);

  mergeStaticRocketMeshes(group, track);
  mergeStaticRocketMeshes(cragGroup, track);

  let nightAmt = 0;

  return {
    group,
    chimneyTopWorld,
    rocketRadiusAtY,
    setNight: (nightE: number) => {
      nightAmt = nightE;
      windowGlowMat.emissiveIntensity = 1.65 + nightE * 2.75;
      bollardLampMat.emissiveIntensity = 2.2 + nightE * 3.8;
      rocketCabinLight.intensity = 0.32 + nightE * 3.4;
      rocketCabinLight.distance = 3.6 + nightE * 3.2;
      for (const bl of bollardLights) {
        bl.intensity = 0.22 + nightE * 2.4;
        bl.distance = 2.2 + nightE * 2.2;
      }
    },
    update: (time: number, _dt: number) => {
      const flicker = 1.0 + Math.sin(time * 2.4) * 0.03 + Math.cos(time * 4.1) * 0.015;
      rocketCabinLight.intensity = (0.32 + nightAmt * 3.4) * flicker;
    },
  };
}
