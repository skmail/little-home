// Shared OffscreenCanvas/HTMLCanvasElement helpers for procedural texture workers.
export type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
export type AnyCtx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface RawTextureData {
  width: number;
  height: number;
  data: Uint8Array;
  srgb: boolean;
  repeat: [number, number];
  clamp?: boolean;
}

export interface TextureMaps {
  map: RawTextureData;
  bump?: RawTextureData;
}

export function makeCanvas(w: number, h: number): [AnyCanvas, AnyCtx2D] {
  if (typeof OffscreenCanvas !== 'undefined') {
    const c = new OffscreenCanvas(w, h);
    const ctx = c.getContext('2d');
    if (ctx) return [c, ctx];
  }
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

/** A canvas colour from a look value (sRGB bytes). */
export function rgb(c: readonly [number, number, number]): string {
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

/**
 * Dilates RGB from opaque texels into adjacent transparent (alpha=0) texels so GPU mipmaps
 * and bilinear filtering never bleed black (0,0,0) fringes into alpha-cutout foliage edges.
 */
export function bleedTransparentRGB(canvas: AnyCanvas, passes = 4): void {
  const ctx = canvas.getContext('2d') as AnyCtx2D | null;
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const alphaMask = new Uint8Array(w * h);
  let avgR = 0, avgG = 0, avgB = 0, avgCnt = 0;
  // Seed only from solidly opaque pixels (alpha >= 96) so semi-transparent AA fringes get clean RGB too.
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    if (d[o + 3] >= 96) {
      alphaMask[i] = 1;
      avgR += d[o];
      avgG += d[o + 1];
      avgB += d[o + 2];
      avgCnt++;
    }
  }

  const nextMask = new Uint8Array(alphaMask);
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        if (alphaMask[idx]) continue;
        let r = 0, g = 0, b = 0, cnt = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= w) continue;
            const nIdx = ny * w + nx;
            if (alphaMask[nIdx]) {
              const o = nIdx * 4;
              r += d[o];
              g += d[o + 1];
              b += d[o + 2];
              cnt++;
            }
          }
        }
        if (cnt > 0) {
          const o = idx * 4;
          d[o] = Math.round(r / cnt);
          d[o + 1] = Math.round(g / cnt);
          d[o + 2] = Math.round(b / cnt);
          nextMask[idx] = 1;
        }
      }
    }
    alphaMask.set(nextMask);
  }
  // Fill any remaining transparent pixels with the opaque mean RGB (alpha stays untouched)
  // so hardware mipmaps NEVER average foliage edges with black (0, 0, 0).
  if (avgCnt > 0) {
    const mr = Math.round(avgR / avgCnt);
    const mg = Math.round(avgG / avgCnt);
    const mb = Math.round(avgB / avgCnt);
    for (let i = 0; i < w * h; i++) {
      if (alphaMask[i]) continue;
      const o = i * 4;
      d[o] = mr;
      d[o + 1] = mg;
      d[o + 2] = mb;
    }
  }
  ctx.putImageData(img, 0, 0);
}

export function packCanvasRaw(
  canvas: AnyCanvas,
  { repeat = [1, 1], srgb = true, clamp = false }: { repeat?: [number, number]; srgb?: boolean; clamp?: boolean } = {}
): RawTextureData {
  const ctx = canvas.getContext('2d') as AnyCtx2D;
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength);
  return {
    width: canvas.width,
    height: canvas.height,
    data,
    repeat,
    srgb,
    clamp,
  };
}

