import * as THREE from 'three';
import { fbm2D } from './noise';
import { weldSmoothGeometry } from './masonrySculpt';

// The keep roof's signal brazier: a used iron fire basket (hammered bowl, rolled rim, forged legs),
// charred logs in a bed of ash, and the soot and ash it leaves on the flagstones. Sizes in castle
// units, the brazier's floor centre at the origin. Colours are sRGB, turned linear for the vertex
// colour attribute. Daytime: nothing glows.
const lin = (c: readonly number[]) => c.map((v) => Math.pow(v, 2.2));
const mix3 = (a: number[], b: number[], t: number) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const smooth = (e0: number, e1: number, v: number) => {
  const t = Math.max(0, Math.min(1, (v - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};
const hash = (a: number, b: number) => {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
  return s - Math.floor(s);
};

const IRON = lin([0.17, 0.155, 0.145]);
const RUST = lin([0.37, 0.225, 0.135]);
const RUST_DARK = lin([0.23, 0.14, 0.09]);
const SOOT = lin([0.05, 0.045, 0.041]);
const ASH = lin([0.6, 0.59, 0.565]);
const ASH_PALE = lin([0.72, 0.71, 0.68]);
const ASH_DARK = lin([0.4, 0.39, 0.375]);
const CHAR = lin([0.04, 0.036, 0.033]);
const CHAR_BROWN = lin([0.1, 0.074, 0.055]);

/** Bowl: bottom and rim heights above the floor, and the outer radius at a height. */
const BOWL_Y0 = 0.091;
const BOWL_Y1 = 0.153;
const WALL_T = 0.0032;
const rOut = (y: number) => 0.048 + ((y - BOWL_Y0) / (BOWL_Y1 - BOWL_Y0)) * 0.028;
/** Ash surface height at the bowl wall. */
export const ASH_Y = 0.1395;

/** The bowl is hammered out of round: radius scale at an angle round the axis. */
const outOfRound = (a: number) => 1 + 0.022 * Math.sin(2 * a + 0.7) + 0.01 * Math.sin(3 * a + 2.1) + 0.006 * Math.sin(5 * a + 0.4);
/** A knock in the rim near this angle: the lip is bent down and in. */
const KNOCK_A = 2.2;
const knockAt = (a: number) => {
  const d = Math.atan2(Math.sin(a - KNOCK_A), Math.cos(a - KNOCK_A));
  return Math.exp(-((d / 0.22) ** 2));
};

/** Hammer dimples: jittered cells about 7 mm across on the wall (s = arc length, t = height). */
function dimple(s: number, t: number): number {
  const c = 0.007;
  const ci = Math.floor(s / c), cj = Math.floor(t / c);
  let best = 0;
  for (let di = -1; di <= 1; di++) {
    for (let dj = -1; dj <= 1; dj++) {
      const i = ci + di, j = cj + dj;
      const px = (i + 0.2 + 0.6 * hash(i, j)) * c, py = (j + 0.2 + 0.6 * hash(j + 17, i)) * c;
      const r = 0.0034 + 0.0016 * hash(i + 5, j + 9);
      const d = Math.hypot(s - px, t - py) / r;
      if (d < 1) best = Math.max(best, (1 - d * d) * (0.55 + 0.45 * hash(i + 3, j + 1)));
    }
  }
  return best;
}

/**
 * The fire basket bowl: a lathe of the wall (3.2 mm sheet) with a rolled rim, hammered out of round,
 * dimpled, the rim wavy and knocked in at one place. Dark iron with rust running from the rim and
 * pooling low outside; soot black inside.
 */
export function createFireBasketGeo(): THREE.BufferGeometry {
  const prof: Array<[number, number]> = [[0.0006, 0.0892], [0.02, 0.0895], [0.036, 0.09], [0.0445, 0.0907], [0.0485, 0.0928]];
  for (let y = 0.0965; y < 0.1475; y += 0.0042) prof.push([rOut(y), y]);
  prof.push(
    [rOut(0.1495) + 0.0012, 0.1495], [rOut(0.151) + 0.003, 0.1522], [rOut(0.153) + 0.0031, 0.1552],
    [rOut(0.153) + 0.0008, 0.1569], [rOut(0.153) - 0.0026, 0.1556], [rOut(0.150) - WALL_T - 0.0002, 0.1515],
  );
  for (let y = 0.1475; y > 0.097; y -= 0.0042) prof.push([rOut(y) - WALL_T, y]);
  prof.push([0.0445, 0.0948], [0.036, 0.0938], [0.02, 0.0933], [0.0006, 0.0931]);
  const geo = new THREE.LatheGeometry(prof.map(([r, y]) => new THREE.Vector2(r, y)), 72);
  geo.deleteAttribute('uv');
  const pos = geo.attributes.position;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const r0 = Math.hypot(x, z);
    const a = Math.atan2(x, z);
    const inner = y > 0.0929 && r0 < rOut(Math.min(y, BOWL_Y1)) - WALL_T * 0.5 && y < 0.1565;
    const bottomOut = y < 0.0929;
    const wall = y > 0.093 && y < 0.1495;
    const rimK = smooth(0.145, 0.153, y);
    // Hammer dimples dent the sheet inward (inside and outside move together).
    const dent = wall ? dimple(a * 0.064, y) * 0.0007 : 0;
    const knock = knockAt(a) * rimK;
    let r = r0 * outOfRound(a) - dent - knock * 0.0028;
    y += (fbm2D(a * 2.6, 3.1, 2, 211) - 0.5) * 0.0026 * rimK - knock * 0.0034;
    if (r0 < 1e-3) r = r0;
    const k = r0 > 1e-9 ? r / r0 : 1;
    x *= k; z *= k;
    pos.setXYZ(i, x, y, z);

    let c: number[];
    if (inner) {
      // Soot inside, a little ash dust just above the ash line.
      c = mix3(SOOT, ASH_DARK, smooth(ASH_Y + 0.006, ASH_Y - 0.002, y) * 0.6);
    } else {
      const n = fbm2D(a * 3.4 + 7, y * 70, 3, 223);
      // Rust runs down from the rim in streaks and gathers low on the bowl.
      const streak = fbm2D(a * 14, y * 9, 2, 227);
      let rust = smooth(0.42, 0.64, n) * 0.85 + smooth(0.55, 0.75, streak) * 0.5 * (0.4 + 0.6 * rimK);
      rust += smooth(BOWL_Y0 + 0.03, BOWL_Y0, y) * 0.45 + (bottomOut ? 0.3 : 0);
      rust = Math.min(1, rust);
      c = mix3(IRON, mix3(RUST_DARK, RUST, smooth(0.5, 0.8, n)), rust);
      // Dimple floors hold a little more soot.
      c = mix3(c, SOOT, dent / 0.0007 * 0.25);
    }
    col[i * 3] = c[0]; col[i * 3 + 1] = c[1]; col[i * 3 + 2] = c[2];
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return weldSmoothGeometry(geo, 2e-5);
}

/**
 * One forged leg: a square bar riveted to the bowl side at angle `a`, bent under the bowl, splayed
 * down to a foot that turns out and sinks into the flagstone at `footY`.
 */
export function createForgedLegGeo(a: number, footY: number, seed: number): THREE.BufferGeometry {
  const k = outOfRound(a);
  const dir = (r: number, y: number) => new THREE.Vector3(Math.sin(a) * r, y, Math.cos(a) * r);
  const pts = [
    dir((rOut(0.132) + 0.0026) * k, 0.132),
    dir((rOut(0.112) + 0.0026) * k, 0.112),
    dir((rOut(0.096) + 0.0024) * k, 0.096),
    dir(0.0505, 0.083),
    dir(0.058, 0.05),
    dir(0.064, footY + 0.016),
    dir(0.07, footY + 0.004),
    dir(0.08, footY - 0.0015),
  ];
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  const tube = new THREE.TubeGeometry(curve, 30, 0.0033, 4, false);
  tube.deleteAttribute('uv');
  const rivet = new THREE.SphereGeometry(0.0034, 8, 4, 0, Math.PI * 2, 0, Math.PI * 0.5);
  rivet.deleteAttribute('uv');
  rivet.scale(1, 0.45, 1);
  rivet.rotateX(Math.PI / 2);
  rivet.lookAt(new THREE.Vector3(Math.sin(a), 0, Math.cos(a)));
  const rp = dir((rOut(0.124) + 0.0052) * k, 0.124);
  rivet.translate(rp.x, rp.y, rp.z);
  const parts = [tube, rivet].map((g) => {
    const p = g.attributes.position;
    const c = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      const n = fbm2D(p.getX(i) * 90 + seed, p.getY(i) * 90 + p.getZ(i) * 60, 3, seed + 5);
      const low = smooth(footY + 0.03, footY, p.getY(i));
      const cc = mix3(IRON, mix3(RUST_DARK, RUST, smooth(0.45, 0.75, n)), Math.min(1, smooth(0.42, 0.66, n) * 0.8 + low * 0.5));
      c[i * 3] = cc[0]; c[i * 3 + 1] = cc[1]; c[i * 3 + 2] = cc[2];
    }
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    return g.toNonIndexed();
  });
  const n0 = parts[0].attributes.position.count, n1 = parts[1].attributes.position.count;
  const out = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'color']) {
    const arr = new Float32Array((n0 + n1) * 3);
    arr.set(parts[0].attributes[name].array as Float32Array, 0);
    arr.set(parts[1].attributes[name].array as Float32Array, n0 * 3);
    out.setAttribute(name, new THREE.BufferAttribute(arr, 3));
  }
  for (const g of [tube, rivet, ...parts]) g.dispose();
  return out;
}

/** Points (x, z, radius) where the logs and coals darken the ash with char dust. */
export type DarkSpot = readonly [number, number, number];

/**
 * The ash bed filling the bowl: a polar disc that runs a little into the wall, a shallow mound with
 * soft lumps. Pale grey with whiter flakes, darker grey hollows, black char dust round the logs.
 */
export function createAshBedGeo(dark: readonly DarkSpot[]): THREE.BufferGeometry {
  const rings = 16, segs = 64;
  const R = rOut(ASH_Y) - WALL_T * 0.5;
  const pos: number[] = [], col: number[] = [], idx: number[] = [];
  pos.push(0, ASH_Y + 0.004, 0);
  const center = mix3(ASH, ASH_DARK, 0.3);
  col.push(center[0], center[1], center[2]);
  for (let j = 1; j <= rings; j++) {
    const rho = (j / rings) * R;
    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      const r = rho * outOfRound(a);
      const x = Math.sin(a) * r, z = Math.cos(a) * r;
      const lump = (fbm2D(x * 60 + 3, z * 60 - 1, 3, 241) - 0.5) * 0.004;
      const y = ASH_Y + 0.004 * (1 - (rho / R) ** 2) + lump * smooth(R, R * 0.8, rho);
      pos.push(x, y, z);
      const n = fbm2D(x * 85, z * 85, 3, 251);
      let c = mix3(ASH_DARK, ASH, smooth(0.3, 0.55, n));
      c = mix3(c, ASH_PALE, smooth(0.6, 0.75, n) * 0.8);
      let d = 0;
      for (const [dx, dz, dr] of dark) d = Math.max(d, smooth(dr * 1.3, dr * 0.85, Math.hypot(x - dx, z - dz)));
      const fleck = smooth(0.66, 0.72, fbm2D(x * 260, z * 260, 2, 257));
      c = mix3(c, CHAR, Math.min(1, d * 0.6 + fleck * 0.6));
      col.push(c[0], c[1], c[2]);
    }
  }
  for (let s = 0; s < segs; s++) idx.push(0, 1 + s, 1 + ((s + 1) % segs));
  for (let j = 1; j < rings; j++) {
    const a0 = 1 + (j - 1) * segs, b0 = 1 + j * segs;
    for (let s = 0; s < segs; s++) {
      const s1 = (s + 1) % segs;
      idx.push(a0 + s, b0 + s, b0 + s1, a0 + s, b0 + s1, a0 + s1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/**
 * A charred log along x, `len` long: an irregular round section, cracked across the grain at
 * jittered rings and split along it at a few angles (grey ash in the cracks, black char between),
 * ash dusted on its top, both ends burnt off ragged and dark.
 */
export function createCharredLogGeo(len: number, rad: number, seed: number): THREE.BufferGeometry {
  const segs = 20;
  // Ring positions: a base spacing plus three close rings per cross-grain crack, so cracks are crisp.
  const xs: Array<{ x: number; crack: number }> = [];
  const base = Math.max(8, Math.round(len / 0.0035));
  for (let i = 0; i <= base; i++) xs.push({ x: -len * 0.5 + (i / base) * len, crack: 0 });
  for (let c = -len * 0.5 + 0.009; c < len * 0.5 - 0.009; c += 0.0065 + hash(c * 100, seed) * 0.005) {
    xs.push({ x: c - 0.0009, crack: 0.5 }, { x: c, crack: 1 }, { x: c + 0.0009, crack: 0.5 });
  }
  xs.sort((p, q) => p.x - q.x);
  const splits = [0, 1, 2].map((k) => Math.floor(hash(seed + k * 7, k) * segs));
  const pos: number[] = [], col: number[] = [], idx: number[] = [];
  const end = (x: number) => len * 0.5 - Math.abs(x);
  for (const { x, crack } of xs) {
    const e = smooth(0, 0.009, end(x));
    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      const crossCrack = crack * smooth(0.4, 0.55, fbm2D(a * 1.7 + x * 50, seed, 2, seed + 3));
      const split = splits.includes(s) ? smooth(0.35, 0.5, fbm2D(x * 40, s + seed, 2, seed + 9)) : 0;
      const groove = Math.max(crossCrack, split);
      let r = rad * (1 + 0.09 * (fbm2D(a * 1.3 + seed, x * 30, 2, seed + 1) - 0.5) * 2) * (0.5 + 0.5 * e) - groove * 0.0011;
      // Ragged end: each angle burnt back by its own amount, with a splinter or two standing out.
      const jag = (1 - e) * (1 - e) * (fbm2D(a * 2.2 + seed, Math.sign(x), 2, seed + 13) - 0.5) * 0.012;
      const px = x - Math.sign(x) * Math.max(0, jag);
      r = Math.max(r, rad * 0.25);
      const y = Math.sin(a) * r, z = Math.cos(a) * r;
      pos.push(px, y, z);
      const up = Math.max(0, Math.sin(a));
      const ashOn = smooth(0.5, 0.68, fbm2D(px * 70 + seed, a * 3, 3, seed + 17)) * up;
      let c = mix3(CHAR, ASH_DARK, groove * 0.85);
      c = mix3(c, ASH, ashOn * 0.75);
      c = mix3(c, CHAR_BROWN, (1 - e) * 0.7);
      col.push(c[0], c[1], c[2]);
    }
  }
  const n = xs.length;
  for (let i = 0; i < n - 1; i++) {
    for (let s = 0; s < segs; s++) {
      const s1 = (s + 1) % segs;
      const a = i * segs + s, b = i * segs + s1, c = (i + 1) * segs + s, d = (i + 1) * segs + s1;
      idx.push(a, c, b, b, c, d);
    }
  }
  // Close each end with a centre point a little inside the ragged rim.
  for (const [ring, sx] of [[0, -1], [n - 1, 1]] as const) {
    const ci = pos.length / 3;
    pos.push(sx * (len * 0.5 - 0.004), 0, 0);
    col.push(CHAR_BROWN[0], CHAR_BROWN[1], CHAR_BROWN[2]);
    for (let s = 0; s < segs; s++) {
      const s1 = (s + 1) % segs;
      if (sx < 0) idx.push(ci, ring * segs + s, ring * segs + s1);
      else idx.push(ci, ring * segs + s1, ring * segs + s);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** A lump of charcoal: an angular broken chunk, black with grey ash on its upper faces. */
export function createCharcoalGeo(size: number, seed: number): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(size, 0);
  g.deleteAttribute('uv');
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = 0.75 + 0.5 * hash(Math.round(x * 1e4) + seed, Math.round(z * 1e4) + Math.round(y * 1e4));
    p.setXYZ(i, x * k * 1.2, y * k * 0.7, z * k);
  }
  // Detail 0 is already non-indexed: plain vertex normals are the flat facet normals.
  g.computeVertexNormals();
  const flat = g;
  const fp = flat.attributes.position, fn = flat.attributes.normal;
  const c = new Float32Array(fp.count * 3);
  for (let i = 0; i < fp.count; i++) {
    const cc = mix3(CHAR, ASH_DARK, smooth(0.5, 0.95, fn.getY(i)) * 0.7);
    c[i * 3] = cc[0]; c[i * 3 + 1] = cc[1]; c[i * 3 + 2] = cc[2];
  }
  flat.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return flat;
}

/**
 * Soot and ash on the flagstones round the brazier: a polar patch laid on the floor by `floorAt`
 * (castle-frame heights, the brazier centre at cx, cz). RGBA vertex colours: a dark soot shadow
 * under the bowl fading out, and a grey ash spill blown off toward `spillA`.
 */
export function createSootDecalGeo(
  floorAt: (x: number, z: number) => number, cx: number, cz: number, spillA: number,
): THREE.BufferGeometry {
  const rings = 26, segs = 64, R = 0.17;
  const pos: number[] = [], col: number[] = [], idx: number[] = [];
  const sootC = lin([0.085, 0.072, 0.064]);
  // Paler than the limestone, so the spill reads on it.
  const ashC = lin([0.76, 0.75, 0.72]);
  const vert = (x: number, z: number) => {
    pos.push(x, floorAt(cx + x, cz + z) + 0.0012, z);
    const rho = Math.hypot(x, z);
    const a = Math.atan2(x, z);
    const edge = 0.14 + 0.04 * fbm2D(a * 1.6, 4.2, 2, 263);
    const aS = 0.85 * smooth(edge, 0.07, rho) * (0.75 + 0.25 * fbm2D(x * 50, z * 50, 3, 269));
    const da = Math.atan2(Math.sin(a - spillA), Math.cos(a - spillA));
    const lobe = Math.exp(-((da / 0.85) ** 2)) * smooth(0.168, 0.09, rho) * smooth(0.06, 0.085, rho);
    const patch = smooth(0.3, 0.52, fbm2D(x * 70 + 9, z * 70, 3, 271));
    const aA = Math.min(0.8, lobe * patch * 1.1) * smooth(R, R * 0.92, rho);
    // Char flecks blown out with the ash.
    const fleck = smooth(0.64, 0.7, fbm2D(x * 120 - 5, z * 120, 2, 277)) * Math.min(1, lobe * 1.5);
    const alpha = Math.max(1 - (1 - aS) * (1 - aA), fleck * 0.8);
    const w = alpha > 1e-4 ? aA / alpha : 0;
    const c = mix3(mix3(sootC, ashC, w), sootC, fleck);
    col.push(c[0], c[1], c[2], alpha);
  };
  vert(0, 0);
  for (let j = 1; j <= rings; j++) {
    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * Math.PI * 2, rho = (j / rings) * R;
      vert(Math.sin(a) * rho, Math.cos(a) * rho);
    }
  }
  for (let s = 0; s < segs; s++) idx.push(0, 1 + s, 1 + ((s + 1) % segs));
  for (let j = 1; j < rings; j++) {
    const a0 = 1 + (j - 1) * segs, b0 = 1 + j * segs;
    for (let s = 0; s < segs; s++) {
      const s1 = (s + 1) % segs;
      idx.push(a0 + s, b0 + s, b0 + s1, a0 + s, b0 + s1, a0 + s1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Heights of a mesh's upward faces (its geometry under `matrix`) at (x, z): the top triangles in a
 * 2D grid, a point found by its cell and a barycentric test. NaN off the surface.
 */
export function topSurfaceSampler(geo: THREE.BufferGeometry, matrix: THREE.Matrix4, cell = 0.03): (x: number, z: number) => number {
  const p = geo.attributes.position;
  const index = geo.index;
  const tri = index ? index.count / 3 : p.count / 3;
  const v = (k: number) => new THREE.Vector3().fromBufferAttribute(p, index ? index.getX(k) : k).applyMatrix4(matrix);
  const tris: THREE.Vector3[][] = [];
  const grid = new Map<string, number[]>();
  const ab = new THREE.Vector3(), ac = new THREE.Vector3();
  for (let t = 0; t < tri; t++) {
    const a = v(t * 3), b = v(t * 3 + 1), c = v(t * 3 + 2);
    const ny = ab.subVectors(b, a).cross(ac.subVectors(c, a)).normalize().y;
    if (ny < 0.6) continue;
    const id = tris.push([a, b, c]) - 1;
    const x0 = Math.floor(Math.min(a.x, b.x, c.x) / cell), x1 = Math.floor(Math.max(a.x, b.x, c.x) / cell);
    const z0 = Math.floor(Math.min(a.z, b.z, c.z) / cell), z1 = Math.floor(Math.max(a.z, b.z, c.z) / cell);
    for (let i = x0; i <= x1; i++) for (let j = z0; j <= z1; j++) {
      const key = `${i},${j}`;
      const list = grid.get(key);
      if (list) list.push(id); else grid.set(key, [id]);
    }
  }
  return (x, z) => {
    for (const id of grid.get(`${Math.floor(x / cell)},${Math.floor(z / cell)}`) ?? []) {
      const [a, b, c] = tris[id];
      const d = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z);
      const l1 = ((b.z - c.z) * (x - c.x) + (c.x - b.x) * (z - c.z)) / d;
      const l2 = ((c.z - a.z) * (x - c.x) + (a.x - c.x) * (z - c.z)) / d;
      const l3 = 1 - l1 - l2;
      if (l1 >= -1e-6 && l2 >= -1e-6 && l3 >= -1e-6) return l1 * a.y + l2 * b.y + l3 * c.y;
    }
    return NaN;
  };
}
