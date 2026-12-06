import * as THREE from 'three';
import { look } from '../look/layer';
import type { LambertUseId, StandardUseId, TriplanarUseId } from '../look/atlas/uses';
import type { PbrMapPixel, PbrMapsOptions, PbrMapsResult } from './variantApi';

type MaterialUseId = TriplanarUseId | StandardUseId | LambertUseId;

/**
 * Finds an existing scene material by atlas use id (e.g. 'castle.stepRock'), atlas material id
 * (e.g. 'stone.buriedFieldRock'), or material.name, and returns a clone that preserves any custom
 * onBeforeCompile shader hooks (such as triplanar PBR and terrain ground-blending).
 */
export function cloneSceneLookMaterial(
  scene: THREE.Scene,
  id: string,
  opts?: { color?: THREE.ColorRepresentation; roughness?: number }
): THREE.Material {
  let found: THREE.Material | null = null;
  const check = (m: THREE.Material | null | undefined): boolean => {
    if (!m) return false;
    const use = m.userData?.lookUse as MaterialUseId | undefined;
    if (use === id || m.name === id || m.userData?.foliageKind === id) return true;
    if (use) {
      try {
        if (look(use).material === id) return true;
      } catch {
        // Ignore unknown use ids.
      }
    }
    return false;
  };

  scene.traverse((obj) => {
    if (found) return;
    const mat = (obj as THREE.Mesh).material;
    if (!mat) return;
    if (Array.isArray(mat)) {
      for (const m of mat) {
        if (check(m)) {
          found = m;
          return;
        }
      }
    } else if (check(mat)) {
      found = mat;
    }
  });

  if (!found) throw new Error(`material: no loaded scene material matching "${id}"`);
  const src = found as THREE.Material;
  const clone = src.clone();
  // THREE.Material.copy() does not copy onBeforeCompile or customProgramCacheKey.
  clone.onBeforeCompile = src.onBeforeCompile;
  clone.customProgramCacheKey = src.customProgramCacheKey;
  clone.userData = { ...src.userData };
  if (opts?.color !== undefined && 'color' in clone) {
    (clone as THREE.MeshStandardMaterial).color?.set(opts.color);
  }
  if (opts?.roughness !== undefined && 'roughness' in clone) {
    (clone as THREE.MeshStandardMaterial).roughness = opts.roughness;
  }
  clone.needsUpdate = true;
  return clone;
}

/**
 * Generates albedo, roughness, and Sobel tangent-space normal CanvasTextures from a pixel callback.
 * Eliminates repetitive canvas/normal-baking boilerplate in procedural prop variants.
 */
export function buildPbrMaps(
  size: number,
  sample: (u: number, v: number, x: number, y: number) => PbrMapPixel,
  opts: PbrMapsOptions = {}
): PbrMapsResult {
  const W = size;
  const H = size;
  const normalStrength = opts.normalStrength ?? 3.8;
  const wrapS = opts.wrapS === 'clamp' ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  const wrapT = opts.wrapT === 'repeat' ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  const repeatS = wrapS === THREE.RepeatWrapping;
  const repeatT = wrapT === THREE.RepeatWrapping;

  const cCanvas = document.createElement('canvas');
  cCanvas.width = W;
  cCanvas.height = H;
  const cCtx = cCanvas.getContext('2d')!;
  const cImg = cCtx.createImageData(W, H);

  const rCanvas = document.createElement('canvas');
  rCanvas.width = W;
  rCanvas.height = H;
  const rCtx = rCanvas.getContext('2d')!;
  const rImg = rCtx.createImageData(W, H);

  const height = new Float32Array(W * H);
  const rgb = new Float32Array(W * H * 3);
  let maxRgb = 0;

  for (let y = 0; y < H; y++) {
    const v = 1 - y / Math.max(1, H - 1);
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const p = sample(u, v, x, y);
      const px = y * W + x;
      const rIdx = px * 3;
      rgb[rIdx] = p.r;
      rgb[rIdx + 1] = p.g;
      rgb[rIdx + 2] = p.b;
      if (p.r > maxRgb) maxRgb = p.r;
      if (p.g > maxRgb) maxRgb = p.g;
      if (p.b > maxRgb) maxRgb = p.b;

      const idx = px * 4;
      const rv = Math.max(0, Math.min(255, Math.round((p.rough ?? 0.88) * 255)));
      rImg.data[idx] = rv;
      rImg.data[idx + 1] = rv;
      rImg.data[idx + 2] = rv;
      rImg.data[idx + 3] = 255;

      height[px] = p.height ?? 0.5;
    }
  }

  // Accept both 0..1 and 0..255 RGB conventions seamlessly.
  const rgbScale = maxRgb > 0 && maxRgb <= 1.0 ? 255 : 1;
  for (let i = 0; i < W * H; i++) {
    const rIdx = i * 3;
    const idx = i * 4;
    cImg.data[idx] = Math.max(0, Math.min(255, Math.round(rgb[rIdx] * rgbScale)));
    cImg.data[idx + 1] = Math.max(0, Math.min(255, Math.round(rgb[rIdx + 1] * rgbScale)));
    cImg.data[idx + 2] = Math.max(0, Math.min(255, Math.round(rgb[rIdx + 2] * rgbScale)));
    cImg.data[idx + 3] = 255;
  }
  cCtx.putImageData(cImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const nCanvas = document.createElement('canvas');
  nCanvas.width = W;
  nCanvas.height = H;
  const nCtx = nCanvas.getContext('2d')!;
  const nImg = nCtx.createImageData(W, H);

  for (let y = 0; y < H; y++) {
    const ym = repeatT ? (y - 1 + H) % H : Math.max(0, y - 1);
    const yp = repeatT ? (y + 1) % H : Math.min(H - 1, y + 1);
    for (let x = 0; x < W; x++) {
      const xm = repeatS ? (x - 1 + W) % W : Math.max(0, x - 1);
      const xp = repeatS ? (x + 1) % W : Math.min(W - 1, x + 1);
      const tl = height[ym * W + xm];
      const t = height[ym * W + x];
      const tr = height[ym * W + xp];
      const l = height[y * W + xm];
      const r = height[y * W + xp];
      const bl = height[yp * W + xm];
      const b = height[yp * W + x];
      const br = height[yp * W + xp];

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * normalStrength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * normalStrength;
      const inv = 1 / Math.hypot(dx, dy, 1.0);
      const idx = (y * W + x) * 4;
      nImg.data[idx] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
      nImg.data[idx + 1] = Math.round((dy * inv * 0.5 + 0.5) * 255);
      nImg.data[idx + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      nImg.data[idx + 3] = 255;
    }
  }
  nCtx.putImageData(nImg, 0, 0);

  const map = new THREE.CanvasTexture(cCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = wrapS;
  map.wrapT = wrapT;
  map.anisotropy = 4;

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.wrapS = wrapS;
  roughnessMap.wrapT = wrapT;

  const normalMap = new THREE.CanvasTexture(nCanvas);
  normalMap.wrapS = wrapS;
  normalMap.wrapT = wrapT;
  normalMap.anisotropy = 4;

  return { map, roughnessMap, normalMap };
}
