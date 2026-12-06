// Rocket tower procedural hull/fin/hatch/glow textures and static mesh merger.
import * as THREE from 'three';
import { type PaintCanvas, stackPaintRows, toHtmlCanvas } from '../paintCanvas';
import { takePaint } from '../paintBake';
import { mergeIndexed, mergePart } from '../mergeParts';
import { fbm2D } from '../noise';

/** The hull maps, painted in two row halves (in the paint workers, or here) and stacked. */
export function createRocketHullTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T,
  [col, normCanvas, rgh, mtl]: PaintCanvas[] = stackPaintRows(takePaint({ type: 'rocketHullTop' }), takePaint({ type: 'rocketHullBottom' }))
): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  metalnessMap: THREE.CanvasTexture;
} {
  const prep = (c: PaintCanvas, srgb: boolean) => {
    const t = track(new THREE.CanvasTexture(toHtmlCanvas(c)));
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
    map: prep(col, true),
    normalMap: prep(normCanvas, false),
    roughnessMap: prep(rgh, false),
    metalnessMap: prep(mtl, false),
  };
}

/** The fin maps from paintRocketFins() (baked in the paint worker, or painted here). */
export function createWeatheredFinTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T,
  [c, normC, rc]: PaintCanvas[] = takePaint({ type: 'rocketFins' })
): { map: THREE.CanvasTexture; normalMap: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture } {
  const map = track(new THREE.CanvasTexture(toHtmlCanvas(c)));
  map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  map.needsUpdate = true;

  const normalMap = track(new THREE.CanvasTexture(toHtmlCanvas(normC)));
  normalMap.wrapS = normalMap.wrapT = THREE.ClampToEdgeWrapping;
  normalMap.anisotropy = 8;
  normalMap.needsUpdate = true;

  const roughnessMap = track(new THREE.CanvasTexture(toHtmlCanvas(rc)));
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.ClampToEdgeWrapping;
  roughnessMap.anisotropy = 8;
  roughnessMap.needsUpdate = true;

  return { map, normalMap, roughnessMap };
}

/** The hatch maps from paintHatchSteel() (baked in the paint worker, or painted here). */
export function createHatchSteelTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T,
  [c, normC, rc]: PaintCanvas[] = takePaint({ type: 'hatchSteel' })
): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const map = track(new THREE.CanvasTexture(toHtmlCanvas(c)));
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  map.needsUpdate = true;

  const normalMap = track(new THREE.CanvasTexture(toHtmlCanvas(normC)));
  normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.anisotropy = 8;
  normalMap.needsUpdate = true;

  const roughnessMap = track(new THREE.CanvasTexture(toHtmlCanvas(rc)));
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.anisotropy = 8;
  roughnessMap.needsUpdate = true;

  return { map, normalMap, roughnessMap };
}

/**
 * Procedural warm cozy cabin window glass texture with realistic amber interior depth gradient
 * (luminous golden hearth core, rich amber-brown corners so window mullions pop cleanly in daylight!).
 */
export function createRocketWindowGlowTexture(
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
      const dy = (v - 0.44) * 2.0;
      const rad = Math.hypot(dx * 0.88, dy);
      const core = Math.exp(-rad * rad * 1.65);
      // Warm amber hearth core fading smoothly into deep cozy honey-brown corners (matches REF 185,131,70)
      const warm = 0.36 + 0.64 * core + (fbm2D(u * 5.0, v * 5.0, 2, 811) - 0.5) * 0.07;
      const idx = (y * S + x) * 4;
      img.data[idx] = Math.max(0, Math.min(255, Math.round((0.52 + warm * 0.48) * 255)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.round((0.28 + warm * 0.56) * 255)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.round((0.08 + core * 0.44) * 255)));
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function mergeStaticRocketMeshes(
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
      const g = mergePart(m.geometry);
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
    const merged = mergeIndexed(geos, false);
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
 * A generator: each `yield` lets the async build repaint, instead of one ~85 ms freeze
 * (measured 2026-12-04).
 */
