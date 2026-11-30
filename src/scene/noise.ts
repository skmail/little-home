// Deterministic PRNG & procedural noise utilities

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hash2(ix: number, iy: number, seed = 1337): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) | 0;
  n = Math.imul(n, 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function valueNoise2D(x: number, y: number, seed = 1337): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);

  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

export function fbm2D(x: number, y: number, octaves = 4, seed = 1337): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    value += amp * valueNoise2D(x * freq, y * freq, seed + i * 97);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return value / norm;
}

export function ridged2D(x: number, y: number, octaves = 4, seed = 7919): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = valueNoise2D(x * freq, y * freq, seed + i * 131);
    const r = 1 - Math.abs(n * 2 - 1);
    value += amp * r * r;
    norm += amp;
    amp *= 0.5;
    freq *= 2.07;
  }
  return value / norm;
}

// Worley F1 on a cell grid that repeats every `period` cells in x, for fields wrapped round a cylinder.
// Returns the distance to the nearest feature point (in cells); out[0] receives that point's hash,
// which callers use as a per-lump random value.
export function cellular2DWrapped(x: number, y: number, period: number, seed: number, out: number[]): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let best = 9;
  let bestId = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = ix + dx;
      const cy = iy + dy;
      const wx = ((cx % period) + period) % period;
      const d = Math.hypot(cx + hash2(wx, cy, seed) - x, cy + hash2(wx, cy, seed + 53) - y);
      if (d < best) {
        best = d;
        bestId = hash2(wx, cy, seed + 101);
      }
    }
  }
  out[0] = bestId;
  return best;
}

// Distance to a polyline in XZ plane, returning { dist, t (0..1), closestX, closestZ }
export function distanceToPolyline(
  x: number,
  z: number,
  pts: ReadonlyArray<[number, number]>
): { dist: number; t: number; cx: number; cz: number } {
  let bestD2 = Infinity;
  let bestT = 0;
  let bestCx = pts[0][0];
  let bestCz = pts[0][1];
  const segCount = pts.length - 1;
  for (let i = 0; i < segCount; i++) {
    const ax = pts[i][0];
    const az = pts[i][1];
    const bx = pts[i + 1][0];
    const bz = pts[i + 1][1];
    const abx = bx - ax;
    const abz = bz - az;
    const len2 = abx * abx + abz * abz;
    const u = len2 > 1e-8 ? clamp(((x - ax) * abx + (z - az) * abz) / len2, 0, 1) : 0;
    const cx = ax + abx * u;
    const cz = az + abz * u;
    const dx = x - cx;
    const dz = z - cz;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestT = (i + u) / segCount;
      bestCx = cx;
      bestCz = cz;
    }
  }
  return { dist: Math.sqrt(bestD2), t: bestT, cx: bestCx, cz: bestCz };
}
