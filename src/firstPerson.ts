import * as THREE from 'three';
import { getTerrainHeight, getWaterSurfaceAt, type WaterSurfaceQuery } from './scene/terrain';
import { SCENE_PARAMS, type SceneVariant } from './scene/params';
import { WIND_UNIFORMS } from './scene/wind';
import { WATER_ENV_UNIFORMS } from './scene/water';
import { FoliageSprings, replaceSectionPlants } from './foliageSprings';
import { SpruceCrownStop } from './spruceCrownStop';
import { TRAIN_BODY, TRAIN_CAR_STRIDE, TRAIN_WALKER } from './scene/trainContact';
import { afterNextFrame } from './frameYield';
import { moverRootOf, walkerMoverOf } from './scene/walkerMover';

export type FoliageType = 'grass' | 'fern' | 'flower' | 'reed' | 'bush' | 'pine';

export interface FirstPersonWaterState {
  inWater: boolean;
  /** Water surface Y at player position (valid when inWater). */
  waterY: number;
  /** Feet depth below water surface (0 when dry). */
  wadeDepth: number;
  /** Camera eye depth below water surface (>0 underwater, <0 above water). */
  eyeSubmerge: number;
  /** Emerging wet-lens water droplet intensity (0..1, dries smoothly over ~3.5s). */
  wetLens: number;
  /** Horizontal wading speed (world units/s). */
  speed: number;
  /** Fresh landing/entry splash impulse (0..1) consumed per frame by audio/visuals. */
  splashImpulse: number;
}

export interface FoliageBrushContact {
  grass: number;
  fern: number;
  flower: number;
  reed: number;
  bush: number;
  pine: number;
  /** Horizontal walking speed in world units/s. */
  speed: number;
  posX: number;
  posY: number;
  posZ: number;
}

export interface FirstPersonHandle {
  update: (dt: number) => void;
  reset: () => void;
  isPointerLocked: () => boolean;
  getWaterState: () => FirstPersonWaterState;
  getState: () => {
    x: number;
    y: number;
    z: number;
    yaw: number;
    pitch: number;
    grounded: boolean;
    colliderTriangles: number;
    colliderCylinders: number;
    foliageIndexed: number;
    foliageContact: FoliageBrushContact;
    water: FirstPersonWaterState;
    /** The eased velocity a moving train car is pushing the walker with (x, z). */
    trainPush: [number, number];
  };
  /** Test helper: simulate movement inputs for one physics tick (used by automated collision tests). */
  stepInput: (dt: number, input: { forward?: number; right?: number; sprint?: boolean; crouch?: boolean; jump?: boolean }) => void;
  /** Test helper: teleport player feet directly to (x, y, z) and orient yaw/pitch. */
  setPose: (x: number, y: number, z: number, yaw?: number, pitch?: number) => void;
  /**
   * Dev (dev/hotSection.ts): builds what the walker reads from a section (the colliders, the plants it
   * brushes and pushes) for the scene with the section's `next` root in place of its `old` one, in
   * slices while the walker uses the old ones; the result switches to them.
   */
  stageSection?: (old: THREE.Object3D, next: THREE.Object3D) => Promise<() => void>;
  dispose: () => void;
}

interface TriCollider {
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  cx: number; cy: number; cz: number;
  nx: number; ny: number; nz: number;
  minX: number; maxX: number;
  minY: number; maxY: number;
  minZ: number; maxZ: number;
}

/** A moving part's solid (scene/walkerMover.ts): its local triangles, put where the part is now. */
interface MoverCollider {
  obj: THREE.Object3D;
  local: Float32Array;
  tris: TriCollider[];
  /** The world matrix the tris were made for. */
  at: Float32Array;
}

interface CylCollider {
  x: number;
  z: number;
  yMin: number;
  yMax: number;
  r: number;
}

// Architectural diorama scale (doors ~0.75-1.05 tall, walkways ~0.50-0.80 wide)
const PLAYER_RADIUS = 0.14;
const PLAYER_HEIGHT = 0.60;
const EYE_HEIGHT_STAND = 0.50;
const EYE_HEIGHT_CROUCH = 0.30;
const STEP_HEIGHT = 0.24;
// Extra step clearance when climbing out of riverbeds/ponds onto banks and wet stones.
const WATER_STEP_HEIGHT = 0.38;
// Dev: the main-thread time a slice of a staged collider build may take before it lets a frame draw.
const STAGE_SLICE_MS = 8;
const WALK_SPEED = 1.48;
// Walked distance behind the walker over which pushed foliage stays parted (was ~v / 3.2 s at walk speed).
const FOLIAGE_WAKE_LENGTH = 0.45;
const SPRINT_SPEED = 2.50;
const CROUCH_SPEED = 0.80;
const JUMP_SPEED = 2.75;
const GRAVITY = 9.2;
const COYOTE_TIME = 0.12;
const JUMP_BUFFER_TIME = 0.12;
const ISLAND_WALK_RADIUS = SCENE_PARAMS.island.radius - 0.26;
// A moving train car eases the walker aside within a band of its body (TRAIN_PUSH_BAND, wider by
// TRAIN_PUSH_REACH s of the car's speed): off the line at up to TRAIN_PUSH_SPEED, and ahead of a
// surface coming at them a little faster than it comes. The push comes on and off over
// TRAIN_PUSH_EASE s, so it is never a shove.
const TRAIN_PUSH_BAND = 0.12;
const TRAIN_PUSH_REACH = 0.3;
const TRAIN_PUSH_SPEED = 1.1;
const TRAIN_PUSH_EASE = 0.15;

const SKIP_SUBTREE_RE =
  /ivy|foliage|grass|flower|fern|shrub|bush|pine|spire|cloud|bird|butterfly|firefly|smoke|mist|water|foam|backdrop|sky|table|plate|shadow|cattail|reed|lily|mushroom|sheep|sunbeam|particle|spray|eddy|brook|stream|pour|moss|skirt|lip|root|clod|hen_|rabbit/i;

// Instanced decks walked on their tops: each instance adds its bounding-box top as floor. The rail ties
// are instanced, so without this the only floor on a bridge was the two girders and you fell between.
const INSTANCED_FLOOR_RE = /railwaySleepers/;

const INSTANCED_CYL_RE =
  /treeTrunks|waterfallWetBoulders|riverbankStones|millTailraceRocks|cooperedBarrels|firewoodStack|castleRubble/i;

function ancestorMatches(obj: THREE.Object3D, re: RegExp): boolean {
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    if (cur.name && re.test(cur.name)) return true;
    cur = cur.parent;
  }
  return false;
}

function isInsideNamedSubtree(obj: THREE.Object3D, name: string): boolean {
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
function closestPointOnTriangle(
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
function pushOutOfTri(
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
function makeTri(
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
class ColliderWorld {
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
function resolveTrain(pos: THREE.Vector3, radius: number, height: number, push: { x: number; z: number; w: number }): void {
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

interface FoliagePoint {
  x: number;
  y: number;
  z: number;
  r: number;
  h: number;
  kind: 0 | 1 | 2 | 3 | 4 | 5; // 0:grass 1:fern 2:flower 3:reed 4:bush 5:pine
}

const FOLIAGE_MESH_KIND: Array<{ re: RegExp; kind: FoliagePoint['kind']; radius: number; vertHalf: number; yOff: number }> = [
  { re: /^grassTufts$/i, kind: 0, radius: 0.42, vertHalf: 0.45, yOff: 0.08 },
  { re: /^fernRosettes$/i, kind: 1, radius: 0.64, vertHalf: 0.52, yOff: 0.16 },
  { re: /^wildflowerStems$|^wildflowerSpires$/i, kind: 2, radius: 0.48, vertHalf: 0.50, yOff: 0.14 },
  { re: /^riverbankReedsAndCattails$/i, kind: 3, radius: 0.62, vertHalf: 0.65, yOff: 0.24 },
  { re: /^bushFoliage$/i, kind: 4, radius: 0.66, vertHalf: 0.68, yOff: 0.0 },
  { re: /^pineBoughs$/i, kind: 5, radius: 0.88, vertHalf: 0.72, yOff: -0.06 },
];

/**
 * Spatial-hashed botanical proximity sensor built once from the live instanced vegetation meshes.
 * Reports per-type contact density (0..1) in O(1) time with zero per-frame allocations so audio foley
 * can layer distinct rustles for grass, ferns, flowers, reeds, leafy bushes, and spruce boughs.
 */
class FoliageSensor {
  private readonly pts: FoliagePoint[] = [];
  private readonly grid = new Map<number, number[]>();
  private readonly cellSize = 0.92;

  /** The plants under `roots`: the scene, or (dev) the scene with a rebuilt section's new root in place. */
  constructor(roots: readonly THREE.Object3D[]) {
    for (const root of roots) root.updateMatrixWorld(true);
    const instMat = new THREE.Matrix4();
    const worldMat = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3();

    for (const root of roots) root.traverse((obj) => {
      if (!(obj instanceof THREE.InstancedMesh) || !obj.visible || !obj.name) return;
      const spec = FOLIAGE_MESH_KIND.find((s) => s.re.test(obj.name));
      if (!spec) return;

      for (let i = 0; i < obj.count; i++) {
        obj.getMatrixAt(i, instMat);
        worldMat.multiplyMatrices(obj.matrixWorld, instMat);
        worldMat.decompose(pos, quat, scl);
        const avgS = Math.max(0.45, Math.min(2.2, (Math.abs(scl.x) + Math.abs(scl.z)) * 0.5));
        const r = spec.radius * Math.min(1.65, Math.sqrt(avgS));
        const idx = this.pts.length;
        this.pts.push({
          x: pos.x,
          y: pos.y + spec.yOff * avgS,
          z: pos.z,
          r,
          h: spec.vertHalf,
          kind: spec.kind,
        });
        const ix = Math.floor(pos.x / this.cellSize);
        const iz = Math.floor(pos.z / this.cellSize);
        const key = this.cellKey(ix, iz);
        let bucket = this.grid.get(key);
        if (!bucket) {
          bucket = [];
          this.grid.set(key, bucket);
        }
        bucket.push(idx);
      }
    });
  }

  get count(): number {
    return this.pts.length;
  }

  private cellKey(ix: number, iz: number): number {
    return ((ix + 4096) & 0x1fff) | (((iz + 4096) & 0x1fff) << 13);
  }

  sample(x: number, torsoY: number, z: number, out: FoliageBrushContact): void {
    let g = 0;
    let fe = 0;
    let fl = 0;
    let re = 0;
    let bu = 0;
    let pi = 0;

    const ix0 = Math.floor((x - 1.05) / this.cellSize);
    const ix1 = Math.floor((x + 1.05) / this.cellSize);
    const iz0 = Math.floor((z - 1.05) / this.cellSize);
    const iz1 = Math.floor((z + 1.05) / this.cellSize);

    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const bucket = this.grid.get(this.cellKey(ix, iz));
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length; bi++) {
          const p = this.pts[bucket[bi]];
          const dy = Math.abs(p.y - torsoY);
          if (dy > p.h) continue;
          const dx = p.x - x;
          const dz = p.z - z;
          const dSq = dx * dx + dz * dz;
          const rSq = p.r * p.r;
          if (dSq >= rSq) continue;
          const d = Math.sqrt(dSq);
          const w = (1 - d / p.r) * (1 - dy / p.h);
          switch (p.kind) {
            case 0: g += w * 0.55; break;
            case 1: fe += w * 0.85; break;
            case 2: fl += w * 0.65; break;
            case 3: re += w * 0.90; break;
            case 4: bu += w * 0.42; break;
            case 5: pi += w * 0.52; break;
          }
        }
      }
    }

    // Soft saturating knee (1 - e^-x) so dense clusters feel rich without harsh clipping
    out.grass = 1 - Math.exp(-g);
    out.fern = 1 - Math.exp(-fe);
    out.flower = 1 - Math.exp(-fl);
    out.reed = 1 - Math.exp(-re);
    out.bush = 1 - Math.exp(-bu);
    out.pine = 1 - Math.exp(-pi);
  }
}

/**
 * Lightweight zero-allocation pooled 3D water-splash droplet spray around the wading player's feet.
 * Hidden (`visible = false`) when no droplets are active -> 0 draw calls on dry land!
 */
class WadingSplashSystem {
  private readonly maxCount = 48;
  private readonly pos: Float32Array;
  private readonly vel: Float32Array;
  private readonly life: Float32Array;
  private readonly maxLife: Float32Array;
  private readonly alpha: Float32Array;
  private readonly size: Float32Array;
  private readonly geo: THREE.BufferGeometry;
  private readonly mat: THREE.ShaderMaterial;
  private readonly points: THREE.Points;
  private readonly scene: THREE.Scene;
  private cursor = 0;
  private rngState = 0x9e3779b9;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    const n = this.maxCount;
    this.pos = new Float32Array(n * 3);
    this.vel = new Float32Array(n * 3);
    this.life = new Float32Array(n);
    this.maxLife = new Float32Array(n);
    this.alpha = new Float32Array(n);
    this.size = new Float32Array(n);

    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1));
    this.geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));

    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uNight: WATER_ENV_UNIFORMS.uWaterNight,
      },
      vertexShader: /* glsl */ `
        attribute float aAlpha;
        attribute float aSize;
        varying float vAlpha;
        void main() {
          vAlpha = aAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp((aSize * 260.0) / max(-mv.z, 0.12), 1.5, 18.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uNight;
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.01) discard;
          vec2 p = gl_PointCoord - 0.5;
          float r2 = dot(p, p);
          if (r2 > 0.25) discard;
          float rim = smoothstep(0.25, 0.04, r2);
          float spec = exp(-dot(p - vec2(-0.12, -0.14), p - vec2(-0.12, -0.14)) * 28.0);
          vec3 col = mix(vec3(0.76, 0.94, 0.96), vec3(0.22, 0.34, 0.48), uNight) + vec3(0.32, 0.36, 0.38) * spec * (1.0 - uNight * 0.7);
          gl_FragColor = vec4(col, rim * vAlpha * 0.82);
        }
      `,
      transparent: true,
      depthWrite: false,
    });

    this.points = new THREE.Points(this.geo, this.mat);
    this.points.name = 'wadingSplashSpray';
    this.points.frustumCulled = false;
    this.points.visible = false;
    this.points.renderOrder = 3;
    scene.add(this.points);
  }

  private rand(): number {
    let x = this.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x;
    return ((x >>> 0) & 0xffffff) / 0x1000000;
  }

  emit(x: number, waterY: number, z: number, count: number, power: number, vxBias = 0, vzBias = 0): void {
    for (let k = 0; k < count; k++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % this.maxCount;
      const ang = this.rand() * Math.PI * 2;
      const rad = 0.07 + this.rand() * 0.14;
      const outSpd = (0.35 + this.rand() * 0.65) * power;
      const upSpd = (0.85 + this.rand() * 1.15) * power;
      this.pos[i * 3] = x + Math.cos(ang) * rad;
      this.pos[i * 3 + 1] = waterY + 0.015 + this.rand() * 0.04;
      this.pos[i * 3 + 2] = z + Math.sin(ang) * rad;
      this.vel[i * 3] = Math.cos(ang) * outSpd + vxBias * 0.35;
      this.vel[i * 3 + 1] = upSpd;
      this.vel[i * 3 + 2] = Math.sin(ang) * outSpd + vzBias * 0.35;
      const ml = 0.28 + this.rand() * 0.28;
      this.life[i] = ml;
      this.maxLife[i] = ml;
      this.alpha[i] = 1.0;
      this.size[i] = (0.014 + this.rand() * 0.018) * (0.75 + 0.35 * power);
    }
    this.points.visible = true;
  }

  step(dt: number, waterY: number): void {
    if (!this.points.visible) return;
    let alive = 0;
    for (let i = 0; i < this.maxCount; i++) {
      const rem = this.life[i];
      if (rem <= 0) {
        this.alpha[i] = 0;
        continue;
      }
      const nextRem = rem - dt;
      if (nextRem <= 0) {
        this.life[i] = 0;
        this.alpha[i] = 0;
        continue;
      }
      this.life[i] = nextRem;
      const i3 = i * 3;
      this.vel[i3 + 1] -= 5.6 * dt;
      this.pos[i3] += this.vel[i3] * dt;
      this.pos[i3 + 1] += this.vel[i3 + 1] * dt;
      this.pos[i3 + 2] += this.vel[i3 + 2] * dt;
      if (this.pos[i3 + 1] < waterY - 0.02 && this.vel[i3 + 1] < 0) {
        this.life[i] = 0;
        this.alpha[i] = 0;
        continue;
      }
      const u = nextRem / Math.max(0.01, this.maxLife[i]);
      this.alpha[i] = Math.min(1, u * 1.45);
      alive++;
    }
    if (alive === 0) {
      this.points.visible = false;
      return;
    }
    (this.geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
  }

  reset(): void {
    this.life.fill(0);
    this.alpha.fill(0);
    this.points.visible = false;
  }

  dispose(): void {
    this.scene.remove(this.points);
    this.geo.dispose();
    this.mat.dispose();
  }
}

export function createFirstPersonController(
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  domElement: HTMLElement,
  variant: SceneVariant,
  opts: { isCapture?: boolean; onUserInteract?: () => void } = {}
): FirstPersonHandle {
  let colliders = new ColliderWorld();
  for (const steps = colliders.add([scene]); !steps.next().done; );
  let foliageSensor = new FoliageSensor([scene]);
  let crownStop = new SpruceCrownStop([scene]);
  const foliageSprings = new FoliageSprings([scene]);
  const splashSpray = new WadingSplashSystem(scene);

  // Switch camera to natural crisp first-person optics
  camera.fov = 62;
  camera.near = 0.04;
  camera.far = 90;
  camera.rotation.order = 'YXZ';
  camera.updateProjectionMatrix();

  // Scenic spawn point right on the stone arch bridge crown facing the hero architecture!
  const spawn =
    variant === 'modern'
      ? { x: 1.98, y: 1.56, z: 2.35, yaw: 1.32, pitch: 0.07 } // On stone arch bridge looking across stepping stones at the curved modern villa
      : variant === 'train'
        ? { x: 1.95, y: 1.56, z: 2.34, yaw: 1.15, pitch: 0.22 } // On stone arch bridge looking up at the elevated viaduct & steam train
        : { x: 1.95, y: 1.56, z: 2.34, yaw: 1.30, pitch: 0.04 }; // On stone arch bridge looking toward watermill, rocking-chair villager & cottages

  const feetPos = new THREE.Vector3();
  const prevFeetPos = new THREE.Vector3();
  const smoothVel = new THREE.Vector3();
  const waterQuery: WaterSurfaceQuery = { inWater: false, waterY: -10, flowX: 0, flowZ: 0, turbulence: 0 };
  const waterState: FirstPersonWaterState = {
    inWater: false,
    waterY: -10,
    wadeDepth: 0,
    eyeSubmerge: -10,
    wetLens: 0,
    speed: 0,
    splashImpulse: 0,
  };
  const foliageContact: FoliageBrushContact = {
    grass: 0,
    fern: 0,
    flower: 0,
    reed: 0,
    bush: 0,
    pine: 0,
    speed: 0,
    posX: 0,
    posY: 0,
    posZ: 0,
  };
  let velX = 0;
  let velZ = 0;
  let velY = 0;
  let coyoteTimer = 0;
  let jumpBufferTimer = 0;
  let prevJumpDown = false;
  // Eased push from a moving train car (world velocity) toward the target its contact last set.
  const trainPush = { x: 0, z: 0, w: 0 };
  let trainPushVx = 0;
  let trainPushVz = 0;
  let yaw = spawn.yaw;
  let pitch = spawn.pitch;
  let targetYaw = spawn.yaw;
  let targetPitch = spawn.pitch;
  let grounded = true;
  let prevGrounded = true;
  let wasInWater = false;
  let smoothEyeY = 0;
  let waterDip = 0;
  let waterDipVel = 0;
  let bobPhase = 0;
  let bobAmount = 0;
  let smoothWadeAmt = 0;
  let splashPulse = 0;
  let wadeStepAccum = 0;

  const syncWaterImmediate = () => {
    getWaterSurfaceAt(feetPos.x, feetPos.z, variant, waterQuery);
    const depth = waterQuery.inWater ? Math.max(0, waterQuery.waterY - feetPos.y) : 0;
    const inW = depth > 0.02;
    waterState.inWater = inW;
    waterState.waterY = waterQuery.waterY;
    waterState.wadeDepth = depth;
    waterState.eyeSubmerge = waterQuery.inWater ? waterQuery.waterY - smoothEyeY : -10;
    waterState.wetLens = waterState.eyeSubmerge > -0.02 ? 0.95 : (inW ? 0.28 : 0);
    waterState.speed = 0;
    waterState.splashImpulse = 0;
    wasInWater = inW;
    smoothWadeAmt = inW ? Math.min(1, depth / 0.14) : 0;
    splashPulse = inW ? 0.35 : 0;
    wadeStepAccum = 0;
    splashSpray.reset();
    WATER_ENV_UNIFORMS.uPlayerWaterPos.value.set(feetPos.x, waterQuery.waterY, feetPos.z, smoothWadeAmt);
    WATER_ENV_UNIFORMS.uPlayerWaterVel.value.set(0, 0, 0, splashPulse);
    WATER_ENV_UNIFORMS.uPlayerWakePos.value.set(feetPos.x, waterQuery.waterY, feetPos.z);
  };

  const syncFoliageUniformsImmediate = () => {
    const torsoY = feetPos.y + 0.30;
    WIND_UNIFORMS.uPlayerActive.value = 1.0;
    WIND_UNIFORMS.uPlayerPos.value.set(feetPos.x, torsoY, feetPos.z);
    WIND_UNIFORMS.uPlayerTrailPos.value.set(feetPos.x, torsoY, feetPos.z);
    WIND_UNIFORMS.uPlayerVel.value.set(0, 0, 0);
    WIND_UNIFORMS.uPlayerHeading.value.set(0, 0);
    foliageSprings.reset();
    prevFeetPos.copy(feetPos);
    smoothVel.set(0, 0, 0);
    foliageSensor.sample(feetPos.x, torsoY, feetPos.z, foliageContact);
    foliageContact.speed = 0;
    foliageContact.posX = feetPos.x;
    foliageContact.posY = torsoY;
    foliageContact.posZ = feetPos.z;
    syncWaterImmediate();
  };

  const reset = () => {
    const startGround = colliders.sampleFloorY(spawn.x, spawn.z, spawn.y, 0.35);
    feetPos.set(spawn.x, startGround, spawn.z);
    colliders.resolveHorizontal(feetPos, PLAYER_RADIUS, PLAYER_HEIGHT);
    velX = 0;
    velZ = 0;
    velY = 0;
    coyoteTimer = 0;
    jumpBufferTimer = 0;
    prevJumpDown = false;
    yaw = spawn.yaw;
    pitch = spawn.pitch;
    targetYaw = spawn.yaw;
    targetPitch = spawn.pitch;
    grounded = true;
    prevGrounded = true;
    smoothEyeY = feetPos.y + EYE_HEIGHT_STAND;
    waterDip = 0;
    waterDipVel = 0;
    bobPhase = 0;
    bobAmount = 0;
    syncFoliageUniformsImmediate();
    applyCameraPose();
  };

  const applyCameraPose = () => {
    const bobAmp = waterState.inWater ? 0.015 : 0.011;
    const bobOffset = Math.sin(bobPhase * 2.0) * bobAmp * bobAmount;
    const wadeRoll = waterState.inWater ? Math.sin(bobPhase) * 0.0085 * bobAmount * smoothWadeAmt : 0;
    camera.position.set(feetPos.x, smoothEyeY + waterDip + bobOffset, feetPos.z);
    camera.rotation.set(pitch, yaw, wadeRoll, 'YXZ');
    camera.updateMatrixWorld(true);
  };

  // =========================================================================
  // MINIMALIST CROSSHAIR + CLICK-TO-EXPLORE HINT OVERLAY
  // =========================================================================
  let crosshairEl: HTMLDivElement | null = null;
  let hintEl: HTMLDivElement | null = null;

  if (!opts.isCapture) {
    crosshairEl = document.createElement('div');
    crosshairEl.className = 'fp-crosshair';
    crosshairEl.setAttribute('aria-hidden', 'true');
    crosshairEl.innerHTML =
      '<span class="fp-ch-line fp-ch-top"></span>' +
      '<span class="fp-ch-line fp-ch-bot"></span>' +
      '<span class="fp-ch-line fp-ch-left"></span>' +
      '<span class="fp-ch-line fp-ch-right"></span>' +
      '<span class="fp-ch-dot"></span>';
    document.body.appendChild(crosshairEl);

    hintEl = document.createElement('div');
    hintEl.className = 'fp-hint';
    hintEl.innerHTML =
      '<strong>First-Person Walk</strong>' +
      '<span>Click to look · WASD move · Shift sprint · Space jump · C crouch · R reset · Esc unlock</span>';
    document.body.appendChild(hintEl);
  }

  // =========================================================================
  // KEYBOARD + POINTER LOCK / DRAG LOOK INPUT
  // =========================================================================
  const keys = new Set<string>();
  let pointerLocked = false;
  let isDragging = false;
  let lastDragX = 0;
  let lastDragY = 0;

  const updateHudLockState = () => {
    pointerLocked = document.pointerLockElement === domElement;
    crosshairEl?.classList.toggle('is-locked', pointerLocked);
    hintEl?.classList.toggle('is-locked', pointerLocked);
  };

  const onPointerLockChange = () => updateHudLockState();

  const onMouseMove = (e: MouseEvent) => {
    if (pointerLocked) {
      const sensitivity = 0.0021;
      // Clamp pointer-lock single-frame spikes (known Chromium bug) so the camera never jerks.
      const mx = Math.max(-120, Math.min(120, e.movementX));
      const my = Math.max(-120, Math.min(120, e.movementY));
      targetYaw -= mx * sensitivity;
      targetPitch = Math.max(-Math.PI * 0.46, Math.min(Math.PI * 0.46, targetPitch - my * sensitivity));
    } else if (isDragging) {
      const dx = Math.max(-120, Math.min(120, e.clientX - lastDragX));
      const dy = Math.max(-120, Math.min(120, e.clientY - lastDragY));
      lastDragX = e.clientX;
      lastDragY = e.clientY;
      const sensitivity = 0.0036;
      targetYaw -= dx * sensitivity;
      targetPitch = Math.max(-Math.PI * 0.46, Math.min(Math.PI * 0.46, targetPitch - dy * sensitivity));
    }
  };

  // A click uses what is in reach (a door: scene/walkerMover.ts): under the crosshair when the
  // pointer is locked, else under the pointer (touch, drag look), if it did not drag.
  const USE_REACH = 1.0;
  const CLICK_SLOP_PX = 6;
  const useRay = new THREE.Raycaster();
  useRay.far = USE_REACH;
  const useNdc = new THREE.Vector2();
  let clickFrom: { x: number; y: number } | null = null;
  const useAt = (ndcX: number, ndcY: number) => {
    // The dev picker (dev/objectPicker.ts) takes the scene's clicks while it marks.
    if (domElement.dataset.picking) return;
    const movers: THREE.Object3D[] = [];
    scene.traverse((o) => {
      if (walkerMoverOf(o)) movers.push(o);
    });
    if (!movers.length) return;
    useRay.setFromCamera(useNdc.set(ndcX, ndcY), camera);
    const hit = useRay.intersectObjects(movers, true)[0];
    const root = hit ? moverRootOf(hit.object) : null;
    if (root) walkerMoverOf(root)!.use();
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    opts.onUserInteract?.();
    if (pointerLocked) useAt(0, 0);
    else clickFrom = { x: e.clientX, y: e.clientY };
    if (!pointerLocked) {
      if (e.pointerType === 'mouse' && typeof domElement.requestPointerLock === 'function') {
        try {
          const maybePromise = domElement.requestPointerLock() as unknown as Promise<void> | undefined;
          if (maybePromise && typeof maybePromise.catch === 'function') {
            maybePromise.catch(() => {});
          }
        } catch {
          // Fallback to drag look when pointer lock is unavailable
        }
      }
      isDragging = true;
      lastDragX = e.clientX;
      lastDragY = e.clientY;
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    isDragging = false;
    if (clickFrom && Math.hypot(e.clientX - clickFrom.x, e.clientY - clickFrom.y) <= CLICK_SLOP_PX) {
      const r = domElement.getBoundingClientRect();
      useAt(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    }
    clickFrom = null;
  };

  const onKeyDown = (e: KeyboardEvent) => {
    keys.add(e.code);
    if (
      e.code === 'Space' ||
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight'
    ) {
      e.preventDefault();
    }
    if (e.code === 'KeyR') {
      reset();
    }
    opts.onUserInteract?.();
  };

  const onKeyUp = (e: KeyboardEvent) => {
    keys.delete(e.code);
  };

  const onBlur = () => {
    keys.clear();
    isDragging = false;
  };

  document.addEventListener('pointerlockchange', onPointerLockChange);
  window.addEventListener('mousemove', onMouseMove);
  domElement.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);

  // =========================================================================
  // FIXED-SUBSTEP CAPSULE PHYSICS + AUTO-STEP + CEILING + WALL SLIDING
  // =========================================================================
  const stepPhysics = (
    dt: number,
    forwardIn: number,
    rightIn: number,
    sprint: boolean,
    crouch: boolean,
    wantJump: boolean
  ) => {
    const safeDt = Math.min(0.05, Math.max(0, dt));
    if (safeDt <= 0) return;

    // Ultra-low-latency look smoothing: eliminates mouse/trackpad stepping jitter while staying razor-sharp.
    const lookLerp = 1 - Math.exp(-safeDt * 44.0);
    yaw += (targetYaw - yaw) * lookLerp;
    pitch += (targetPitch - pitch) * lookLerp;

    // Sample water at feet BEFORE motion so wading feel & effortless bank climb-out apply naturally.
    getWaterSurfaceAt(feetPos.x, feetPos.z, variant, waterQuery);
    const preWadeDepth = waterQuery.inWater ? Math.max(0, waterQuery.waterY - feetPos.y) : 0;
    const preInWater = preWadeDepth > 0.02;
    const wadeDrag = preInWater ? 1.0 - Math.min(0.28, preWadeDepth * 0.55) : 1.0;
    const activeStep = preInWater ? WATER_STEP_HEIGHT : STEP_HEIGHT;

    const curHeight = crouch ? 0.42 : PLAYER_HEIGHT;
    const speed = (crouch ? CROUCH_SPEED : sprint ? SPRINT_SPEED : WALK_SPEED) * wadeDrag;

    let wishX = 0;
    let wishZ = 0;
    let dirX = 0;
    let dirZ = 0;
    const mag = Math.hypot(forwardIn, rightIn);
    if (mag > 1e-4) {
      const f = forwardIn / Math.max(1, mag);
      const r = rightIn / Math.max(1, mag);
      const sinY = Math.sin(yaw);
      const cosY = Math.cos(yaw);
      // Forward is (-sin(yaw), -cos(yaw)), Right is (cos(yaw), -sin(yaw))
      dirX = -sinY * f + cosY * r;
      dirZ = -cosY * f - sinY * r;
      wishX = dirX * speed;
      wishZ = dirZ * speed;
    }

    // Smooth horizontal acceleration & deceleration (crisp on ground, responsive in air).
    const rate = grounded ? (mag > 1e-4 ? 20.0 : 18.0) : (mag > 1e-4 ? 8.5 : 3.5);
    const accelLerp = 1 - Math.exp(-safeDt * rate);
    velX += (wishX - velX) * accelLerp;
    velZ += (wishZ - velZ) * accelLerp;
    if (mag <= 1e-4 && Math.hypot(velX, velZ) < 0.01) {
      velX = 0;
      velZ = 0;
    }

    let moveX = velX;
    let moveZ = velZ;

    // Gentle downstream current tug only when idling or moving with the stream (never fights bank exit!).
    if (preInWater && grounded) {
      const aheadTerrain = mag > 1e-4 ? getTerrainHeight(feetPos.x + dirX * 0.35, feetPos.z + dirZ * 0.35) : feetPos.y;
      if (aheadTerrain <= feetPos.y + 0.04) {
        const currentPush = Math.min(0.11, preWadeDepth * 0.22) * (0.5 + 0.5 * waterQuery.turbulence);
        moveX += waterQuery.flowX * currentPush;
        moveZ += waterQuery.flowZ * currentPush;
      }
    }

    // A moving car within reach eases the walker off the line (weight from the last contact).
    const pushLerp = 1 - Math.exp(-safeDt / TRAIN_PUSH_EASE);
    trainPushVx += (trainPush.x - trainPushVx) * pushLerp;
    trainPushVz += (trainPush.z - trainPushVz) * pushLerp;
    moveX += trainPushVx;
    moveZ += trainPushVz;

    // Coyote time + jump buffer: responsive jumping over rocks, stairs, and out of deep water.
    if (grounded || preInWater) coyoteTimer = COYOTE_TIME;
    else coyoteTimer = Math.max(0, coyoteTimer - safeDt);

    const jumpPressed = wantJump && !prevJumpDown;
    prevJumpDown = wantJump;
    if (jumpPressed || (wantJump && preInWater && velY <= 0.1)) jumpBufferTimer = JUMP_BUFFER_TIME;
    else jumpBufferTimer = Math.max(0, jumpBufferTimer - safeDt);

    if (jumpBufferTimer > 0 && coyoteTimer > 0) {
      // Slightly boosted water-exit jump so climbing out of any river or waterfall pool is effortless.
      velY = JUMP_SPEED * (preInWater ? 1.06 : 1.0);
      grounded = false;
      coyoteTimer = 0;
      jumpBufferTimer = 0;
    }

    // Sub-step horizontal motion so fast sprints NEVER tunnel through slim glass walls or railings!
    const totalHoriz = Math.hypot(moveX, moveZ) * safeDt;
    const substeps = Math.max(1, Math.min(6, Math.ceil(totalHoriz / (PLAYER_RADIUS * 0.45))));
    const subDt = safeDt / substeps;

    for (let s = 0; s < substeps; s++) {
      const startX = feetPos.x;
      const startZ = feetPos.z;
      feetPos.x += moveX * subDt;
      feetPos.z += moveZ * subDt;
      // The eye stops short of the spruce bough in front of it (the push cannot part that one).
      crownStop.limit(startX, startZ, feetPos, feetPos.y + (crouch ? EYE_HEIGHT_CROUCH : EYE_HEIGHT_STAND));

      // Resolve walls/railing/trees/boulders/island rim, then the train (last: never left inside it)
      const hitWall = colliders.resolveHorizontal(feetPos, PLAYER_RADIUS, curHeight, activeStep);
      resolveTrain(feetPos, PLAYER_RADIUS, curHeight, trainPush);

      // Bank-mantle assist: if walking in water into a steep riverbank/ledge, smoothly lift onto the bank.
      if (preInWater && hitWall && mag > 0.1) {
        const probeX = startX + dirX * 0.30;
        const probeZ = startZ + dirZ * 0.30;
        const bankY = colliders.sampleFloorY(probeX, probeZ, feetPos.y, 0.58);
        if (bankY > feetPos.y + 0.05 && bankY - feetPos.y <= 0.58) {
          const ceilY = colliders.sampleCeilingY(probeX, probeZ, bankY, curHeight);
          if (bankY + curHeight < ceilY - 0.02) {
            feetPos.y = Math.min(bankY, feetPos.y + safeDt * 3.4);
            feetPos.x = startX + dirX * Math.max(speed * 0.65, 0.9) * subDt;
            feetPos.z = startZ + dirZ * Math.max(speed * 0.65, 0.9) * subDt;
            colliders.resolveHorizontal(feetPos, PLAYER_RADIUS, curHeight, Math.max(activeStep, bankY - feetPos.y + 0.04));
          }
        }
      }

      // Vertical gravity + ground + smooth stair auto-step
      velY -= GRAVITY * subDt;
      const nextY = feetPos.y + velY * subDt;

      // Check ceiling clearance when rising
      if (velY > 0) {
        const ceilY = colliders.sampleCeilingY(feetPos.x, feetPos.z, feetPos.y, curHeight);
        if (nextY + curHeight > ceilY - 0.02) {
          feetPos.y = Math.max(feetPos.y, ceilY - curHeight - 0.02);
          velY = 0;
        } else {
          feetPos.y = nextY;
        }
      } else {
        feetPos.y = nextY;
      }

      const floorY = colliders.sampleFloorY(feetPos.x, feetPos.z, feetPos.y, activeStep);
      const stickTol = grounded && velY <= 0.05 ? 0.10 : 0.02;
      if (feetPos.y <= floorY + stickTol && velY <= 0.05) {
        // Snap smoothly onto floor / stair tread / bridge arch / riverbank (including downhill slope hugging)
        if (floorY - feetPos.y <= activeStep + 0.02) {
          feetPos.y = floorY;
          velY = 0;
          grounded = true;
        }
      } else {
        grounded = false;
      }

      // Secondary horizontal pass after vertical step-up in case new elevation touches an overhanging soffit/railing
      colliders.resolveHorizontal(feetPos, PLAYER_RADIUS, curHeight, activeStep);
      resolveTrain(feetPos, PLAYER_RADIUS, curHeight, trainPush);
    }
    TRAIN_WALKER.active = true;
    TRAIN_WALKER.x = feetPos.x;
    TRAIN_WALKER.y = feetPos.y;
    TRAIN_WALKER.z = feetPos.z;
    TRAIN_WALKER.radius = PLAYER_RADIUS;

    // Smooth camera eye height easing (buttery stair climbing + natural chin-above-water chest-wading posture!)
    // Standing keeps eyes comfortably above the rippling surface in deep river channels (NO swimming, NO ugly near-plane slice!);
    // crouching (C) intentionally ducks the camera cleanly underwater!
    let targetEyeY = feetPos.y + (crouch ? EYE_HEIGHT_CROUCH : EYE_HEIGHT_STAND);
    if (!crouch && preInWater && preWadeDepth > 0.34) {
      targetEyeY = Math.max(targetEyeY, waterQuery.waterY + 0.145);
    }
    const eyeLerp = 1 - Math.exp(-safeDt * 18.0);
    smoothEyeY += (targetEyeY - smoothEyeY) * eyeLerp;

    // Gentle organic head-bob (heavier, slower wading stride when walking in water!)
    const moving = grounded && mag > 0.05;
    bobAmount += ((moving ? (sprint ? 1.25 : 0.85) : 0) - bobAmount) * (1 - Math.exp(-safeDt * 10));
    if (moving) {
      const strideRate = preInWater ? (sprint ? 4.4 : 3.4) : (sprint ? 6.6 : 4.8);
      bobPhase += safeDt * strideRate;
    }

    // Update GPU foliage push-away uniforms + lagging elastic wake + botanical proximity sensor!
    const actualVx = (feetPos.x - prevFeetPos.x) / safeDt;
    const actualVz = (feetPos.z - prevFeetPos.z) / safeDt;
    prevFeetPos.copy(feetPos);
    const velLerp = 1 - Math.exp(-safeDt * 12.0);
    smoothVel.x += (actualVx - smoothVel.x) * velLerp;
    smoothVel.z += (actualVz - smoothVel.z) * velLerp;
    const horizSpeed = Math.hypot(smoothVel.x, smoothVel.z);

    // =========================================================================
    // LIVE WADING RIPPLES, SPLASH DROPLET SPRAY & UNDERWATER / WET-LENS STATE
    // =========================================================================
    getWaterSurfaceAt(feetPos.x, feetPos.z, variant, waterQuery);
    const wadeDepth = waterQuery.inWater ? Math.max(0, waterQuery.waterY - feetPos.y) : 0;
    const inWaterNow = wadeDepth > 0.02;
    const eyeSubmerge = waterQuery.inWater ? waterQuery.waterY - smoothEyeY : -10;

    let freshSplash = 0;
    const justLandedInWater = !prevGrounded && grounded && inWaterNow;
    const justEnteredWater = !wasInWater && inWaterNow;
    const justExitedWater = wasInWater && !inWaterNow;
    if (justLandedInWater) {
      freshSplash = 1.0;
      splashPulse = 1.0;
      waterDipVel -= 0.42; // gentle buoyant cushion dip on landing in water
      splashSpray.emit(feetPos.x, waterQuery.waterY, feetPos.z, 18, 1.05, smoothVel.x, smoothVel.z);
      waterState.wetLens = Math.min(1.0, waterState.wetLens + 0.55);
    } else if (justEnteredWater && horizSpeed > 0.25) {
      freshSplash = Math.min(0.85, 0.35 + horizSpeed * 0.32);
      splashPulse = Math.max(splashPulse, freshSplash);
      waterDipVel -= 0.16; // subtle step-down cushion into the stream
      splashSpray.emit(feetPos.x, waterQuery.waterY, feetPos.z, 10, 0.72, smoothVel.x, smoothVel.z);
      waterState.wetLens = Math.min(1.0, waterState.wetLens + 0.24);
    } else if (justExitedWater && grounded) {
      waterDipVel += 0.13; // light buoyant step-up settle onto the bank
    } else if (inWaterNow && grounded && horizSpeed > 0.32) {
      wadeStepAccum += horizSpeed * safeDt;
      if (wadeStepAccum >= 0.34) {
        wadeStepAccum = 0;
        const stepPow = Math.min(1.0, horizSpeed / 1.4);
        splashPulse = Math.max(splashPulse, 0.42 * stepPow);
        splashSpray.emit(feetPos.x, waterQuery.waterY, feetPos.z, 5 + Math.floor(stepPow * 4), 0.52 + stepPow * 0.28, smoothVel.x, smoothVel.z);
        if (wadeDepth > 0.18 || waterQuery.turbulence > 0.45) {
          waterState.wetLens = Math.min(1.0, waterState.wetLens + 0.08 * stepPow);
        }
      }
    }
    // Critically-damped spring for water entry/exit camera cushion (calm, zero bounce/jitter).
    const dipStiff = 48.0;
    const dipDamp = 13.8;
    waterDipVel += (-dipStiff * waterDip - dipDamp * waterDipVel) * safeDt;
    waterDip = Math.max(-0.075, Math.min(0.03, waterDip + waterDipVel * safeDt));
    prevGrounded = grounded;
    wasInWater = inWaterNow;

    // Wet-lens mist fills when submerged or right in waterfall spray, and evaporates/drips smoothly over ~3.5s in air
    if (eyeSubmerge > -0.025) {
      waterState.wetLens = Math.min(1.0, waterState.wetLens + safeDt * 4.5);
    } else if (inWaterNow && waterQuery.turbulence > 0.55) {
      waterState.wetLens = Math.min(0.75, waterState.wetLens + safeDt * 0.35);
    } else {
      waterState.wetLens = Math.max(0.0, waterState.wetLens - safeDt * 0.28);
    }

    const targetWadeAmt = inWaterNow ? Math.min(1.0, wadeDepth / 0.14) : 0.0;
    smoothWadeAmt += (targetWadeAmt - smoothWadeAmt) * (1 - Math.exp(-safeDt * 9.0));
    splashPulse = Math.max(0.0, splashPulse - safeDt * 0.95);
    splashSpray.step(safeDt, waterQuery.inWater ? waterQuery.waterY : feetPos.y);

    waterState.inWater = inWaterNow;
    waterState.waterY = waterQuery.waterY;
    waterState.wadeDepth = wadeDepth;
    waterState.eyeSubmerge = eyeSubmerge;
    waterState.speed = horizSpeed;
    waterState.splashImpulse = freshSplash;

    // Sync live water surface ripples & trailing V-wake uniforms!
    const wPos = WATER_ENV_UNIFORMS.uPlayerWaterPos.value;
    wPos.set(feetPos.x, waterQuery.waterY, feetPos.z, smoothWadeAmt);
    WATER_ENV_UNIFORMS.uPlayerWaterVel.value.set(smoothVel.x, horizSpeed, smoothVel.z, splashPulse);
    const wake = WATER_ENV_UNIFORMS.uPlayerWakePos.value;
    if (smoothWadeAmt < 0.01) {
      wake.set(feetPos.x, waterQuery.waterY, feetPos.z);
    } else {
      const wdx = wake.x - feetPos.x;
      const wdz = wake.z - feetPos.z;
      const wLen = Math.hypot(wdx, wdz);
      const maxWake = 0.95;
      if (wLen > maxWake) {
        wake.x = feetPos.x + (wdx * maxWake) / wLen;
        wake.z = feetPos.z + (wdz * maxWake) / wLen;
      } else if (horizSpeed < 0.08) {
        const relax = 1 - Math.exp(-safeDt * 2.5);
        wake.x += (feetPos.x - wake.x) * relax;
        wake.z += (feetPos.z - wake.z) * relax;
      }
      wake.y = waterQuery.waterY;
    }

    const torsoY = feetPos.y + (crouch ? 0.22 : 0.30);
    WIND_UNIFORMS.uPlayerActive.value = 1.0;
    // Exponentially damp both primary and trailing wake positions (2-pole spring feel, zero micro-jitter!)
    const primaryLerp = 1 - Math.exp(-safeDt * 14.0);
    const pNow = WIND_UNIFORMS.uPlayerPos.value;
    pNow.x += (feetPos.x - pNow.x) * primaryLerp;
    pNow.y += (torsoY - pNow.y) * primaryLerp;
    pNow.z += (feetPos.z - pNow.z) * primaryLerp;
    // The wake trails on a leash of walked path, not of time: standing still never releases the
    // plants behind you; they close once you have walked FOLIAGE_WAKE_LENGTH past them.
    const trail = WIND_UNIFORMS.uPlayerTrailPos.value;
    const tdx = trail.x - pNow.x;
    const tdz = trail.z - pNow.z;
    const tLen = Math.hypot(tdx, tdz);
    if (tLen > FOLIAGE_WAKE_LENGTH) {
      trail.x = pNow.x + (tdx * FOLIAGE_WAKE_LENGTH) / tLen;
      trail.z = pNow.z + (tdz * FOLIAGE_WAKE_LENGTH) / tLen;
    }
    trail.y = pNow.y;
    WIND_UNIFORMS.uPlayerVel.value.set(smoothVel.x, horizSpeed, smoothVel.z);
    // Heading turns toward the walking direction only while walking and holds when you stop.
    if (horizSpeed > 0.2) {
      const heading = WIND_UNIFORMS.uPlayerHeading.value;
      const headLerp = 1 - Math.exp(-safeDt * 5.0);
      heading.x += (smoothVel.x / horizSpeed - heading.x) * headLerp;
      heading.y += (smoothVel.z / horizSpeed - heading.y) * headLerp;
    }
    foliageSprings.step(safeDt);

    foliageSensor.sample(feetPos.x, torsoY, feetPos.z, foliageContact);
    foliageContact.speed = horizSpeed;
    foliageContact.posX = feetPos.x;
    foliageContact.posY = torsoY;
    foliageContact.posZ = feetPos.z;

    applyCameraPose();
  };

  reset();

  const handle: FirstPersonHandle = {
    update: (dt: number) => {
      const fwd =
        (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) -
        (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
      const right =
        (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) -
        (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
      const sprint = keys.has('ShiftLeft') || keys.has('ShiftRight');
      const crouch = keys.has('KeyC') || keys.has('ControlLeft');
      const jump = keys.has('Space');
      stepPhysics(dt, fwd, right, sprint, crouch, jump);
    },
    reset,
    isPointerLocked: () => pointerLocked,
    getWaterState: () => waterState,
    getState: () => ({
      x: +feetPos.x.toFixed(4),
      y: +feetPos.y.toFixed(4),
      z: +feetPos.z.toFixed(4),
      yaw: +yaw.toFixed(4),
      pitch: +pitch.toFixed(4),
      grounded,
      colliderTriangles: colliders.triangleCount,
      colliderCylinders: colliders.cylinderCount,
      foliageIndexed: foliageSensor.count,
      foliageContact: {
        grass: +foliageContact.grass.toFixed(3),
        fern: +foliageContact.fern.toFixed(3),
        flower: +foliageContact.flower.toFixed(3),
        reed: +foliageContact.reed.toFixed(3),
        bush: +foliageContact.bush.toFixed(3),
        pine: +foliageContact.pine.toFixed(3),
        speed: +foliageContact.speed.toFixed(3),
        posX: +foliageContact.posX.toFixed(3),
        posY: +foliageContact.posY.toFixed(3),
        posZ: +foliageContact.posZ.toFixed(3),
      },
      water: {
        inWater: waterState.inWater,
        waterY: +waterState.waterY.toFixed(3),
        wadeDepth: +waterState.wadeDepth.toFixed(3),
        eyeSubmerge: +waterState.eyeSubmerge.toFixed(3),
        wetLens: +waterState.wetLens.toFixed(3),
        speed: +waterState.speed.toFixed(3),
        splashImpulse: +waterState.splashImpulse.toFixed(3),
      },
      trainPush: [+trainPushVx.toFixed(4), +trainPushVz.toFixed(4)],
    }),
    stepInput: (dt, input) => {
      stepPhysics(
        dt,
        input.forward ?? 0,
        input.right ?? 0,
        Boolean(input.sprint),
        Boolean(input.crouch),
        Boolean(input.jump)
      );
    },
    setPose: (x, y, z, newYaw, newPitch) => {
      feetPos.set(x, y, z);
      velX = 0;
      velZ = 0;
      velY = 0;
      grounded = true;
      if (typeof newYaw === 'number') {
        yaw = newYaw;
        targetYaw = newYaw;
      }
      if (typeof newPitch === 'number') {
        pitch = newPitch;
        targetPitch = newPitch;
      }
      getWaterSurfaceAt(x, z, variant, waterQuery);
      const d = waterQuery.inWater ? Math.max(0, waterQuery.waterY - y) : 0;
      smoothEyeY = d > 0.34 ? Math.max(y + EYE_HEIGHT_STAND, waterQuery.waterY + 0.145) : y + EYE_HEIGHT_STAND;
      syncFoliageUniformsImmediate();
      applyCameraPose();
    },
    dispose: () => {
      TRAIN_WALKER.active = false;
      WIND_UNIFORMS.uPlayerActive.value = 0.0;
      WIND_UNIFORMS.uPlayerPos.value.set(0, -100, 0);
      WIND_UNIFORMS.uPlayerTrailPos.value.set(0, -100, 0);
      WIND_UNIFORMS.uPlayerVel.value.set(0, 0, 0);
      WIND_UNIFORMS.uPlayerHeading.value.set(0, 0);
      WATER_ENV_UNIFORMS.uPlayerWaterPos.value.set(0, -100, 0, 0);
      WATER_ENV_UNIFORMS.uPlayerWaterVel.value.set(0, 0, 0, 0);
      WATER_ENV_UNIFORMS.uPlayerWakePos.value.set(0, -100, 0);
      foliageSprings.dispose();
      splashSpray.dispose();
      document.removeEventListener('pointerlockchange', onPointerLockChange);
      window.removeEventListener('mousemove', onMouseMove);
      domElement.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      crosshairEl?.remove();
      hintEl?.remove();
    },
  };
  if (import.meta.hot) {
    handle.stageSection = async (old, next) => {
      const roots = scene.children.map((c) => (c === old ? next : c));
      const world = new ColliderWorld();
      const steps = world.add(roots);
      for (let t0 = performance.now(); !steps.next().done; ) {
        if (performance.now() - t0 > STAGE_SLICE_MS) {
          await afterNextFrame();
          t0 = performance.now();
        }
      }
      // About 1 ms each (train scene, 2,172 plants).
      const sensor = new FoliageSensor(roots);
      const stop = new SpruceCrownStop(roots);
      const springs = new FoliageSprings([next]);
      return () => {
        colliders = world;
        foliageSensor = sensor;
        crownStop = stop;
        replaceSectionPlants(foliageSprings, old, springs);
      };
    };
  }
  return handle;
}
