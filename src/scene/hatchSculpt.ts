import * as THREE from 'three';
import { fbm2D } from './noise';
import { weldSmoothGeometry } from './masonrySculpt';

// Colours of the roof hatch, sRGB, turned linear for the vertex colour attribute. The planks carry the
// beam wood map for their grain, so their vertex colour is the wanted colour over the map's mean colour:
// the brown map comes out grey where the weather has bleached it.
const lin = (c: readonly number[]) => c.map((v) => Math.pow(v, 2.2));
const BEAM_MAP_MEAN = lin([0.59, 0.51, 0.40]);
const overMap = (c: readonly number[]) => lin(c).map((v, i) => v / BEAM_MAP_MEAN[i]);
const BLEACHED = overMap([0.60, 0.585, 0.55]); // sun-bleached silver-grey top
const DAMP = overMap([0.29, 0.26, 0.215]); // wet edges, sides and underside
const CRACK = overMap([0.12, 0.105, 0.09]);
const RUST_STAIN = overMap([0.45, 0.31, 0.20]);
const IRON = lin([0.15, 0.14, 0.135]);
const RUST = lin([0.34, 0.215, 0.14]);

const mix3 = (a: number[], b: number[], t: number) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/**
 * Moves a box vertex onto a rounded box of radius r: the point is clamped to the inner box and pushed
 * back out by r along what was clamped off. Each vertex moves by its own position only, so faces that
 * share an edge stay closed.
 */
function roundBox(p: THREE.Vector3, hx: number, hy: number, hz: number, r: number): void {
  const ix = Math.max(-(hx - r), Math.min(hx - r, p.x));
  const iy = Math.max(-(hy - r), Math.min(hy - r, p.y));
  const iz = Math.max(-(hz - r), Math.min(hz - r, p.z));
  const dx = p.x - ix, dy = p.y - iy, dz = p.z - iz;
  const l = Math.hypot(dx, dy, dz);
  if (l < 1e-9) return;
  p.set(ix + (dx / l) * r, iy + (dy / l) * r, iz + (dz / l) * r);
}

export interface PlankOptions {
  seed: number;
  /** A split along the grain at the +x end, at this fraction across the width (on a grid line: k/10). */
  splitAt?: number;
  /** Plank-local x of the nails above: their rust has run a little way along the grain. */
  rustAt?: readonly number[];
}

/**
 * One weathered hatch plank along x: rounded edges, grain painted into the vertex colours (bleached
 * silver-grey on top, darker and damp toward the edges and underneath), rust stains by the nails, and
 * an optional split at one end. Has uv (grain along u) for the bump map.
 */
export function createWornPlankGeo(len: number, thick: number, wid: number, o: PlankOptions): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(len, thick, wid, 28, 4, 10);
  geo.deleteAttribute('uv');
  geo.deleteAttribute('normal');
  const pos = geo.attributes.position;
  const col = new Float32Array(pos.count * 3);
  const hl = len * 0.5, ht = thick * 0.5, hw = wid * 0.5;
  const s = o.seed;
  const splitZ = o.splitAt === undefined ? null : -hw + o.splitAt * wid;
  const splitLen = 0.075;
  const p = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const x0 = pos.getX(i), y0 = pos.getY(i), z0 = pos.getZ(i);
    p.set(x0, y0, z0);
    roundBox(p, hl, ht, hw, 0.0035);
    // Worn: the top is a little cupped across the width and wavy along it.
    const cup = (z0 / hw) * (z0 / hw) * 0.0009;
    const wave = (fbm2D(x0 * 9 + s, s * 0.3, 2, s + 3) - 0.5) * 0.0016;
    if (y0 > 0) p.y += cup + wave;

    let crack = 0;
    if (splitZ !== null && x0 > hl - splitLen) {
      const t = (x0 - (hl - splitLen)) / splitLen;
      const side = z0 > splitZ + 1e-6 ? 1 : -1;
      const dz = Math.abs(z0 - splitZ);
      // The split opens toward the end; the outer half lifts a little.
      p.z += side * 0.0028 * t * t;
      if (side > 0) p.y += 0.0016 * t * t;
      const groove = Math.max(0, 1 - dz / 0.0035) * Math.min(1, t * 1.5);
      p.y -= Math.sign(y0) * groove * 0.009 * (Math.abs(y0) / ht);
      // A small notch out of the end grain where the split starts.
      if (x0 > hl - 1e-4) p.x -= Math.max(0, 1 - dz / 0.009) * 0.011;
      crack = Math.max(0, 1 - dz / 0.006) * Math.min(1, t * 1.6);
    }
    pos.setXYZ(i, p.x, p.y, p.z);

    // Damp: the top weathers silver except near its edges; sides darken toward the curb, underside wet.
    const onTop = y0 > ht - 1e-4;
    const edgeD = Math.min(hl - Math.abs(x0), hw - Math.abs(z0));
    const damp = onTop
      ? 1 - Math.min(1, edgeD / 0.009)
      : 0.55 + 0.45 * (1 - (y0 + ht) / thick);
    // Fine grain comes from the map; the vertex colour adds the slow weather streaks along the plank.
    const grain = fbm2D(x0 * 7 + s * 1.7, z0 * 40 + s, 2, s + 5);
    const streak = fbm2D(x0 * 16 + s * 2.3, z0 * 28, 2, s + 9);
    let c = mix3(BLEACHED, DAMP, Math.min(1, damp * 0.8 + (1 - streak) * 0.2));
    const k = (0.84 + 0.24 * grain) * (0.94 + 0.1 * streak);
    c = [c[0] * k, c[1] * k, c[2] * k];
    for (const rx of o.rustAt ?? []) {
      const e = Math.exp(-(((x0 - rx) / 0.02) ** 2) - (z0 / 0.018) ** 2);
      c = mix3(c, RUST_STAIN, Math.min(0.6, e * (0.45 + 0.4 * grain)));
    }
    c = mix3(c, CRACK, crack * 0.85);
    col[i * 3] = c[0];
    col[i * 3 + 1] = c[1];
    col[i * 3 + 2] = c[2];
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const out = weldSmoothGeometry(geo, 1e-5);
  // Grain along u: about one map tile along a plank and half a tile across it (so several grain lines
  // cross each plank), each plank at its own offset.
  const op = out.attributes.position;
  const uv = new Float32Array(op.count * 2);
  for (let i = 0; i < op.count; i++) {
    uv[i * 2] = op.getX(i) / 0.3 + s * 0.137;
    uv[i * 2 + 1] = (op.getZ(i) + op.getY(i)) / 0.085 + s * 0.071;
  }
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return out;
}

/** Rust over dark iron, mottled by position (vertex colours), for the hatch straps, nails and ring. */
function paintRust(geo: THREE.BufferGeometry, seed: number, rustBias = 0): void {
  const pos = geo.attributes.position;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const n = fbm2D(x * 70 + z * 31 + seed, y * 90 + z * 55, 3, seed + 13);
    const t = Math.max(0, Math.min(1, (n - 0.42 + rustBias) * 1.8));
    const c = mix3(IRON, RUST, t);
    col[i * 3] = c[0];
    col[i * 3 + 1] = c[1];
    col[i * 3 + 2] = c[2];
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
}

/** A forged strap along z: rounded edges, a slight hammered wave, rust heavier toward its ends. */
export function createRustedStrapGeo(w: number, h: number, len: number, seed: number): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(w, h, len, 2, 2, 24);
  geo.deleteAttribute('uv');
  geo.deleteAttribute('normal');
  const pos = geo.attributes.position;
  const p = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.set(pos.getX(i), pos.getY(i), pos.getZ(i));
    roundBox(p, w * 0.5, h * 0.5, len * 0.5, 0.0025);
    p.x += (fbm2D(p.z * 14 + seed, 0.5, 2, seed) - 0.5) * 0.0012;
    pos.setXYZ(i, p.x, p.y, p.z);
  }
  paintRust(geo, seed);
  const out = weldSmoothGeometry(geo, 1e-5);
  // Rust gathers at the strap ends, where water sits round the nails.
  const op = out.attributes.position, oc = out.attributes.color;
  for (let i = 0; i < op.count; i++) {
    const end = Math.max(0, (Math.abs(op.getZ(i)) - len * 0.32) / (len * 0.18));
    const c = mix3([oc.getX(i), oc.getY(i), oc.getZ(i)], RUST, Math.min(0.45, end * 0.45));
    oc.setXYZ(i, c[0], c[1], c[2]);
  }
  return out;
}

/** A domed nail head, radius r, sitting on y = 0. */
export function createNailHeadGeo(r: number, seed: number): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(r, 8, 3, 0, Math.PI * 2, 0, Math.PI * 0.5);
  geo.scale(1, 0.55, 1);
  geo.deleteAttribute('uv');
  paintRust(geo, seed, -0.1);
  return geo;
}

/** The pull ring, lying flat. */
export function createRustedRingGeo(r: number, tube: number, seed: number): THREE.BufferGeometry {
  const geo = new THREE.TorusGeometry(r, tube, 6, 16);
  geo.rotateX(Math.PI / 2);
  geo.deleteAttribute('uv');
  paintRust(geo, seed);
  return geo;
}
