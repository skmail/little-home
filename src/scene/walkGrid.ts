import * as THREE from 'three';
import { SCENE_PARAMS } from './params';
import { getIslandRadiusAtAngle, getTerrainHeight } from './terrain';
import { twoPassBack } from './transparentTwoPass';

/**
 * Where animals may stand, measured from the built scene itself, so every rock, wall, barrel, chair
 * and water surface blocks, including props added later, with no hand-kept obstacle list.
 *
 * Two one-time orthographic renders at load write the highest and lowest solid surface per cell.
 * A cell is blocked when solid geometry occupies the band from ground + STEP_UP (walkable paving,
 * flush stones) to ground + HEAD_ROOM (anything an animal would walk into). Canopies and bridge decks
 * above that band stay walkable; water surfaces above the carved bed fall inside it and block.
 * A chamfer distance field then gives clearance to the nearest obstacle, so each animal tests its own
 * body radius. Animals also register their bodies here, so they avoid each other across modules.
 */
export interface WalkGrid {
  /** Distance from (x, z) to the nearest obstacle in world units; 0 inside one or off the island. */
  clearance(x: number, z: number): number;
  /** True when a body of radius r fits at (x, z) without touching scenery. */
  canStand(x: number, z: number, r: number): boolean;
  /** True when a body of radius r can travel the straight segment without touching scenery. */
  canWalk(x0: number, z0: number, x1: number, z1: number, r: number): boolean;
  /**
   * Moves `out` to the nearest point (spiral search, up to maxDist) where radius r fits, also clear of
   * every body registered so far (so two snapped homes never land in the same pocket).
   */
  nearestStandable(x: number, z: number, r: number, maxDist: number, out: { x: number; z: number }): boolean;
  /** Registers a moving body; returns its id for setBody / bodyFree. */
  addBody(x: number, z: number, r: number): number;
  setBody(id: number, x: number, z: number): void;
  /** True when body `id` placed at (x, z) keeps clear of every other registered body. */
  bodyFree(id: number, x: number, z: number): boolean;
}

const GRID = 512;
const HALF = 9.0; // terrain spans about +/-8.9
const CELL = (HALF * 2) / GRID;
const STEP_UP = 0.05; // flagstones and flush trail stones are stepped over
const HEAD_ROOM = 0.34; // taller than a sheep's back
const Y_LO = -2.0;
const Y_HI = 8.0;
const ISLAND_MARGIN = 0.3;
const MAX_CLEAR = 1.0;
const MAX_BODIES = 16;

// Wind-swayed ground plants below this height (grass, ferns, flowers, reeds) are walked through.
// Canopy foliage (bushes, low boughs) blocks; leaves above HEAD_ROOM still let animals pass beneath.
const SOFT_WIND_MAX_HEIGHT = 0.7;
const DECAL_NAMES = /Moss|IvySculptedLeaves|IvyWoodyStems|Flagstones|smoke|Sunbeam|Bird|Butterfl|Dragonfl/i;

const HEIGHT_VERT = /* glsl */ `
  varying float vY;
  void main() {
    vec4 p = vec4(position, 1.0);
    #ifdef USE_INSTANCING
      p = instanceMatrix * p;
    #endif
    vec4 wp = modelMatrix * p;
    vY = wp.y;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;
// 16-bit height in R+G (0.15 mm steps over the 10 m range); A marks "a surface was here".
const HEIGHT_FRAG = /* glsl */ `
  varying float vY;
  void main() {
    float h = clamp((vY - ${Y_LO.toFixed(1)}) / ${(Y_HI - Y_LO).toFixed(1)}, 0.0, 1.0) * 65535.0;
    float hi = floor(h / 256.0);
    gl_FragColor = vec4(hi / 255.0, (h - hi * 256.0) / 255.0, 0.0, 1.0);
  }
`;

function decodeHeight(px: Uint8Array, i: number): number {
  return Y_LO + ((px[i] * 256 + px[i + 1]) / 65535) * (Y_HI - Y_LO);
}

function isSoftWindVegetation(mesh: THREE.Mesh): boolean {
  const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.Material;
  const key = mat.customProgramCacheKey?.() ?? '';
  if (!key.startsWith('wind_') || mat.userData.windCanopy) return false;
  const g = mesh.geometry;
  if (!g.boundingBox) g.computeBoundingBox();
  const bb = g.boundingBox!;
  // Instance matrices scale the shared geometry; sample the first instance as the class height.
  let sy = 1;
  if ((mesh as THREE.InstancedMesh).isInstancedMesh) {
    const m = new THREE.Matrix4();
    (mesh as THREE.InstancedMesh).getMatrixAt(0, m);
    sy = new THREE.Vector3().setFromMatrixScale(m).y;
  }
  return (bb.max.y - bb.min.y) * sy * mesh.matrixWorld.getMaxScaleOnAxis() < SOFT_WIND_MAX_HEIGHT;
}

let keptHeightMat: THREE.ShaderMaterial | null = null;

/**
 * The height material. Dev keeps it, and so its programs, for the grid that a hot-rebuilt section
 * makes again (dev/hotSection.ts): a program compiled in that render would wait for the GPU.
 */
function heightMaterial(): THREE.ShaderMaterial {
  const make = () => new THREE.ShaderMaterial({ vertexShader: HEIGHT_VERT, fragmentShader: HEIGHT_FRAG, side: THREE.DoubleSide });
  if (!import.meta.hot) return make();
  return (keptHeightMat ??= make());
}

type WalkGridOptions = { terrainMeshes: THREE.Object3D[]; waterMaterial: THREE.Material; ignoreSubtrees: string[] };

/** The walk grid with a repaint between stages, so the loader does not freeze on it (~115 ms in one
 * task on the desktop before, measured 2026-12-04). */
export async function buildWalkGridAsync(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  opts: WalkGridOptions,
  yieldFrame: () => Promise<void>
): Promise<WalkGrid> {
  const steps = buildWalkGridSteps(renderer, scene, opts);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
    await yieldFrame();
  }
}

/** Each `yield` is a point where the async build may repaint; nothing renders the scene meanwhile. */
function* buildWalkGridSteps(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  opts: WalkGridOptions
): Generator<void, WalkGrid, void> {
  scene.updateMatrixWorld(true);

  // ---- 1. Choose which meshes are solid for walking ----
  const ignore = new Set<THREE.Object3D>(opts.terrainMeshes);
  const hidden: THREE.Object3D[] = [];
  // A grid made again after the load (dev: a hot-rebuilt section) finds water split in two halves.
  const waterBack = twoPassBack(opts.waterMaterial);
  const inIgnoredSubtree = (o: THREE.Object3D) => {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) {
      if (ignore.has(p)) return true;
      for (let i = 0; i < opts.ignoreSubtrees.length; i++) if (p.name === opts.ignoreSubtrees[i]) return true;
    }
    return false;
  };
  scene.traverse((o) => {
    if (!o.visible) return;
    const mesh = o as THREE.Mesh;
    let solid = false;
    if (mesh.isMesh && !inIgnoredSubtree(o) && !DECAL_NAMES.test(o.name)) {
      const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.Material;
      const isWater = mat === opts.waterMaterial || mat === waterBack;
      const isEffect = mat.transparent && !mat.depthWrite && !isWater;
      solid = !isEffect && !isSoftWindVegetation(mesh);
    }
    if (!solid && (mesh.isMesh || (o as THREE.Points).isPoints || (o as THREE.Line).isLine || (o as THREE.Sprite).isSprite)) {
      o.visible = false;
      hidden.push(o);
    }
  });

  // ---- 2. Render highest (top-down) and lowest (bottom-up) solid surface per cell ----
  const rt = new THREE.WebGLRenderTarget(GRID, GRID, {
    type: THREE.UnsignedByteType,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: true,
  });
  const heightMat = heightMaterial();
  const cam = new THREE.OrthographicCamera(-HALF, HALF, HALF, -HALF, 0.1, 40);
  const topPx = new Uint8Array(GRID * GRID * 4);
  const botPx = new Uint8Array(GRID * GRID * 4);

  // One view a task: each read waits for the frames the GPU has queued (a grid made again in the
  // running page, dev, after a section switch: 30-50 ms each on a busy GPU). Measured, not avoided:
  // an async read (a polled fence, then getBufferSubData) held its task as long in Chrome.
  const renderView = (y: number, upZ: number, out: Uint8Array) => {
    for (const o of hidden) o.visible = false;
    const prevTarget = renderer.getRenderTarget();
    const prevOverride = scene.overrideMaterial;
    const prevBackground = scene.background;
    const prevClear = renderer.getClearColor(new THREE.Color());
    const prevAlpha = renderer.getClearAlpha();
    scene.overrideMaterial = heightMat;
    scene.background = null;
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(rt);
    cam.position.set(0, y, 0);
    cam.up.set(0, 0, upZ);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld(true);
    renderer.clear();
    renderer.render(scene, cam);
    renderer.readRenderTargetPixels(rt, 0, 0, GRID, GRID, out);
    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(prevClear, prevAlpha);
    scene.overrideMaterial = prevOverride;
    scene.background = prevBackground;
    for (const o of hidden) o.visible = true;
  };

  // Top-down: screen right = +x, screen up = -z, so pixel row j (from the bottom) is z = HALF - (j + .5) * CELL.
  renderView(20, -1, topPx);
  yield;
  // Bottom-up: screen right = +x, screen up = +z, so row j is z = -HALF + (j + .5) * CELL.
  renderView(-20, 1, botPx);
  rt.dispose();
  if (!import.meta.hot) heightMat.dispose();

  yield;

  // ---- 3. Blocked mask in grid space (gi = column along +x, gj = row along +z) ----
  const clear = new Float32Array(GRID * GRID);
  const BIG = 1e6;
  // getIslandRadiusAtAngle() is the base radius plus three sines of amplitude 0.08 + 0.05 + 0.03, so
  // only cells in that band need its atan2 and trig to tell inside from outside (same answer).
  const rIn = SCENE_PARAMS.island.radius - ISLAND_MARGIN - 0.17;
  const rOut = SCENE_PARAMS.island.radius - ISLAND_MARGIN + 0.17;
  // Yields once 12 ms of rows have run: a few times on the desktop, more on a slow phone (fixed
  // 128-row slices froze a 4x throttled CPU for ~83 ms each, measured 2026-12-04).
  let sliceStart = performance.now();
  for (let gj = 0; gj < GRID; gj++) {
    if (performance.now() - sliceStart > 12) {
      yield;
      sliceStart = performance.now();
    }
    const z = -HALF + (gj + 0.5) * CELL;
    const topRow = GRID - 1 - gj; // top-down image is flipped in z
    for (let gi = 0; gi < GRID; gi++) {
      const x = -HALF + (gi + 0.5) * CELL;
      const idx = gj * GRID + gi;
      const r2 = x * x + z * z;
      if (r2 > rOut * rOut) {
        clear[idx] = 0;
        continue;
      }
      if (r2 >= rIn * rIn) {
        const rIsland = getIslandRadiusAtAngle(Math.atan2(z, x)) - ISLAND_MARGIN;
        if (r2 > rIsland * rIsland) {
          clear[idx] = 0;
          continue;
        }
      }
      const ti = (topRow * GRID + gi) * 4;
      const bi = (gj * GRID + gi) * 4;
      let blocked = false;
      if (topPx[ti + 3] > 0) {
        const ground = getTerrainHeight(x, z);
        const top = decodeHeight(topPx, ti);
        const bot = botPx[bi + 3] > 0 ? decodeHeight(botPx, bi) : Infinity;
        blocked = top > ground + STEP_UP && bot < ground + HEAD_ROOM;
      }
      clear[idx] = blocked ? 0 : BIG;
    }
  }

  // ---- 4. Two-pass chamfer distance (1, sqrt2) in cells, then to world units ----
  const D = Math.SQRT2;
  for (let gj = 0; gj < GRID; gj++) {
    for (let gi = 0; gi < GRID; gi++) {
      const idx = gj * GRID + gi;
      let v = clear[idx];
      if (v === 0) continue;
      if (gi > 0) v = Math.min(v, clear[idx - 1] + 1);
      if (gj > 0) {
        v = Math.min(v, clear[idx - GRID] + 1);
        if (gi > 0) v = Math.min(v, clear[idx - GRID - 1] + D);
        if (gi < GRID - 1) v = Math.min(v, clear[idx - GRID + 1] + D);
      }
      clear[idx] = v;
    }
  }
  for (let gj = GRID - 1; gj >= 0; gj--) {
    for (let gi = GRID - 1; gi >= 0; gi--) {
      const idx = gj * GRID + gi;
      let v = clear[idx];
      if (v === 0) continue;
      if (gi < GRID - 1) v = Math.min(v, clear[idx + 1] + 1);
      if (gj < GRID - 1) {
        v = Math.min(v, clear[idx + GRID] + 1);
        if (gi < GRID - 1) v = Math.min(v, clear[idx + GRID + 1] + D);
        if (gi > 0) v = Math.min(v, clear[idx + GRID - 1] + D);
      }
      clear[idx] = v;
    }
  }
  for (let i = 0; i < clear.length; i++) clear[i] = Math.min(MAX_CLEAR, clear[i] * CELL);

  // ---- 5. Queries (allocation-free: called from per-frame agent code) ----
  const clearance = (x: number, z: number) => {
    const gi = Math.floor((x + HALF) / CELL);
    const gj = Math.floor((z + HALF) / CELL);
    if (gi < 0 || gj < 0 || gi >= GRID || gj >= GRID) return 0;
    return clear[gj * GRID + gi];
  };
  // A body centre in a cell can be up to half a diagonal off the cell centre.
  const SLACK = CELL * 0.71;
  const canStand = (x: number, z: number, r: number) => clearance(x, z) > r + SLACK;
  const canWalk = (x0: number, z0: number, x1: number, z1: number, r: number) => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const n = Math.max(1, Math.ceil(len / (CELL * 0.5)));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      if (!canStand(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t, r)) return false;
    }
    return true;
  };
  const nearestStandable = (x: number, z: number, r: number, maxDist: number, out: { x: number; z: number }) => {
    if (fitsAt(x, z, r)) {
      out.x = x;
      out.z = z;
      return true;
    }
    for (let ring = 1; ring * CELL <= maxDist; ring++) {
      const rad = ring * CELL;
      const steps = Math.max(8, Math.ceil((Math.PI * 2 * ring) / 1.5));
      for (let s = 0; s < steps; s++) {
        const a = (s / steps) * Math.PI * 2;
        const px = x + Math.cos(a) * rad;
        const pz = z + Math.sin(a) * rad;
        if (fitsAt(px, pz, r)) {
          out.x = px;
          out.z = pz;
          return true;
        }
      }
    }
    return false;
  };

  const bodies = new Float32Array(MAX_BODIES * 3);
  let bodyCount = 0;
  /** Scenery fits and no registered body overlaps a disc of radius r at (x, z). */
  function fitsAt(x: number, z: number, r: number): boolean {
    if (!canStand(x, z, r)) return false;
    for (let k = 0; k < bodyCount; k++) {
      const dx = bodies[k * 3] - x, dz = bodies[k * 3 + 1] - z, min = r + bodies[k * 3 + 2];
      if (dx * dx + dz * dz < min * min) return false;
    }
    return true;
  }
  const addBody = (x: number, z: number, r: number) => {
    if (bodyCount >= MAX_BODIES) throw new Error('walkGrid: raise MAX_BODIES');
    bodies[bodyCount * 3] = x;
    bodies[bodyCount * 3 + 1] = z;
    bodies[bodyCount * 3 + 2] = r;
    return bodyCount++;
  };
  const setBody = (id: number, x: number, z: number) => {
    bodies[id * 3] = x;
    bodies[id * 3 + 1] = z;
  };
  const bodyFree = (id: number, x: number, z: number) => {
    const r = bodies[id * 3 + 2];
    const cx = bodies[id * 3];
    const cz = bodies[id * 3 + 1];
    for (let k = 0; k < bodyCount; k++) {
      if (k === id) continue;
      const ox = bodies[k * 3];
      const oz = bodies[k * 3 + 1];
      const min = r + bodies[k * 3 + 2];
      const dNew = (ox - x) * (ox - x) + (oz - z) * (oz - z);
      // Already-overlapping bodies may still move apart, never closer.
      if (dNew < min * min && dNew <= (ox - cx) * (ox - cx) + (oz - cz) * (oz - cz)) return false;
    }
    return true;
  };

  return { clearance, canStand, canWalk, nearestStandable, addBody, setBody, bodyFree };
}
