import * as THREE from 'three';
import { WIND_UNIFORMS } from './scene/wind';
import { FOLIAGE_FAMILIES, type FoliageFamily } from './scene/foliageFoley';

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
 *
 * Each swing is also an audio event: when a plant's angular speed passes its peak, the peak, the
 * plant's root and whether the walker is still driving it (push) or it swings home alone (back)
 * are summed per plant family into FOLIAGE_SWINGS, which the audio drains each frame.
 */

/** Swing events summed since the last drain: count, energy (sum of peak^2), loudest peak, the
 *  energy-weighted root position and the energy-weighted direction the leaves travel (unit vectors
 *  summed; x/y/z/dx/dz hold sums, so divide the position by e and normalise the direction). */
export interface FoliageSwingSum {
  n: number;
  e: number;
  max: number;
  x: number;
  y: number;
  z: number;
  dx: number;
  dz: number;
}

export const emptySwingSum = (): FoliageSwingSum => ({ n: 0, e: 0, max: 0, x: 0, y: 0, z: 0, dx: 0, dz: 0 });

export function clearSwingSum(s: FoliageSwingSum): void {
  s.n = s.e = s.max = s.x = s.y = s.z = s.dx = s.dz = 0;
}

/** Per phase, [left, right]: the side of the walker's path the leaves travel toward. Kept apart so
 *  plants parted to both sides at once are two voices moving apart, not one that cancels out. */
export interface FamilySwings {
  push: [FoliageSwingSum, FoliageSwingSum];
  back: [FoliageSwingSum, FoliageSwingSum];
}

export const emptyFamilySwings = (): FamilySwings => ({
  push: [emptySwingSum(), emptySwingSum()],
  back: [emptySwingSum(), emptySwingSum()],
});

export const FOLIAGE_SWINGS = Object.fromEntries(
  FOLIAGE_FAMILIES.map((f) => [f, emptyFamilySwings()]),
) as Record<FoliageFamily, FamilySwings>;

/** One sound per plant: a flower's centre and petals share its stem's instances, so only the stem speaks. */
const SWING_FAMILY: Record<string, FoliageFamily> = {
  grassTufts: 'grass',
  wildflowerStems: 'grass',
  wildflowerSpireStems: 'grass',
  riverbankReedsAndCattails: 'grass',
  fernRosettes: 'fern',
  bushFoliage: 'bush',
  woodlandHostas: 'broadleaf',
  castleIvySculptedLeaves: 'broadleaf',
  pineBoughs: 'spruce',
};

// A swing is heard if its peak angular speed passes this (rad/s); full tilt swings reach ~3.
const SWING_MIN = 0.45;
// The peak is taken once speed falls 8 % below it; a new swing arms after it drops to 35 %.
const SWING_PEAK_DROP = 0.92;
const SWING_REARM = 0.35;
// Spruce: bough tip travel at full bend (m) over bough length (m) turns ring touch rate into rad/s.
const BOUGH_SPEED = 0.35 / 0.6;
const BOUGH_SMOOTH = 0.04;

/** (dirX, dirZ): the direction the leaves travel, any length (normalised here; zero = none). */
/** Files a swing under its phase and side: (nx, nz) is the left normal of the walker's path. */
function addSwing(
  fam: FamilySwings, push: boolean, nx: number, nz: number,
  peak: number, x: number, y: number, z: number, dirX: number, dirZ: number,
): void {
  const sum = (push ? fam.push : fam.back)[dirX * nx + dirZ * nz >= 0 ? 0 : 1];
  const e = peak * peak;
  const dl = Math.sqrt(dirX * dirX + dirZ * dirZ);
  const de = dl > 1e-6 ? e / dl : 0;
  sum.n++;
  sum.e += e;
  if (peak > sum.max) sum.max = peak;
  sum.x += x * e;
  sum.y += y * e;
  sum.z += z * e;
  sum.dx += dirX * de;
  sum.dz += dirZ * de;
}

/**
 * Swing peak tracker, one float per plant: 0 idle, > 0 rising (value = peak so far),
 * < 0 waiting to re-arm (value = -last peak). Returns the peak when one is passed, else 0.
 */
function trackPeak(pk: Float32Array, i: number, speed: number): number {
  const p = pk[i];
  if (p === 0) {
    if (speed > SWING_MIN) pk[i] = speed;
  } else if (p > 0) {
    if (speed > p) pk[i] = speed;
    else if (speed < p * SWING_PEAK_DROP) {
      pk[i] = -p;
      return p;
    }
  } else if (speed < -p * SWING_REARM) {
    pk[i] = speed > SWING_MIN ? speed : 0;
  }
  return 0;
}

// Spring: 1.5 Hz natural frequency, damping ratio 0.42 -> one ~25 % overshoot, then rest.
const OMEGA = 2 * Math.PI * 1.5;
const SPRING_K = OMEGA * OMEGA;
const SPRING_C = 2 * 0.42 * OMEGA;
const MAX_SUBSTEP = 1 / 120;
// Spruce rings: 1.3 Hz, damping ratio 0.85 -> eases in and out with no visible overshoot. An
// overshoot would carry the push through zero and swing the boughs back toward the walker.
const RING_OMEGA = 2 * Math.PI * 1.3;
const RING_K = RING_OMEGA * RING_OMEGA;
const RING_C = 2 * 0.85 * RING_OMEGA;
// Body segment, matching the spruce bough path in wind.ts: 0.85 ahead along the heading.
const LEAD = 0.85;
// Simulate plants whose root is within this of the walker (lead + widest reach + wake).
const QUERY_RADIUS = 2.0;
const CELL = 0.5;
// A plant keeps the side it was pushed to until the walker's path is this far past its root.
const SIDE_HOLD = 0.2;
const REST_EPS = 1e-4;

interface SpringMesh {
  mesh: THREE.InstancedMesh;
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
  family: FamilySwings | null;
  peak: Float32Array;
}

/** Spruce tiers: rings of boughs round a trunk that cannot tilt whole. Each ring's push is a vector
 *  (toward the walker, length = touch) that follows its target through a damped spring; the shader
 *  (wind.ts) parts the boughs round the trunk by it. The sound is timed by how fast it changes. */
interface BoughRings {
  mesh: THREE.InstancedMesh;
  attr: THREE.InstancedBufferAttribute;
  tx: Float32Array;
  tz: Float32Array;
  vx: Float32Array;
  vz: Float32Array;
  rx: Float32Array;
  ry: Float32Array;
  rz: Float32Array;
  radius: Float32Array;
  touch: Float32Array;
  rate: Float32Array;
  peak: Float32Array;
  stamp: Uint32Array;
  live: Int32Array;
  liveCount: number;
  next: Int32Array;
  grid: Map<number, Int32Array>;
  family: FamilySwings;
}

interface WindPushData {
  pushScale: number;
  anchorY: number;
  canopy: boolean;
  radial: boolean;
  crownPivot: 'self' | 'ground' | 'ring';
  ringRim: { radius: number; y: number };
}

const cellKey = (ix: number, iz: number): number => ((ix + 4096) & 0x1fff) | (((iz + 4096) & 0x1fff) << 13);

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

export class FoliageSprings {
  // Not private: the dev hot rebuild swaps a section's entries (replaceSectionPlants).
  readonly meshes: SpringMesh[] = [];
  readonly rings: BoughRings[] = [];
  private frame = 0;

  /** The plants under `roots`: the scene, or (dev) a rebuilt section's new root. */
  constructor(roots: readonly THREE.Object3D[]) {
    const inst = new THREE.Matrix4();
    const world = new THREE.Matrix4();
    const p = new THREE.Vector3();
    for (const root of roots) root.updateMatrixWorld(true);
    for (const root of roots) root.traverse((obj) => {
      if (!(obj instanceof THREE.InstancedMesh)) return;
      const push = (obj.material as THREE.Material).userData?.windPush as WindPushData | undefined;
      if (!push || push.pushScale <= 0.001) return;
      const geo = obj.geometry;
      const count = obj.count;
      const familyName = SWING_FAMILY[obj.name];
      if (push.crownPivot === 'ring') {
        if (familyName) this.rings.push(buildRings(obj, push.ringRim, FOLIAGE_SWINGS[familyName]));
        return;
      }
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
        mesh: obj,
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
        family: familyName ? FOLIAGE_SWINGS[familyName] : null,
        peak: new Float32Array(count),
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
        m.tx[i] = m.tz[i] = m.vx[i] = m.vz[i] = m.peak[i] = 0;
      }
      m.awakeCount = 0;
      (m.attr.array as Float32Array).fill(0);
      m.attr.clearUpdateRanges();
      m.attr.needsUpdate = true;
    }
    for (const r of this.rings) {
      for (let k = 0; k < r.liveCount; k++) {
        const i = r.live[k];
        r.touch[i] = r.rate[i] = r.peak[i] = r.tx[i] = r.tz[i] = r.vx[i] = r.vz[i] = 0;
      }
      r.liveCount = 0;
      (r.attr.array as Float32Array).fill(0);
      r.attr.clearUpdateRanges();
      r.attr.needsUpdate = true;
    }
  }

  /** Leaves the plants at rest; the attributes stay with (and are freed by) their geometries. */
  dispose(): void {
    this.reset();
    this.meshes.length = 0;
    this.rings.length = 0;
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
        if (m.family) {
          const peak = trackPeak(m.peak, i, Math.sqrt(vx * vx + vz * vz));
          // Still driven by the walker at its fastest: a push. Otherwise it swings home alone.
          // The tip travels along the angular velocity (tilt and velocity share the tip's frame).
          if (peak > 0) addSwing(m.family, amt > 1e-4, nx, nz, peak, rx, ry, rz, vx, vz);
          if (restNow) m.peak[i] = 0;
        }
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

    // Spruce rings (centres up to ~1.5 m + reach outside the spring query, hence 2 m more): the
    // shader bends boughs within reach of the body segment, at body level. A ring
    // is touched while the segment is inside its disc; its swing speed is the rate that touch changes.
    const kRate = 1 - Math.exp(-dt / BOUGH_SMOOTH);
    for (const r of this.rings) {
      let n = 0;
      for (let k = 0; k < r.liveCount; k++) {
        const i = r.live[k];
        if (r.stamp[i] !== frame) {
          r.stamp[i] = frame;
          r.next[n++] = i;
        }
      }
      for (let ix = ix0 - 4; ix <= ix1 + 4; ix++) {
        for (let iz = iz0 - 4; iz <= iz1 + 4; iz++) {
          const bucket = r.grid.get(cellKey(ix, iz));
          if (!bucket) continue;
          for (let b = 0; b < bucket.length; b++) {
            const i = bucket[b];
            if (r.stamp[i] !== frame) {
              r.stamp[i] = frame;
              r.next[n++] = i;
            }
          }
        }
      }
      if (n === 0) continue;
      const arr = r.attr.array as Float32Array;
      let lo = r.mesh.count;
      let hi = -1;
      let live = 0;
      for (let k = 0; k < n; k++) {
        const i = r.next[k];
        const rx = r.rx[i];
        const rz = r.rz[i];
        const ry = r.ry[i];
        const along = Math.min(1, Math.max(0, ((rx - ax) * abx + (rz - az) * abz) / segLen2));
        const dx = rx - (ax + abx * along);
        const dz = rz - (az + abz * along);
        const reach = 0.68 * (1 - 0.35 * along);
        const dist = Math.sqrt(dx * dx + dz * dz);
        const outside = Math.max(0, dist - r.radius[i]);
        // Touched once the body reaches the rim, if the rim is level with the body.
        let touch =
          (1 - smoothstep(0, reach, outside)) *
          smoothstep(feetY - 0.2, feetY + 0.02, ry) *
          (1 - smoothstep(feetY + 0.56, feetY + 0.86, ry));
        // Target: toward the walker's side of the trunk (the boughs part round it), length = touch.
        const wx = P.x - rx;
        const wz = P.z - rz;
        const wd = Math.sqrt(wx * wx + wz * wz);
        touch *= smoothstep(0.02, 0.12, wd);
        const gx = touch > 1e-4 ? (wx / wd) * touch : 0;
        const gz = touch > 1e-4 ? (wz / wd) * touch : 0;
        let tx = r.tx[i];
        let tz = r.tz[i];
        let vx = r.vx[i];
        let vz = r.vz[i];
        for (let s = 0; s < subN; s++) {
          vx += (RING_K * (gx - tx) - RING_C * vx) * h;
          vz += (RING_K * (gz - tz) - RING_C * vz) * h;
          tx += vx * h;
          tz += vz * h;
        }
        const restNow = gx === 0 && gz === 0 && tx * tx + tz * tz < REST_EPS * REST_EPS && vx * vx + vz * vz < 1e-6;
        if (restNow) tx = tz = vx = vz = 0;
        r.tx[i] = tx;
        r.tz[i] = tz;
        r.vx[i] = vx;
        r.vz[i] = vz;
        arr[i * 3] = tx;
        arr[i * 3 + 1] = tz;
        // Motion 0..1 drives the needle shiver.
        arr[i * 3 + 2] = Math.min(1, Math.sqrt(vx * vx + vz * vz) / 2.5);
        if (i < lo) lo = i;
        if (i > hi) hi = i;
        // The sound follows the boughs: the rate the push grows or eases.
        const mag = Math.sqrt(tx * tx + tz * tz);
        const rate = r.rate[i] + (((mag - r.touch[i]) / dt) * BOUGH_SPEED - r.rate[i]) * kRate;
        r.touch[i] = mag;
        r.rate[i] = rate;
        const peak = trackPeak(r.peak, i, Math.abs(rate));
        if (peak > 0) {
          // Heard where the body meets the boughs: the ring's point nearest the walker.
          const kk = Math.min(r.radius[i], dist) / Math.max(dist, 1e-4);
          // Boughs give way sideways off the body and swing back toward it.
          const sg = rate > 0 ? 1 : -1;
          addSwing(r.family, rate > 0, nx, nz, peak, rx - dx * kk, ry, rz - dz * kk, dx * sg, dz * sg);
        }
        if (!restNow || Math.abs(rate) > 1e-3) r.live[live++] = i;
        else r.touch[i] = r.rate[i] = r.peak[i] = 0;
      }
      r.liveCount = live;
      if (hi >= lo) {
        r.attr.clearUpdateRanges();
        r.attr.addUpdateRange(lo * 3, (hi - lo + 1) * 3);
        r.attr.needsUpdate = true;
      }
    }
  }
}

/**
 * Dev (dev/hotSection.ts): the plants of `next` (made from a rebuilt section's new root) in place of
 * those under `old`. A plant mesh of the same name and count keeps each plant's swing: a rebuild
 * keeps the layout, and plants that the walker holds parted must not spring up and rustle at the
 * switch. Called only inside `if (import.meta.hot)`, so a build drops it.
 */
export function replaceSectionPlants(springs: FoliageSprings, old: THREE.Object3D, next: FoliageSprings): void {
  const under = (o: THREE.Object3D): boolean => {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === old) return true;
    return false;
  };
  const twin = <T extends { mesh: THREE.InstancedMesh }>(list: T[], n: T): T | undefined =>
    list.find((o) => o.mesh.name === n.mesh.name && o.mesh.count === n.mesh.count && under(o.mesh));
  for (const n of next.meshes) {
    const o = twin(springs.meshes, n);
    if (!o) continue;
    for (const k of ['tx', 'tz', 'vx', 'vz', 'peak'] as const) n[k].set(o[k]);
    n.awake.set(o.awake);
    n.awakeCount = o.awakeCount;
    // The new attribute has not reached the GPU yet: its first upload takes the whole array.
    (n.attr.array as Float32Array).set((o.attr.array as Float32Array).subarray(0, n.count * 3));
    n.attr.needsUpdate = true;
  }
  for (const n of next.rings) {
    const o = twin(springs.rings, n);
    if (!o) continue;
    for (const k of ['touch', 'rate', 'peak', 'live', 'tx', 'tz', 'vx', 'vz'] as const) n[k].set(o[k]);
    n.liveCount = o.liveCount;
    (n.attr.array as Float32Array).set((o.attr.array as Float32Array).subarray(0, n.mesh.count * 3));
    n.attr.needsUpdate = true;
  }
  const keep = <T extends { mesh: THREE.InstancedMesh }>(list: T[], add: T[]) =>
    list.splice(0, list.length, ...list.filter((o) => !under(o.mesh)), ...add);
  keep(springs.meshes, next.meshes);
  keep(springs.rings, next.rings);
}

function buildRings(
  obj: THREE.InstancedMesh,
  rim: { radius: number; y: number },
  family: FamilySwings,
): BoughRings {
  const count = obj.count;
  const geo = obj.geometry;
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
  const inst = new THREE.Matrix4();
  const world = new THREE.Matrix4();
  const p = new THREE.Vector3();
  const r: BoughRings = {
    mesh: obj,
    attr,
    tx: new Float32Array(count),
    tz: new Float32Array(count),
    vx: new Float32Array(count),
    vz: new Float32Array(count),
    rx: new Float32Array(count),
    ry: new Float32Array(count),
    rz: new Float32Array(count),
    radius: new Float32Array(count),
    touch: new Float32Array(count),
    rate: new Float32Array(count),
    peak: new Float32Array(count),
    stamp: new Uint32Array(count),
    live: new Int32Array(count),
    liveCount: 0,
    next: new Int32Array(count),
    grid: new Map(),
    family,
  };
  const buckets = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    obj.getMatrixAt(i, inst);
    world.multiplyMatrices(obj.matrixWorld, inst);
    // The rim (where the body meets the ring, as the shader in wind.ts reads it): its height and radius.
    p.set(0, rim.y, 0).applyMatrix4(world);
    r.rx[i] = p.x;
    r.ry[i] = p.y;
    r.rz[i] = p.z;
    const e = world.elements;
    // Horizontal scale of the ring: length of the instance's x axis in the ground plane.
    r.radius[i] = rim.radius * Math.sqrt(e[0] * e[0] + e[2] * e[2]);
    const key = cellKey(Math.floor(p.x / CELL), Math.floor(p.z / CELL));
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = []));
    b.push(i);
  }
  for (const [key, list] of buckets) r.grid.set(key, Int32Array.from(list));
  return r;
}
