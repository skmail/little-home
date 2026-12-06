// Triangle/cylinder/mover collision world and steam train resolution for first-person walking.
import * as THREE from 'three';
import { getTerrainHeight } from '../scene/terrain';
import { SCENE_PARAMS } from '../scene/params';
import { TRAIN_BODY, TRAIN_CAR_STRIDE } from '../scene/trainContact';
import { moverRootOf, walkerMoverOf } from '../scene/walkerMover';

export interface TriCollider {
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  cx: number; cy: number; cz: number;
  nx: number; ny: number; nz: number;
  minX: number; maxX: number;
  minY: number; maxY: number;
  minZ: number; maxZ: number;
}

/** A moving part's solid (scene/walkerMover.ts): its local triangles, put where the part is now. */
export interface MoverCollider {
  obj: THREE.Object3D;
  local: Float32Array;
  tris: TriCollider[];
  /** The world matrix the tris were made for. */
  at: Float32Array;
}

export interface CylCollider {
  x: number;
  z: number;
  yMin: number;
  yMax: number;
  r: number;
}

// Architectural diorama scale (doors ~0.75-1.05 tall, walkways ~0.50-0.80 wide)
export const PLAYER_RADIUS = 0.14;
export const PLAYER_HEIGHT = 0.60;
export const EYE_HEIGHT_STAND = 0.50;
export const EYE_HEIGHT_CROUCH = 0.30;
export const STEP_HEIGHT = 0.24;
// Extra step clearance when climbing out of riverbeds/ponds onto banks and wet stones.
export const WATER_STEP_HEIGHT = 0.38;
// Dev: the main-thread time a slice of a staged collider build may take before it lets a frame draw.
export const STAGE_SLICE_MS = 8;
export const WALK_SPEED = 1.48;
// Walked distance behind the walker over which pushed foliage stays parted (was ~v / 3.2 s at walk speed).
export const FOLIAGE_WAKE_LENGTH = 0.45;
export const SPRINT_SPEED = 2.50;
export const CROUCH_SPEED = 0.80;
export const JUMP_SPEED = 2.75;
export const GRAVITY = 9.2;
export const COYOTE_TIME = 0.12;
export const JUMP_BUFFER_TIME = 0.12;
export const ISLAND_WALK_RADIUS = SCENE_PARAMS.island.radius - 0.26;
// A moving train car eases the walker aside within a band of its body (TRAIN_PUSH_BAND, wider by
// TRAIN_PUSH_REACH s of the car's speed): off the line at up to TRAIN_PUSH_SPEED, and ahead of a
// surface coming at them a little faster than it comes. The push comes on and off over
// TRAIN_PUSH_EASE s, so it is never a shove.
export const TRAIN_PUSH_BAND = 0.12;
export const TRAIN_PUSH_REACH = 0.3;
export const TRAIN_PUSH_SPEED = 1.1;
export const TRAIN_PUSH_EASE = 0.15;

export const SKIP_SUBTREE_RE =
  /ivy|foliage|grass|flower|fern|shrub|bush|pine|spire|cloud|bird|butterfly|firefly|smoke|mist|water|foam|backdrop|sky|table|plate|shadow|cattail|reed|lily|mushroom|sheep|sunbeam|particle|spray|eddy|brook|stream|pour|moss|skirt|lip|root|clod|hen_|rabbit/i;

// Instanced decks walked on their tops: each instance adds its bounding-box top as floor. The rail ties
// are instanced, so without this the only floor on a bridge was the two girders and you fell between.
export const INSTANCED_FLOOR_RE = /railwaySleepers/;

export const INSTANCED_CYL_RE =
  /treeTrunks|waterfallWetBoulders|riverbankStones|millTailraceRocks|cooperedBarrels|firewoodStack|castleRubble/i;

export function ancestorMatches(obj: THREE.Object3D, re: RegExp): boolean {
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    if (cur.name && re.test(cur.name)) return true;
    cur = cur.parent;
  }
  return false;
}

export function isInsideNamedSubtree(obj: THREE.Object3D, name: string): boolean {
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    if (cur.name === name) return true;
    cur = cur.parent;
  }
  return false;
}

/**
 * Closest point on 3D triangle (a,b,c) to query point p (Ericson, Real-Time Collision Detection §5.1.5).
 * Writes result into `out`.
 */
export function closestPointOnTriangle(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  out: THREE.Vector3
): void {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    out.set(ax, ay, az);
    return;
  }

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    out.set(bx, by, bz);
    return;
  }

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    out.set(ax + v * abx, ay + v * aby, az + v * abz);
    return;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    out.set(cx, cy, cz);
    return;
  }

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    out.set(ax + w * acx, ay + w * acy, az + w * acz);
    return;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    out.set(bx + w * (cx - bx), by + w * (cy - by), bz + w * (cz - bz));
    return;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  out.set(
    ax + abx * v + acx * w,
    ay + aby * v + acy * w,
    az + abz * v + acz * w
  );
}

/**
 * Pushes the walker's capsule (feet `pos`, spheres at `sampleYs` between capBot and capTop) out of a
 * wall triangle, horizontally. Floors and ceilings (steep normals up or down) are not walls.
 * Returns whether it touched.
 */
export function pushOutOfTri(
  tri: TriCollider,
  pos: THREE.Vector3,
  radius: number,
  capBot: number,
  capTop: number,
  sampleYs: readonly number[],
  tmpClosest: THREE.Vector3
): boolean {
  if (Math.abs(tri.ny) > 0.62) return false;
  if (tri.maxY < capBot || tri.minY > capTop) return false;
  if (tri.maxX < pos.x - radius || tri.minX > pos.x + radius || tri.maxZ < pos.z - radius || tri.minZ > pos.z + radius) {
    return false;
  }

  let bestDistSq = radius * radius;
  let bestDx = 0;
  let bestDz = 0;
  let found = false;
  for (let si = 0; si < sampleYs.length; si++) {
    const sy = sampleYs[si];
    if (sy < tri.minY - radius || sy > tri.maxY + radius) continue;
    closestPointOnTriangle(
      pos.x, sy, pos.z,
      tri.ax, tri.ay, tri.az,
      tri.bx, tri.by, tri.bz,
      tri.cx, tri.cy, tri.cz,
      tmpClosest
    );
    const dx = pos.x - tmpClosest.x;
    const dy = sy - tmpClosest.y;
    const dz = pos.z - tmpClosest.z;
    const dSq = dx * dx + dy * dy + dz * dz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestDx = dx;
      bestDz = dz;
      found = true;
    }
  }
  if (!found) return false;

  const horizLen = Math.hypot(bestDx, bestDz);
  const pen = radius - Math.sqrt(bestDistSq) + 0.0015;
  if (horizLen > 1e-5) {
    pos.x += (bestDx / horizLen) * pen;
    pos.z += (bestDz / horizLen) * pen;
  } else {
    const nLen = Math.hypot(tri.nx, tri.nz);
    if (nLen > 1e-4) {
      pos.x += (tri.nx / nLen) * pen;
      pos.z += (tri.nz / nLen) * pen;
    }
  }
  return true;
}

/** A collider triangle with its unit normal and bounds; null for a degenerate one. */
export function makeTri(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number
): TriCollider | null {
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
  const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
  let nx = e1y * e2z - e1z * e2y;
  let ny = e1z * e2x - e1x * e2z;
  let nz = e1x * e2y - e1y * e2x;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-6) return null;
  nx /= len;
  ny /= len;
  nz /= len;
  return {
    ax, ay, az, bx, by, bz, cx, cy, cz,
    nx, ny, nz,
    minX: Math.min(ax, bx, cx), maxX: Math.max(ax, bx, cx),
    minY: Math.min(ay, by, cy), maxY: Math.max(ay, by, cy),
    minZ: Math.min(az, bz, cz), maxZ: Math.max(az, bz, cz),
  };
}

/**
 * Spatial-hashed 3D mesh + instanced cylinder collider world built directly from the live Three.js scene.
 * Supports exact capsule wall sliding, auto-stepping up stairs/bridges/stepping stones, and ceiling checks.
 */
export class ColliderWorld {
  private readonly cellSize = 0.72;
  private readonly grid = new Map<number, number[]>();
  private readonly tris: TriCollider[] = [];
  private readonly cyls: CylCollider[] = [];
  private readonly cylGrid = new Map<number, number[]>();
  private readonly movers: MoverCollider[] = [];
  private queryMark = new Int32Array(262144);
  private markGen = 1;

  /**
   * Adds the colliders of every visible mesh under `roots`, one mesh a step: the load runs it
   * through at once, a hot-rebuilt section (dev) in slices.
   */
  *add(roots: readonly THREE.Object3D[]): Generator<void, void, void> {
    const tmpM = new THREE.Matrix4();
    const tmpPos = new THREE.Vector3();
    const tmpQuat = new THREE.Quaternion();
    const tmpScale = new THREE.Vector3();

    const addMesh = (obj: THREE.Mesh) => {
      if (!obj.visible) return;
      // A moving part is collided where it is now (its solid), never baked where it stood at load.
      if (moverRootOf(obj)) return;
      let p: THREE.Object3D | null = obj.parent;
      while (p) {
        if (!p.visible) return;
        p = p.parent;
      }

      // 1) Instanced obstacle colliders (tree trunks, boulders, barrels, rubble)
      if (obj instanceof THREE.InstancedMesh) {
        if (obj.name && INSTANCED_FLOOR_RE.test(obj.name)) {
          if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
          const bb = obj.geometry.boundingBox;
          if (!bb) return;
          const y = bb.max.y;
          const corners = [
            new THREE.Vector3(bb.min.x, y, bb.min.z),
            new THREE.Vector3(bb.max.x, y, bb.min.z),
            new THREE.Vector3(bb.max.x, y, bb.max.z),
            new THREE.Vector3(bb.min.x, y, bb.max.z),
          ];
          const w = corners.map(() => new THREE.Vector3());
          for (let i = 0; i < obj.count; i++) {
            obj.getMatrixAt(i, tmpM);
            tmpM.premultiply(obj.matrixWorld);
            for (let k = 0; k < 4; k++) w[k].copy(corners[k]).applyMatrix4(tmpM);
            // Wound so the normal faces up (y-up instance frames keep the box top on top).
            this.addTri(w[0].x, w[0].y, w[0].z, w[2].x, w[2].y, w[2].z, w[1].x, w[1].y, w[1].z);
            this.addTri(w[0].x, w[0].y, w[0].z, w[3].x, w[3].y, w[3].z, w[2].x, w[2].y, w[2].z);
          }
          return;
        }
        if (!obj.name || !INSTANCED_CYL_RE.test(obj.name)) return;
        if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
        const bb = obj.geometry.boundingBox;
        if (!bb) return;
        const localR = Math.max(
          Math.abs(bb.max.x - bb.min.x),
          Math.abs(bb.max.z - bb.min.z)
        ) * 0.42;
        const isTrunk = obj.name === 'treeTrunks';
        for (let i = 0; i < obj.count; i++) {
          obj.getMatrixAt(i, tmpM);
          tmpM.premultiply(obj.matrixWorld);
          tmpM.decompose(tmpPos, tmpQuat, tmpScale);
          const r = isTrunk
            ? Math.max(0.06, Math.min(0.24, Math.max(tmpScale.x, tmpScale.z) * 0.11))
            : Math.max(0.08, Math.max(tmpScale.x, tmpScale.z) * localR);
          const yMin = tmpPos.y + bb.min.y * tmpScale.y;
          const yMax = tmpPos.y + bb.max.y * tmpScale.y;
          if (yMax - yMin < 0.08) continue;
          // Skip tiny decorative stones that shouldn't snag feet
          if (!isTrunk && r < 0.14 && yMax - yMin < 0.22) continue;
          const idx = this.cyls.length;
          this.cyls.push({ x: tmpPos.x, z: tmpPos.z, yMin, yMax, r });
          this.insertCyl(idx, tmpPos.x, tmpPos.z, r);
        }
        return;
      }

      if (ancestorMatches(obj, SKIP_SUBTREE_RE)) return;
      // The train moves: it is collided live (resolveTrain), never baked where it stood at load.
      if (isInsideNamedSubtree(obj, 'steamTrain')) return;

      const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      if (!mat) return;
      const inModernBuilding = isInsideNamedSubtree(obj, 'modernBuilding');
      // Skip transparent non-architectural meshes (keep solid glass walls & balustrades in modernBuilding!)
      if (mat.transparent && !inModernBuilding) return;

      const geo = obj.geometry;
      const pos = geo.attributes?.position;
      if (!pos) return;
      const idxAttr = geo.index;
      const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(pos.count / 3);
      if (triCount === 0) return;

      // Skip smooth terrain surface (we query exact analytic getTerrainHeight()) — never skip merged architecture like castle_merged!
      if (obj.name === 'terrainTop') return;

      const e = obj.matrixWorld.elements;
      const tx = (x: number, y: number, z: number): [number, number, number] => [
        e[0] * x + e[4] * y + e[8] * z + e[12],
        e[1] * x + e[5] * y + e[9] * z + e[13],
        e[2] * x + e[6] * y + e[10] * z + e[14],
      ];

      for (let t = 0; t < triCount; t++) {
        const i0 = idxAttr ? idxAttr.getX(t * 3) : t * 3;
        const i1 = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;
        const [ax, ay, az] = tx(pos.getX(i0), pos.getY(i0), pos.getZ(i0));
        const [bx, by, bz] = tx(pos.getX(i1), pos.getY(i1), pos.getZ(i1));
        const [cx, cy, cz] = tx(pos.getX(i2), pos.getY(i2), pos.getZ(i2));
        this.addTri(ax, ay, az, bx, by, bz, cx, cy, cz);
      }
      if (this.tris.length > this.queryMark.length) {
        let nextLen = this.queryMark.length;
        while (nextLen < this.tris.length) nextLen *= 2;
        this.queryMark = new Int32Array(nextLen);
        this.markGen = 1;
      }
    };

    for (const root of roots) {
      root.updateMatrixWorld(true);
      const meshes: THREE.Mesh[] = [];
      root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) meshes.push(obj);
        const mover = walkerMoverOf(obj);
        if (mover) {
          const g = mover.solid.index ? mover.solid.toNonIndexed() : mover.solid;
          const local = Float32Array.from(g.attributes.position.array);
          if (g !== mover.solid) g.dispose();
          this.movers.push({ obj, local, tris: [], at: new Float32Array(16).fill(NaN) });
        }
      });
      for (const mesh of meshes) {
        addMesh(mesh);
        yield;
      }
    }
  }

  private addTri(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number
  ): void {
    const tri = makeTri(ax, ay, az, bx, by, bz, cx, cy, cz);
    // Skip geometry completely outside the walkable diorama radius
    if (!tri || tri.maxX < -9.2 || tri.minX > 9.2 || tri.maxZ < -9.2 || tri.minZ > 9.2 || tri.maxY < -0.5) return;
    const tIdx = this.tris.length;
    this.tris.push(tri);
    this.insertTri(tIdx, tri.minX, tri.maxX, tri.minZ, tri.maxZ);
  }

  /** Puts each mover's solid where the mover is now (only when it moved since the last time). */
  private placeMovers(): void {
    for (const m of this.movers) {
      m.obj.updateWorldMatrix(true, false);
      const e = m.obj.matrixWorld.elements;
      let same = true;
      for (let k = 0; k < 16; k++) if (m.at[k] !== e[k]) same = false;
      if (same) continue;
      m.at.set(e);
      m.tris.length = 0;
      const l = m.local;
      const w = (k: number): [number, number, number] => [
        e[0] * l[k] + e[4] * l[k + 1] + e[8] * l[k + 2] + e[12],
        e[1] * l[k] + e[5] * l[k + 1] + e[9] * l[k + 2] + e[13],
        e[2] * l[k] + e[6] * l[k + 1] + e[10] * l[k + 2] + e[14],
      ];
      for (let k = 0; k + 8 < l.length; k += 9) {
        const tri = makeTri(...w(k), ...w(k + 3), ...w(k + 6));
        if (tri) m.tris.push(tri);
      }
    }
  }

  get triangleCount(): number {
    return this.tris.length;
  }

  get cylinderCount(): number {
    return this.cyls.length;
  }

  private cellKey(ix: number, iz: number): number {
    return ((ix + 512) << 11) | (iz + 512);
  }

  private insertTri(tIdx: number, minX: number, maxX: number, minZ: number, maxZ: number) {
    const ix0 = Math.floor(minX / this.cellSize);
    const ix1 = Math.floor(maxX / this.cellSize);
    const iz0 = Math.floor(minZ / this.cellSize);
    const iz1 = Math.floor(maxZ / this.cellSize);
    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const k = this.cellKey(ix, iz);
        let bucket = this.grid.get(k);
        if (!bucket) {
          bucket = [];
          this.grid.set(k, bucket);
        }
        bucket.push(tIdx);
      }
    }
  }

  private insertCyl(cIdx: number, x: number, z: number, r: number) {
    const ix0 = Math.floor((x - r) / this.cellSize);
    const ix1 = Math.floor((x + r) / this.cellSize);
    const iz0 = Math.floor((z - r) / this.cellSize);
    const iz1 = Math.floor((z + r) / this.cellSize);
    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const k = this.cellKey(ix, iz);
        let bucket = this.cylGrid.get(k);
        if (!bucket) {
          bucket = [];
          this.cylGrid.set(k, bucket);
        }
        bucket.push(cIdx);
      }
    }
  }

  private nextMark(): number {
    this.markGen++;
    if (this.markGen >= 1000000000) {
      this.queryMark.fill(0);
      this.markGen = 1;
    }
    return this.markGen;
  }

  /**
   * Finds the highest walkable floor surface (terrain or solid upward-facing triangle) beneath `(x, z)`
   * that is at or below `maxReachY` (feetY + STEP_HEIGHT).
   */
  sampleFloorY(x: number, z: number, feetY: number, maxStepUp = STEP_HEIGHT): number {
    const maxY = feetY + maxStepUp;
    let bestY = getTerrainHeight(x, z);
    if (bestY > maxY + 0.5) {
      // Steep cliff directly above feet — stay at terrain baseline only if reachable
      bestY = Math.min(bestY, maxY);
    }

    // Check 5 footprint rays (center + 4 compass offsets) for clean stair & bridge stepping
    const r = PLAYER_RADIUS * 0.62;
    const offsets: ReadonlyArray<[number, number]> = [
      [0, 0],
      [r, 0],
      [-r, 0],
      [0, r],
      [0, -r],
    ];

    const ix0 = Math.floor((x - r) / this.cellSize);
    const ix1 = Math.floor((x + r) / this.cellSize);
    const iz0 = Math.floor((z - r) / this.cellSize);
    const iz1 = Math.floor((z + r) / this.cellSize);
    const mark = this.nextMark();

    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const bucket = this.grid.get(this.cellKey(ix, iz));
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length; bi++) {
          const tIdx = bucket[bi];
          if (tIdx < this.queryMark.length) {
            if (this.queryMark[tIdx] === mark) continue;
            this.queryMark[tIdx] = mark;
          }
          const tri = this.tris[tIdx];
          if (tri.ny < 0.56) continue; // Only walkable slopes (< ~55 deg)
          if (tri.minY > maxY || tri.maxY < bestY - 0.01) continue;
          if (tri.maxX < x - r || tri.minX > x + r || tri.maxZ < z - r || tri.minZ > z + r) continue;

          for (let oi = 0; oi < offsets.length; oi++) {
            const qx = x + offsets[oi][0];
            const qz = z + offsets[oi][1];
            if (qx < tri.minX || qx > tri.maxX || qz < tri.minZ || qz > tri.maxZ) continue;
            // 2D barycentric containment in XZ plane
            const v0x = tri.cx - tri.ax, v0z = tri.cz - tri.az;
            const v1x = tri.bx - tri.ax, v1z = tri.bz - tri.az;
            const v2x = qx - tri.ax, v2z = qz - tri.az;
            const dot00 = v0x * v0x + v0z * v0z;
            const dot01 = v0x * v1x + v0z * v1z;
            const dot02 = v0x * v2x + v0z * v2z;
            const dot11 = v1x * v1x + v1z * v1z;
            const dot12 = v1x * v2x + v1z * v2z;
            const denom = dot00 * dot11 - dot01 * dot01;
            if (Math.abs(denom) < 1e-9) continue;
            const inv = 1 / denom;
            const u = (dot11 * dot02 - dot01 * dot12) * inv;
            const v = (dot00 * dot12 - dot01 * dot02) * inv;
            if (u >= -1e-4 && v >= -1e-4 && u + v <= 1.0001) {
              const hitY = tri.ay + u * (tri.cy - tri.ay) + v * (tri.by - tri.ay);
              if (hitY <= maxY && hitY > bestY) {
                bestY = hitY;
              }
            }
          }
        }
      }
    }

    return bestY;
  }

  /**
   * Finds the lowest ceiling triangle above the player's torso so jumping indoors bumps the ceiling cleanly.
   */
  sampleCeilingY(x: number, z: number, feetY: number, height: number): number {
    let ceilingY = Infinity;
    const minCheckY = feetY + STEP_HEIGHT + 0.05;
    const maxCheckY = feetY + height + 0.35;
    const r = PLAYER_RADIUS * 0.5;
    const ix0 = Math.floor((x - r) / this.cellSize);
    const ix1 = Math.floor((x + r) / this.cellSize);
    const iz0 = Math.floor((z - r) / this.cellSize);
    const iz1 = Math.floor((z + r) / this.cellSize);
    const mark = this.nextMark();

    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const bucket = this.grid.get(this.cellKey(ix, iz));
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length; bi++) {
          const tIdx = bucket[bi];
          if (tIdx < this.queryMark.length) {
            if (this.queryMark[tIdx] === mark) continue;
            this.queryMark[tIdx] = mark;
          }
          const tri = this.tris[tIdx];
          if (tri.ny > -0.5) continue;
          if (tri.maxY < minCheckY || tri.minY > maxCheckY) continue;
          if (x < tri.minX || x > tri.maxX || z < tri.minZ || z > tri.maxZ) continue;
          const v0x = tri.cx - tri.ax, v0z = tri.cz - tri.az;
          const v1x = tri.bx - tri.ax, v1z = tri.bz - tri.az;
          const v2x = x - tri.ax, v2z = z - tri.az;
          const dot00 = v0x * v0x + v0z * v0z;
          const dot01 = v0x * v1x + v0z * v1z;
          const dot02 = v0x * v2x + v0z * v2z;
          const dot11 = v1x * v1x + v1z * v1z;
          const dot12 = v1x * v2x + v1z * v2z;
          const denom = dot00 * dot11 - dot01 * dot01;
          if (Math.abs(denom) < 1e-9) continue;
          const inv = 1 / denom;
          const u = (dot11 * dot02 - dot01 * dot12) * inv;
          const v = (dot00 * dot12 - dot01 * dot02) * inv;
          if (u >= -1e-4 && v >= -1e-4 && u + v <= 1.0001) {
            const hitY = tri.ay + u * (tri.cy - tri.ay) + v * (tri.by - tri.ay);
            if (hitY > minCheckY && hitY < ceilingY) {
              ceilingY = hitY;
            }
          }
        }
      }
    }
    return ceilingY;
  }

  // Reusable scratch buffers (zero per-frame/per-substep allocations in resolveHorizontal)
  private readonly tmpClosest = new THREE.Vector3();
  private readonly sampleYs: [number, number, number] = [0, 0, 0];
  private cylMark = new Uint32Array(0);
  private cylMarkGen = 0;

  /**
   * Resolves horizontal capsule penetration against all steep triangles + solid instanced cylinders + island rim.
   * Mutates `pos` (feet position) in-place and returns true if any wall contact occurred.
   */
  resolveHorizontal(pos: THREE.Vector3, radius: number, height: number, stepHeight = STEP_HEIGHT): boolean {
    const tmpClosest = this.tmpClosest;
    const sampleYs = this.sampleYs;
    let hitAny = false;
    this.placeMovers();
    const capBot = pos.y + stepHeight;
    const capTop = pos.y + height - 0.04;
    // Sample 3 vertical spheres along the player's torso capsule for crisp wall/railing/door-frame blocking
    sampleYs[0] = capBot + 0.02;
    sampleYs[1] = (capBot + capTop) * 0.5;
    sampleYs[2] = Math.max(capBot + 0.04, capTop - 0.02);

    if (this.cylMark.length < this.cyls.length) {
      this.cylMark = new Uint32Array(this.cyls.length);
    }

    for (let iter = 0; iter < 4; iter++) {
      let iterHit = false;
      const ix0 = Math.floor((pos.x - radius - 0.06) / this.cellSize);
      const ix1 = Math.floor((pos.x + radius + 0.06) / this.cellSize);
      const iz0 = Math.floor((pos.z - radius - 0.06) / this.cellSize);
      const iz1 = Math.floor((pos.z + radius + 0.06) / this.cellSize);
      const mark = this.nextMark();
      this.cylMarkGen = (this.cylMarkGen + 1) >>> 0;
      if (this.cylMarkGen === 0) {
        this.cylMark.fill(0);
        this.cylMarkGen = 1;
      }
      const cMark = this.cylMarkGen;

      // 1) Solid mesh triangles (walls, glass, balustrades, bridge parapets, rocket hull, columns, boulders)
      for (let ix = ix0; ix <= ix1; ix++) {
        for (let iz = iz0; iz <= iz1; iz++) {
          const bucket = this.grid.get(this.cellKey(ix, iz));
          if (!bucket) continue;
          for (let bi = 0; bi < bucket.length; bi++) {
            const tIdx = bucket[bi];
            if (tIdx < this.queryMark.length) {
              if (this.queryMark[tIdx] === mark) continue;
              this.queryMark[tIdx] = mark;
            }
            if (pushOutOfTri(this.tris[tIdx], pos, radius, capBot, capTop, sampleYs, tmpClosest)) {
              iterHit = true;
              hitAny = true;
            }
          }
        }
      }
      // Moving parts (door leaves), where they are now.
      for (const m of this.movers) {
        for (const tri of m.tris) {
          if (pushOutOfTri(tri, pos, radius, capBot, capTop, sampleYs, tmpClosest)) {
            iterHit = true;
            hitAny = true;
          }
        }
      }

      // 2) Solid instanced cylinder colliders (tree trunks, river boulders, barrels, rubble)
      for (let ix = ix0; ix <= ix1; ix++) {
        for (let iz = iz0; iz <= iz1; iz++) {
          const bucket = this.cylGrid.get(this.cellKey(ix, iz));
          if (!bucket) continue;
          for (let bi = 0; bi < bucket.length; bi++) {
            const cIdx = bucket[bi];
            if (this.cylMark[cIdx] === cMark) continue;
            this.cylMark[cIdx] = cMark;
            const cyl = this.cyls[cIdx];
            if (cyl.yMax < capBot || cyl.yMin > capTop) continue;
            const dx = pos.x - cyl.x;
            const dz = pos.z - cyl.z;
            const minD = radius + cyl.r;
            const dSq = dx * dx + dz * dz;
            if (dSq < minD * minD) {
              const d = Math.sqrt(dSq);
              const pen = minD - d + 0.0015;
              if (d > 1e-5) {
                pos.x += (dx / d) * pen;
                pos.z += (dz / d) * pen;
              } else {
                pos.x += pen;
              }
              iterHit = true;
              hitAny = true;
            }
          }
        }
      }

      // 3) Diorama island rim boundary (smooth circular ceramic rim barrier!)
      const rFromCenter = Math.hypot(pos.x, pos.z);
      if (rFromCenter > ISLAND_WALK_RADIUS) {
        const s = ISLAND_WALK_RADIUS / rFromCenter;
        pos.x *= s;
        pos.z *= s;
        iterHit = true;
        hitAny = true;
      }

      if (!iterHit) break;
    }

    return hitAny;
  }
}

/**
 * Keeps the walker's capsule (feet `pos`, `radius`, `height`) out of every train car (TRAIN_BODY:
 * boxes on the ground plane with a height range), sliding them along the sides like a wall.
 * Writes into `push` the velocity a moving car eases the walker to (off the line, and ahead of a
 * surface coming at them), from the car nearest to touching them; zero when none is in reach.
 */
export function resolveTrain(pos: THREE.Vector3, radius: number, height: number, push: { x: number; z: number; w: number }): void {
  push.w = 0;
  push.x = 0;
  push.z = 0;
  const speed = TRAIN_BODY.speed;
  const band = TRAIN_PUSH_BAND + speed * TRAIN_PUSH_REACH;
  const c = TRAIN_BODY.car;
  for (let i = 0; i < TRAIN_BODY.count; i++) {
    const o = i * TRAIN_CAR_STRIDE;
    if (pos.y + height < c[o + 6] || pos.y > c[o + 7] - 0.02) continue;
    const fx = c[o + 2], fz = c[o + 3], hl = c[o + 4], hw = c[o + 5];
    // Car frame: a along the track, b across (to the car's right, (fz, -fx)).
    const dx = pos.x - c[o], dz = pos.z - c[o + 1];
    const a = dx * fx + dz * fz;
    const b = dx * fz - dz * fx;
    const ea = a - Math.max(-hl, Math.min(hl, a));
    const eb = b - Math.max(-hw, Math.min(hw, b));
    const dist = Math.hypot(ea, eb);
    // Outward normal in the car frame (along, across) and how far to push out along it.
    let na = 0, nb = 0, pen = 0;
    if (dist < 1e-6) {
      // Inside (the car moved onto them this step): out by the shorter way.
      const pa = hl - Math.abs(a), pb = hw - Math.abs(b);
      if (pa < pb) { na = a < 0 ? -1 : 1; pen = pa + radius; } else { nb = b < 0 ? -1 : 1; pen = pb + radius; }
    } else {
      na = ea / dist; nb = eb / dist;
      if (dist < radius) pen = radius - dist;
    }
    if (pen > 0) {
      pen += 0.0015;
      pos.x += (na * fx + nb * fz) * pen;
      pos.z += (na * fz - nb * fx) * pen;
    }
    if (speed > 0.02 && dist < radius + band) {
      const t = Math.min(1, 1 - (Math.max(dist, radius) - radius) / band);
      const w = t * t * (3 - 2 * t);
      if (w > push.w) {
        // The car moves along +forward, so its surface comes at them at speed * na.
        const ahead = Math.max(0, speed * na + 0.3) * w;
        const off = (b < 0 ? -1 : 1) * TRAIN_PUSH_SPEED * w;
        push.w = w;
        push.x = (ahead * na) * fx + (ahead * nb + off) * fz;
        push.z = (ahead * na) * fz - (ahead * nb + off) * fx;
      }
    }
  }
}

