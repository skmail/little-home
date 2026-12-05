import * as THREE from 'three';

/**
 * The walker's eye stays out of the spruce crowns.
 *
 * A spruce tier is one continuous disc of boughs (vegetation.ts). The walker's push parts the boughs
 * left and right of the body (wind.ts), but the bough straight ahead never moves: moving it would tear
 * the disc. So at eye height nothing clears the bough in front of the face, and a few tenths of a unit
 * from the eye its needle texture is magnified ~10x into smears.
 *
 * Tiers at body level are not touched: they still part as the walker brushes into them. Only a tier
 * whose disc passes through eye height stops the walker, `MARGIN` outside the radius where it
 * crosses eye height. Moving in, the step toward the trunk eases off over `EASE`, so the walker slows
 * and stops instead of hitting a wall. Moving along or away is never held back, and nothing pushes the
 * walker out (a walker already inside only cannot go deeper), so the stop never pops the camera.
 */

/** How far outside a tier's eye-height radius the eye stops (world units; the eye is 0.5 above the feet). */
const MARGIN = 0.45;
/** Radial bands of the disc profile (read from the geometry). */
const BANDS = 16;
/** A band counts at eye height if the eye is within this of its vertices' height range (world units). */
const PAD = 0.03;
/** Width of the band outside `MARGIN` over which the step toward the trunk eases to zero. */
const EASE = 0.45;
const CELL = 1.0;

interface WindPushRing {
  crownPivot?: string;
}

export class SpruceCrownStop {
  private cx = new Float32Array(0);
  private cz = new Float32Array(0);
  /** Each tier's root height, vertical scale and horizontal scale (world). */
  private rootY = new Float32Array(0);
  private sy = new Float32Array(0);
  private sxz = new Float32Array(0);
  /** The disc's profile (local): per radial band, the lowest and highest vertex. */
  private readonly bandLo = new Float32Array(BANDS);
  private readonly bandHi = new Float32Array(BANDS);
  private bandW = 0;
  private profLo = 0;
  private profHi = 0;
  private readonly grid = new Map<number, Int32Array>();
  private reachCells = 0;

  /** The spruce tiers under `roots`: the scene, or (dev) the scene with a rebuilt section's new root in place. */
  constructor(roots: readonly THREE.Object3D[]) {
    const meshes: THREE.InstancedMesh[] = [];
    for (const root of roots) root.updateMatrixWorld(true);
    for (const root of roots) root.traverse((obj) => {
      if (!(obj instanceof THREE.InstancedMesh) || obj.name !== 'pineBoughs') return;
      const push = (obj.material as THREE.Material).userData?.windPush as WindPushRing | undefined;
      if (push?.crownPivot !== 'ring') return;
      meshes.push(obj);
    });
    if (meshes.length === 0) return;
    // Every spruce tier is one geometry: its profile is read once.
    this.readProfile(meshes[0].geometry);
    const total = meshes.reduce((n, m) => n + m.count, 0);
    this.cx = new Float32Array(total);
    this.cz = new Float32Array(total);
    this.rootY = new Float32Array(total);
    this.sy = new Float32Array(total);
    this.sxz = new Float32Array(total);

    const inst = new THREE.Matrix4();
    const world = new THREE.Matrix4();
    const buckets = new Map<number, number[]>();
    let maxS = 0;
    let k = 0;
    for (const mesh of meshes) {
      for (let i = 0; i < mesh.count; i++, k++) {
        mesh.getMatrixAt(i, inst);
        world.multiplyMatrices(mesh.matrixWorld, inst);
        const e = world.elements;
        this.cx[k] = e[12];
        this.cz[k] = e[14];
        this.rootY[k] = e[13];
        this.sy[k] = Math.hypot(e[4], e[5], e[6]);
        this.sxz[k] = Math.sqrt(e[0] * e[0] + e[2] * e[2]);
        maxS = Math.max(maxS, this.sxz[k]);
        const key = cellKey(Math.floor(this.cx[k] / CELL), Math.floor(this.cz[k] / CELL));
        let b = buckets.get(key);
        if (!b) buckets.set(key, (b = []));
        b.push(k);
      }
    }
    for (const [key, list] of buckets) this.grid.set(key, Int32Array.from(list));
    this.reachCells = Math.ceil((maxS * this.bandW * BANDS + MARGIN + EASE) / CELL);
  }

  private readProfile(geo: THREE.BufferGeometry): void {
    const pos = geo.getAttribute('position');
    let maxR = 0;
    for (let i = 0; i < pos.count; i++) maxR = Math.max(maxR, Math.hypot(pos.getX(i), pos.getZ(i)));
    this.bandW = maxR / BANDS;
    this.bandLo.fill(Infinity);
    this.bandHi.fill(-Infinity);
    for (let i = 0; i < pos.count; i++) {
      const b = Math.min(BANDS - 1, Math.floor(Math.hypot(pos.getX(i), pos.getZ(i)) / this.bandW));
      const y = pos.getY(i);
      this.bandLo[b] = Math.min(this.bandLo[b], y);
      this.bandHi[b] = Math.max(this.bandHi[b], y);
    }
    // A band with no vertex of its own spans its neighbours (the disc is continuous across it).
    for (let b = 0; b < BANDS; b++) {
      if (this.bandLo[b] !== Infinity) continue;
      const lo = this.bandLo[Math.max(0, b - 1)];
      const hi = this.bandHi[Math.max(0, b - 1)];
      this.bandLo[b] = lo;
      this.bandHi[b] = hi;
    }
    this.profLo = Math.min(...this.bandLo);
    this.profHi = Math.max(...this.bandHi);
  }

  /**
   * Limits one step of the walker's feet from (x0, z0) to `pos` (moved in place) so the eye at `eyeY`
   * does not go deeper into a spruce tier than the stop allows.
   */
  limit(x0: number, z0: number, pos: THREE.Vector3, eyeY: number): void {
    if (this.grid.size === 0) return;
    const ix = Math.floor(pos.x / CELL);
    const iz = Math.floor(pos.z / CELL);
    const n = this.reachCells;
    for (let gx = ix - n; gx <= ix + n; gx++) {
      for (let gz = iz - n; gz <= iz + n; gz++) {
        const bucket = this.grid.get(cellKey(gx, gz));
        if (!bucket) continue;
        for (let b = 0; b < bucket.length; b++) {
          const i = bucket[b];
          // The eye's height in the tier's own units; the widest band of boughs at that height.
          const sy = this.sy[i];
          const yl = (eyeY - this.rootY[i]) / sy;
          const pad = PAD / sy;
          if (yl < this.profLo - pad || yl > this.profHi + pad) continue;
          let band = BANDS - 1;
          while (band >= 0 && (yl < this.bandLo[band] - pad || yl > this.bandHi[band] + pad)) band--;
          if (band < 0) continue;
          const lim = (band + 1) * this.bandW * this.sxz[i] + MARGIN;
          const cx = this.cx[i];
          const cz = this.cz[i];
          const dx1 = pos.x - cx;
          const dz1 = pos.z - cz;
          const d1 = Math.sqrt(dx1 * dx1 + dz1 * dz1);
          if (d1 >= lim + EASE) continue;
          const d0 = Math.hypot(x0 - cx, z0 - cz);
          if (d1 >= d0 || d1 < 1e-4) continue;
          // Moving in: the radial part of the step shrinks to zero at the limit; the sideways part stays.
          const ease = smoothstep(lim, lim + EASE, d0);
          const d = d0 < lim ? d0 : Math.max(lim, d0 + (d1 - d0) * ease);
          pos.x = cx + (dx1 / d1) * d;
          pos.z = cz + (dz1 / d1) * d;
        }
      }
    }
  }
}

function cellKey(ix: number, iz: number): number {
  return ((ix + 4096) & 0x1fff) | (((iz + 4096) & 0x1fff) << 13);
}

function smoothstep(a: number, b: number, v: number): number {
  const k = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return k * k * (3 - 2 * k);
}
