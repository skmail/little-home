import * as THREE from 'three';
import { WIND_UNIFORMS } from './scene/wind';

/**
 * Per-plant push springs for the first-person walker.
 *
 * The walker sets a target tilt for each plant near it; each plant's tilt follows its target as a
 * damped spring (one visible overshoot, settles in ~0.6 s). The shader (wind.ts) tilts the plant
 * rigidly about its root by the result. Without this state the tilt was a pure function of where
 * the walker stood, so plants snapped and flickered with every step, strafe and turn.
 *
 * Only plants within reach of the walker, or still settling, are simulated: a few hundred at most.
 * Zero allocation per step: typed arrays, prebuilt grid, frame stamps instead of sets.
 */

// Spring: 1.5 Hz natural frequency, damping ratio 0.42 -> one ~25 % overshoot, then rest.
const OMEGA = 2 * Math.PI * 1.5;
const SPRING_K = OMEGA * OMEGA;
const SPRING_C = 2 * 0.42 * OMEGA;
const MAX_SUBSTEP = 1 / 120;
// Body segment, matching the spruce bough path in wind.ts: 0.85 ahead along the heading.
const LEAD = 0.85;
// Simulate plants whose root is within this of the walker (lead + widest reach + wake).
const QUERY_RADIUS = 2.0;
const CELL = 0.5;
// A plant keeps the side it was pushed to until the walker's path is this far past its root.
const SIDE_HOLD = 0.2;
const REST_EPS = 1e-4;

interface SpringMesh {
  attr: THREE.InstancedBufferAttribute;
  count: number;
  rx: Float32Array;
  ry: Float32Array;
  rz: Float32Array;
  tx: Float32Array;
  tz: Float32Array;
  vx: Float32Array;
  vz: Float32Array;
  stamp: Uint32Array;
  work: Int32Array;
  awake: Int32Array;
  awakeCount: number;
  grid: Map<number, Int32Array>;
  reach0: number;
  maxAng: number;
}

interface WindPushData {
  pushScale: number;
  anchorY: number;
  canopy: boolean;
  radial: boolean;
  crownPivot: 'self' | 'ground' | 'ring';
}

const cellKey = (ix: number, iz: number): number => ((ix + 4096) & 0x1fff) | (((iz + 4096) & 0x1fff) << 13);

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

export class FoliageSprings {
  private readonly meshes: SpringMesh[] = [];
  private frame = 0;

  constructor(scene: THREE.Scene) {
    scene.updateMatrixWorld(true);
    const inst = new THREE.Matrix4();
    const world = new THREE.Matrix4();
    const p = new THREE.Vector3();
    scene.traverse((obj) => {
      if (!(obj instanceof THREE.InstancedMesh)) return;
      const push = (obj.material as THREE.Material).userData?.windPush as WindPushData | undefined;
      if (!push || push.pushScale <= 0.001 || push.crownPivot === 'ring') return;
      const geo = obj.geometry;
      const count = obj.count;
      // The geometry owns the attribute (freed with it); reuse it if a previous controller made it.
      let attr = geo.getAttribute('aPushTilt') as THREE.InstancedBufferAttribute | undefined;
      if (!attr || attr.count < count) {
        attr = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3);
        attr.setUsage(THREE.DynamicDrawUsage);
        geo.setAttribute('aPushTilt', attr);
      } else {
        (attr.array as Float32Array).fill(0);
        attr.clearUpdateRanges();
        attr.needsUpdate = true;
      }
      const m: SpringMesh = {
        attr,
        count,
        rx: new Float32Array(count),
        ry: new Float32Array(count),
        rz: new Float32Array(count),
        tx: new Float32Array(count),
        tz: new Float32Array(count),
        vx: new Float32Array(count),
        vz: new Float32Array(count),
        stamp: new Uint32Array(count),
        work: new Int32Array(count),
        awake: new Int32Array(count),
        awakeCount: 0,
        grid: new Map(),
        reach0: push.canopy ? 0.68 : push.radial ? 0.58 : 0.52,
        // Full tilt: grass ~50 deg, ferns ~32, bush sprigs ~23.
        maxAng: (push.canopy ? 0.4 : push.radial ? 0.55 : 0.87) * Math.min(push.pushScale, 1.15),
      };
      const buckets = new Map<number, number[]>();
      for (let i = 0; i < count; i++) {
        obj.getMatrixAt(i, inst);
        world.multiplyMatrices(obj.matrixWorld, inst);
        p.set(0, push.anchorY, 0).applyMatrix4(world);
        m.rx[i] = p.x;
        m.ry[i] = p.y;
        m.rz[i] = p.z;
        const key = cellKey(Math.floor(p.x / CELL), Math.floor(p.z / CELL));
        let b = buckets.get(key);
        if (!b) buckets.set(key, (b = []));
        b.push(i);
      }
      for (const [key, list] of buckets) m.grid.set(key, Int32Array.from(list));
      this.meshes.push(m);
    });
  }

  /** Puts every plant back at rest at once (teleport / pose reset). */
  reset(): void {
    for (const m of this.meshes) {
      for (let k = 0; k < m.awakeCount; k++) {
        const i = m.awake[k];
        m.tx[i] = m.tz[i] = m.vx[i] = m.vz[i] = 0;
      }
      m.awakeCount = 0;
      (m.attr.array as Float32Array).fill(0);
      m.attr.clearUpdateRanges();
      m.attr.needsUpdate = true;
    }
  }

  /** Leaves the plants at rest; the attributes stay with (and are freed by) their geometries. */
  dispose(): void {
    this.reset();
    this.meshes.length = 0;
  }

  step(dt: number): void {
    if (dt <= 0) return;
    const P = WIND_UNIFORMS.uPlayerPos.value;
    const V = WIND_UNIFORMS.uPlayerVel.value;
    const T = WIND_UNIFORMS.uPlayerTrailPos.value;
    const H = WIND_UNIFORMS.uPlayerHeading.value;
    const moving = Math.min(1, Math.sqrt(H.x * H.x + H.y * H.y));
    const hx = moving > 1e-4 ? H.x / moving : 0;
    const hz = moving > 1e-4 ? H.y / moving : 0;
    // Lateral normal of the path (left of heading).
    const nx = -hz;
    const nz = hx;
    const ax = P.x + V.x * 0.07 + H.x * LEAD;
    const az = P.z + V.z * 0.07 + H.y * LEAD;
    const abx = T.x - ax;
    const abz = T.z - az;
    const segLen2 = Math.max(abx * abx + abz * abz, 1e-5);
    const feetY = P.y - 0.3;
    const subN = Math.min(8, Math.ceil(dt / MAX_SUBSTEP));
    const h = dt / subN;
    this.frame = (this.frame + 1) >>> 0;
    const frame = this.frame;

    const ix0 = Math.floor((P.x - QUERY_RADIUS) / CELL);
    const ix1 = Math.floor((P.x + QUERY_RADIUS) / CELL);
    const iz0 = Math.floor((P.z - QUERY_RADIUS) / CELL);
    const iz1 = Math.floor((P.z + QUERY_RADIUS) / CELL);

    for (let mi = 0; mi < this.meshes.length; mi++) {
      const m = this.meshes[mi];
      // Candidates: plants still settling, then plants in reach.
      let n = 0;
      for (let k = 0; k < m.awakeCount; k++) {
        const i = m.awake[k];
        if (m.stamp[i] !== frame) {
          m.stamp[i] = frame;
          m.work[n++] = i;
        }
      }
      for (let ix = ix0; ix <= ix1; ix++) {
        for (let iz = iz0; iz <= iz1; iz++) {
          const bucket = m.grid.get(cellKey(ix, iz));
          if (!bucket) continue;
          for (let b = 0; b < bucket.length; b++) {
            const i = bucket[b];
            if (m.stamp[i] !== frame) {
              m.stamp[i] = frame;
              m.work[n++] = i;
            }
          }
        }
      }
      if (n === 0) continue;

      const arr = m.attr.array as Float32Array;
      let lo = m.count;
      let hi = -1;
      let awake = 0;
      for (let k = 0; k < n; k++) {
        const i = m.work[k];
        const rx = m.rx[i];
        const rz = m.rz[i];
        let tx = m.tx[i];
        let tz = m.tz[i];

        // Target: how far into the walker's body segment the root sits, and only at body level.
        const along = Math.min(1, Math.max(0, ((rx - ax) * abx + (rz - az) * abz) / segLen2));
        const dx = rx - (ax + abx * along);
        const dz = rz - (az + abz * along);
        const reach = m.reach0 * (1 - 0.35 * along);
        const ry = m.ry[i];
        const amt =
          (1 - smoothstep(0, reach, Math.sqrt(dx * dx + dz * dz))) *
          smoothstep(feetY - 0.2, feetY + 0.02, ry) *
          (1 - smoothstep(feetY + 0.56, feetY + 0.86, ry));
        let gx = 0;
        let gz = 0;
        if (amt > 1e-4) {
          // Sideways off the path, never forward: a forward push recedes ahead of the walker and
          // then springs back at it as the walker overtakes the plant.
          const lat = dx * nx + dz * nz;
          let side = lat >= 0 ? 1 : -1;
          if (Math.abs(lat) < SIDE_HOLD) {
            const held = tx * nx + tz * nz;
            if (Math.abs(held) > 0.02) side = held > 0 ? 1 : -1;
          }
          // Before the first step there is no path: push radially from the walker.
          const rl = Math.sqrt(dx * dx + dz * dz) + 0.02;
          const dirx = nx * side * moving + (dx / rl) * (1 - moving);
          const dirz = nz * side * moving + (dz / rl) * (1 - moving);
          const ang = Math.min(1, amt * m.maxAng);
          gx = dirx * ang;
          gz = dirz * ang;
        }

        // Damped spring toward the target, semi-implicit Euler, fixed substeps.
        let vx = m.vx[i];
        let vz = m.vz[i];
        for (let s = 0; s < subN; s++) {
          vx += (SPRING_K * (gx - tx) - SPRING_C * vx) * h;
          vz += (SPRING_K * (gz - tz) - SPRING_C * vz) * h;
          tx += vx * h;
          tz += vz * h;
        }
        const restNow = gx === 0 && gz === 0 && tx * tx + tz * tz < REST_EPS * REST_EPS && vx * vx + vz * vz < 1e-6;
        if (restNow) tx = tz = vx = vz = 0;
        m.tx[i] = tx;
        m.tz[i] = tz;
        m.vx[i] = vx;
        m.vz[i] = vz;
        arr[i * 3] = tx;
        arr[i * 3 + 1] = tz;
        // Motion 0..1 drives the leaf shiver: trembles while swinging, still at rest.
        arr[i * 3 + 2] = Math.min(1, Math.sqrt(vx * vx + vz * vz) / 2.5);
        if (i < lo) lo = i;
        if (i > hi) hi = i;
        if (!restNow) m.awake[awake++] = i;
      }
      m.awakeCount = awake;
      if (hi >= lo) {
        m.attr.clearUpdateRanges();
        m.attr.addUpdateRange(lo * 3, (hi - lo + 1) * 3);
        m.attr.needsUpdate = true;
      }
    }
  }
}
