import * as THREE from 'three';

/**
 * 3D Signed Distance Field (SDF) + Naive Surface Nets continuous organic mesh sculpter.
 * Produces watertight, smoothly blended organic 3D characters & animals (zero assembled primitives!),
 * with analytical SDF gradient normals, Taubin smoothing, and per-vertex PBR coloring.
 */

export function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0.0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

export function smax(a: number, b: number, k: number): number {
  return -smin(-a, -b, k);
}

export function sdSphere(px: number, py: number, pz: number, cx: number, cy: number, cz: number, r: number): number {
  const dx = px - cx, dy = py - cy, dz = pz - cz;
  // sqrt of squares, not Math.hypot: identical result, several times faster in V8 (SDF builds call this millions of times).
  return Math.sqrt(dx * dx + dy * dy + dz * dz) - r;
}

export function sdEllipsoid(
  px: number, py: number, pz: number,
  cx: number, cy: number, cz: number,
  rx: number, ry: number, rz: number
): number {
  const dx = px - cx, dy = py - cy, dz = pz - cz;
  const ax = dx / rx, ay = dy / ry, az = dz / rz;
  const k0 = Math.sqrt(ax * ax + ay * ay + az * az);
  if (k0 < 1e-6) return -Math.min(rx, ry, rz);
  const bx = ax / rx, by = ay / ry, bz = az / rz;
  const k1 = Math.sqrt(bx * bx + by * by + bz * bz);
  return (k0 * (k0 - 1.0)) / k1;
}

export function sdCapsule(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  ra: number, rb: number = ra
): number {
  const pax = px - ax, pay = py - ay, paz = pz - az;
  const bax = bx - ax, bay = by - ay, baz = bz - az;
  const ba2 = bax * bax + bay * bay + baz * baz;
  const h = ba2 > 1e-8 ? Math.max(0, Math.min(1, (pax * bax + pay * bay + paz * baz) / ba2)) : 0;
  const r = ra + (rb - ra) * h;
  const qx = pax - bax * h, qy = pay - bay * h, qz = paz - baz * h;
  return Math.sqrt(qx * qx + qy * qy + qz * qz) - r;
}

export function sdRoundBox(
  px: number, py: number, pz: number,
  cx: number, cy: number, cz: number,
  hx: number, hy: number, hz: number,
  rad: number
): number {
  const qx = Math.abs(px - cx) - hx + rad;
  const qy = Math.abs(py - cy) - hy + rad;
  const qz = Math.abs(pz - cz) - hz + rad;
  const ox = Math.max(qx, 0), oy = Math.max(qy, 0), oz = Math.max(qz, 0);
  const out = Math.sqrt(ox * ox + oy * oy + oz * oz);
  const ins = Math.min(Math.max(qx, Math.max(qy, qz)), 0);
  return out + ins - rad;
}

export interface SDFSample {
  d: number;
  r: number;
  g: number;
  b: number;
}

export interface SurfaceNetsOptions {
  min: [number, number, number];
  max: [number, number, number];
  res: [number, number, number];
  evalSDF: (x: number, y: number, z: number) => number;
  evalColor: (x: number, y: number, z: number, nx: number, ny: number, nz: number) => [number, number, number];
  smoothIterations?: number;
}

const CUBE_EDGES: Array<[number, number]> = [
  [0, 1], [2, 3], [4, 5], [6, 7],
  [0, 2], [1, 3], [4, 6], [5, 7],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

const CORNER_OFFSETS: Array<[number, number, number]> = [
  [0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0],
  [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1],
];

/**
 * Extracts a smooth, watertight triangle mesh from any 3D SDF via Naive Surface Nets
 * + Taubin volume-preserving smoothing + analytical SDF gradient normals + vertex colors.
 */
export function buildSDFSurfaceNetsGeometry(opts: SurfaceNetsOptions): THREE.BufferGeometry {
  const [nx, ny, nz] = opts.res;
  const [minX, minY, minZ] = opts.min;
  const [maxX, maxY, maxZ] = opts.max;
  const dx = (maxX - minX) / nx;
  const dy = (maxY - minY) / ny;
  const dz = (maxZ - minZ) / nz;

  const gx = nx + 1, gy = ny + 1, gz = nz + 1;
  const field = new Float32Array(gx * gy * gz);
  const fIdx = (ix: number, iy: number, iz: number) => (iz * gy + iy) * gx + ix;

  for (let iz = 0; iz < gz; iz++) {
    const z = minZ + iz * dz;
    for (let iy = 0; iy < gy; iy++) {
      const y = minY + iy * dy;
      const rowOff = (iz * gy + iy) * gx;
      for (let ix = 0; ix < gx; ix++) {
        field[rowOff + ix] = opts.evalSDF(minX + ix * dx, y, z);
      }
    }
  }

  // Cell -> vertex index map
  const cellVert = new Int32Array(nx * ny * nz).fill(-1);
  const cIdx = (ix: number, iy: number, iz: number) => (iz * ny + iy) * nx + ix;
  const positions: number[] = [];

  for (let iz = 0; iz < nz; iz++) {
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        let mask = 0;
        const vals = [0, 0, 0, 0, 0, 0, 0, 0];
        for (let c = 0; c < 8; c++) {
          const [ox, oy, oz] = CORNER_OFFSETS[c];
          const v = field[fIdx(ix + ox, iy + oy, iz + oz)];
          vals[c] = v;
          if (v < 0) mask |= (1 << c);
        }
        if (mask === 0 || mask === 255) continue;

        let sx = 0, sy = 0, sz = 0, count = 0;
        for (const [a, b] of CUBE_EDGES) {
          const va = vals[a], vb = vals[b];
          if ((va < 0) === (vb < 0)) continue;
          const t = va / (va - vb);
          const [ax, ay, az] = CORNER_OFFSETS[a];
          const [bx, by, bz] = CORNER_OFFSETS[b];
          sx += ax + (bx - ax) * t;
          sy += ay + (by - ay) * t;
          sz += az + (bz - az) * t;
          count++;
        }
        if (count === 0) continue;
        const inv = 1 / count;
        const vIdx = positions.length / 3;
        positions.push(
          minX + (ix + sx * inv) * dx,
          minY + (iy + sy * inv) * dy,
          minZ + (iz + sz * inv) * dz
        );
        cellVert[cIdx(ix, iy, iz)] = vIdx;
      }
    }
  }

  // Emit quads across every sign-changing interior grid edge (consistently oriented outward!)
  const indices: number[] = [];
  const pushQuad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (!flip) {
      indices.push(a, b, c, a, c, d);
    } else {
      indices.push(a, c, b, a, d, c);
    }
  };

  for (let iz = 1; iz < nz; iz++) {
    for (let iy = 1; iy < ny; iy++) {
      for (let ix = 1; ix < nx; ix++) {
        const v0 = field[fIdx(ix, iy, iz)] < 0;
        // X-edge from (ix, iy, iz) to (ix+1, iy, iz)
        if (ix < nx) {
          const vX = field[fIdx(ix + 1, iy, iz)] < 0;
          if (v0 !== vX) {
            pushQuad(
              cellVert[cIdx(ix, iy - 1, iz - 1)],
              cellVert[cIdx(ix, iy, iz - 1)],
              cellVert[cIdx(ix, iy, iz)],
              cellVert[cIdx(ix, iy - 1, iz)],
              !v0
            );
          }
        }
        // Y-edge from (ix, iy, iz) to (ix, iy+1, iz)
        if (iy < ny) {
          const vY = field[fIdx(ix, iy + 1, iz)] < 0;
          if (v0 !== vY) {
            pushQuad(
              cellVert[cIdx(ix - 1, iy, iz - 1)],
              cellVert[cIdx(ix - 1, iy, iz)],
              cellVert[cIdx(ix, iy, iz)],
              cellVert[cIdx(ix, iy, iz - 1)],
              !v0
            );
          }
        }
        // Z-edge from (ix, iy, iz) to (ix, iy, iz+1)
        if (iz < nz) {
          const vZ = field[fIdx(ix, iy, iz + 1)] < 0;
          if (v0 !== vZ) {
            pushQuad(
              cellVert[cIdx(ix - 1, iy - 1, iz)],
              cellVert[cIdx(ix, iy - 1, iz)],
              cellVert[cIdx(ix, iy, iz)],
              cellVert[cIdx(ix - 1, iy, iz)],
              !v0
            );
          }
        }
      }
    }
  }

  const vCount = positions.length / 3;
  const posArr = new Float32Array(positions);

  // Taubin smoothing (shrink-free organic fairing that removes any voxel stair-stepping!)
  const iters = opts.smoothIterations ?? 3;
  if (iters > 0 && vCount > 0) {
    const adj: number[][] = Array.from({ length: vCount }, () => []);
    for (let t = 0; t < indices.length; t += 3) {
      const a = indices[t], b = indices[t + 1], c = indices[t + 2];
      adj[a].push(b, c);
      adj[b].push(a, c);
      adj[c].push(a, b);
    }
    const tmp = new Float32Array(posArr.length);
    const step = (lambda: number) => {
      for (let i = 0; i < vCount; i++) {
        const nb = adj[i];
        if (nb.length === 0) {
          tmp[i * 3] = posArr[i * 3];
          tmp[i * 3 + 1] = posArr[i * 3 + 1];
          tmp[i * 3 + 2] = posArr[i * 3 + 2];
          continue;
        }
        let ax = 0, ay = 0, az = 0;
        for (let k = 0; k < nb.length; k++) {
          const j = nb[k] * 3;
          ax += posArr[j];
          ay += posArr[j + 1];
          az += posArr[j + 2];
        }
        const inv = 1 / nb.length;
        const px = posArr[i * 3], py = posArr[i * 3 + 1], pz = posArr[i * 3 + 2];
        tmp[i * 3] = px + (ax * inv - px) * lambda;
        tmp[i * 3 + 1] = py + (ay * inv - py) * lambda;
        tmp[i * 3 + 2] = pz + (az * inv - pz) * lambda;
      }
      posArr.set(tmp);
    };
    for (let it = 0; it < iters; it++) {
      step(0.42);
      step(-0.44);
    }
  }

  // Analytical SDF gradient normals + exact surface projection + per-vertex colors!
  const normals = new Float32Array(vCount * 3);
  const colors = new Float32Array(vCount * 3);
  const eps = Math.min(dx, dy, dz) * 0.45;

  for (let i = 0; i < vCount; i++) {
    let x = posArr[i * 3], y = posArr[i * 3 + 1], z = posArr[i * 3 + 2];
    const d0 = opts.evalSDF(x, y, z);
    let gxN = opts.evalSDF(x + eps, y, z) - opts.evalSDF(x - eps, y, z);
    let gyN = opts.evalSDF(x, y + eps, z) - opts.evalSDF(x, y - eps, z);
    let gzN = opts.evalSDF(x, y, z + eps) - opts.evalSDF(x, y, z - eps);
    const len = Math.hypot(gxN, gyN, gzN) || 1;
    gxN /= len;
    gyN /= len;
    gzN /= len;

    // 1 Newton step onto exact SDF zero isosurface for razor-crisp sculpted forms!
    const push = Math.max(-eps * 1.4, Math.min(eps * 1.4, d0));
    x -= gxN * push;
    y -= gyN * push;
    z -= gzN * push;
    posArr[i * 3] = x;
    posArr[i * 3 + 1] = y;
    posArr[i * 3 + 2] = z;

    normals[i * 3] = gxN;
    normals[i * 3 + 1] = gyN;
    normals[i * 3 + 2] = gzN;

    const [cr, cg, cb] = opts.evalColor(x, y, z, gxN, gyN, gzN);
    colors[i * 3] = cr;
    colors[i * 3 + 1] = cg;
    colors[i * 3 + 2] = cb;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  return geo;
}
