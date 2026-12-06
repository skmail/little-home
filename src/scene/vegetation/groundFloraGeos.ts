// Procedural ground flora geometries: fern rosettes, woodland hostas, grass tufts, river reeds, mushroom clusters.
import * as THREE from 'three';

export function createFernRosetteGeo(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const fronds = 7;

  const pushV = (
    x: number, y: number, z: number,
    nx: number, ny: number, nz: number,
    r: number, g: number, b: number,
    u: number, v: number
  ) => {
    const nl = Math.hypot(nx, ny, nz) || 1;
    positions.push(x, y, z);
    normals.push(nx / nl, ny / nl, nz / nl);
    colors.push(r, g, b);
    uvs.push(u, v);
  };

  for (let f = 0; f < fronds; f++) {
    const isInner = f % 3 === 0;
    const ang = (f / fronds) * Math.PI * 2 + (f % 2) * 0.24;
    const cos = Math.cos(ang), sin = Math.sin(ang);
    const px = -sin, pz = cos;
    const len = isInner ? (0.36 + (f % 2) * 0.06) : (0.52 + (f % 3) * 0.08);
    const archH = isInner ? 0.30 : (0.21 + (f % 2) * 0.06);
    const maxPinnaW = isInner ? 0.115 : 0.148;
    const twist = ((f % 2) ? 1 : -1) * 0.015;

    const archPt = (t: number): [number, number, number] => {
      const r = 0.014 + t * len;
      const y = Math.sin(t * Math.PI * 0.84) * archH - Math.pow(t, 3.0) * 0.064;
      return [cos * r, y, sin * r];
    };

    // 1. Slender tapered 3D central rachis stem (5 smooth segments)
    const stemSegs = 5;
    const sBase = positions.length / 3;
    for (let i = 0; i <= stemSegs; i++) {
      const t = i / stemSegs;
      const [sx, sy, sz] = archPt(t);
      const sw = 0.0055 * (1 - t * 0.78);
      const gr = 0.34 + t * 0.45;
      pushV(sx + px * sw, sy, sz + pz * sw, cos * 0.15, 0.98, sin * 0.15, gr * 0.72, gr * 0.94, gr * 0.46, 0.62, 0.04 + t * 0.42);
      pushV(sx - px * sw, sy, sz - pz * sw, cos * 0.15, 0.98, sin * 0.15, gr * 0.72, gr * 0.94, gr * 0.46, 0.86, 0.04 + t * 0.42);
    }
    for (let i = 0; i < stemSegs; i++) {
      const a = sBase + i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }

    // 2. 14 alternating pairs of REAL 3D angled curved bipinnate fern pinnae mapped to bottom-left feathered pinna!
    const pairs = 14;
    for (let p = 0; p < pairs; p++) {
      const t = 0.08 + (p / (pairs - 1)) * 0.88;
      const env = Math.sin(Math.pow(t, 0.68) * Math.PI) * (1.0 - t * 0.08);
      const pinnaLen = Math.max(0.042, maxPinnaW * (0.26 + 0.90 * env));
      const pinnaHalfW = Math.max(0.020, (len / pairs) * 0.88 * (0.62 + 0.46 * env));
      const grad = 0.60 + 0.58 * Math.pow(t, 0.72);
      const tipWarm = t * t * 0.10;

      for (const side of [-1, 1]) {
        const ts = Math.min(0.98, t + (side === 1 ? 0.016 : 0));
        const [ox, oy, oz] = archPt(ts);
        const [txNext, tyNext, tzNext] = archPt(Math.min(1.0, ts + 0.06));
        const fdx = txNext - ox, fdy = tyNext - oy, fdz = tzNext - oz;
        const fl = Math.hypot(fdx, fdy, fdz) || 1;
        const ux = fdx / fl, uy = fdy / fl, uz = fdz / fl;

        // Swept forward toward the frond apex & lifted into a natural 3D V-trough!
        const sweep = 0.28 + ts * 0.30;
        const ldx = px * side + ux * sweep;
        const ldy = 0.22 + uy * sweep - 0.14 * env;
        const ldz = pz * side + uz * sweep;
        const ll = Math.hypot(ldx, ldy, ldz) || 1;
        const lx = ldx / ll, ly = ldy / ll, lz = ldz / ll;
        const twOff = twist * ts * ts * side;

        const base = positions.length / 3;
        const cr = grad + tipWarm;
        const cg = grad * 1.04 + tipWarm * 0.5;
        const cb = grad * 0.82;

        // 4-vert / 2-tri gently arched 3D quad mapped 1:1 to bottom-left bipinnate pinna (u 0.01..0.49, v 0.01..0.49)!
        pushV(ox + ux * pinnaHalfW, oy + 0.003, oz + uz * pinnaHalfW, cos * 0.14, 0.96, sin * 0.14, cr * 0.78, cg * 0.84, cb * 0.76, 0.01, 0.01);
        pushV(ox - ux * pinnaHalfW, oy + 0.003, oz - uz * pinnaHalfW, cos * 0.14, 0.96, sin * 0.14, cr * 0.78, cg * 0.84, cb * 0.76, 0.49, 0.01);
        pushV(
          ox + lx * pinnaLen + ux * pinnaHalfW * 0.82,
          oy + ly * pinnaLen - 0.010 * env + twOff,
          oz + lz * pinnaLen + uz * pinnaHalfW * 0.82,
          lx * 0.34, 0.92, lz * 0.34,
          cr * 1.06, cg * 1.06, cb * 0.94,
          0.01, 0.49
        );
        pushV(
          ox + lx * pinnaLen - ux * pinnaHalfW * 0.82,
          oy + ly * pinnaLen - 0.010 * env + twOff,
          oz + lz * pinnaLen - uz * pinnaHalfW * 0.82,
          lx * 0.34, 0.92, lz * 0.34,
          cr * 1.06, cg * 1.06, cb * 0.94,
          0.49, 0.49
        );
        if (side === 1) {
          indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
        } else {
          indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
        }
      }
    }

    // Delicate apical feathered tip leaflet completing the frond arch
    const [ax, ay, az] = archPt(0.92);
    const [ex, ey, ez] = archPt(1.04);
    const tBase = positions.length / 3;
    const tipW = 0.024;
    pushV(ax + px * tipW, ay, az + pz * tipW, cos * 0.2, 0.96, sin * 0.2, 0.92, 1.00, 0.80, 0.01, 0.01);
    pushV(ax - px * tipW, ay, az - pz * tipW, cos * 0.2, 0.96, sin * 0.2, 0.92, 1.00, 0.80, 0.49, 0.01);
    pushV(ex + px * tipW * 0.7, ey - 0.006, ez + pz * tipW * 0.7, cos * 0.35, 0.92, sin * 0.35, 1.08, 1.10, 0.90, 0.01, 0.49);
    pushV(ex - px * tipW * 0.7, ey - 0.006, ez - pz * tipW * 0.7, cos * 0.35, 0.92, sin * 0.35, 1.08, 1.10, 0.90, 0.49, 0.49);
    indices.push(tBase, tBase + 1, tBase + 2, tBase + 1, tBase + 3, tBase + 2);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/**
 * 100% TRUE 3D BROADLEAF WOODLAND HOSTA / STREAMSIDE PLANT ROSETTE (1 draw call!):
 * - 9 silky-smooth 8x5 curved 3D heart-ovate leaves with slender grooved petioles, parabolic U-cup
 *   cross-sections (zero sharp V-creases or angular arch kinks!), and analytic smooth normals!
 */
export function createWoodlandHostaGeo(): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const col: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];

  const leaves = 9;
  const rows = 8; // 7 smooth longitudinal arch segments -> silky curve even at 0.5m macro zoom!
  const cols = 5; // 4 smooth parabolic U-cup segments across width -> zero sharp V-fold!

  const evalLeafPt = (
    c: number, s: number, px: number, pz: number,
    len: number, maxW: number, archH: number, isInner: boolean, phase: number,
    t: number, u: number // t in [0..1] along length, u in [-1..+1] across width
  ): [number, number, number] => {
    const rad = 0.008 + t * len;
    // Silky continuous botanical arch (rises gracefully on petiole, crowns smoothly, gently nods at tip)
    const yMid = Math.sin(Math.pow(t, 0.86) * Math.PI * 0.86) * archH - Math.pow(t, 3.0) * 0.032;
    // Narrow grooved petiole stalk at base (t < 0.22) unfurling smoothly into full heart-ovate blade!
    const bladeOpen = 0.24 + 0.76 * Math.sin(Math.min(1, t / 0.34) * Math.PI * 0.5);
    const tipTaper = 1.0 - Math.pow(Math.max(0, (t - 0.65) / 0.35), 2.0) * 0.16;
    const hw = maxW * bladeOpen * tipTaper;

    // Smooth parabolic U-cup cross-section (u^2 -> zero sharp V-crease at midrib!) + delicate organic margin undulation
    const cupAmt = Math.sin(t * Math.PI) * 0.022 * (isInner ? 1.12 : 0.96);
    const u2 = u * u;
    const ruffle = Math.sin(t * Math.PI * 2.6 + phase) * 0.0032 * u2 * Math.sin(t * Math.PI);
    const yy = yMid + (u2 - 0.22) * cupAmt + ruffle;

    return [
      c * rad + px * (u * hw),
      yy,
      s * rad + pz * (u * hw),
    ];
  };

  for (let l = 0; l < leaves; l++) {
    const isInner = l < 4;
    const a = isInner
      ? (l / 4) * Math.PI * 2 + 0.45
      : ((l - 4) / 5) * Math.PI * 2 + 0.12;
    const c = Math.cos(a), s = Math.sin(a);
    const px = -s, pz = c;

    const len = isInner ? (0.145 + (l % 2) * 0.024) : (0.20 + (l % 3) * 0.028);
    const maxW = isInner ? 0.056 : 0.072;
    const archH = isInner ? 0.108 : (0.072 + (l % 2) * 0.016);
    const base = pos.length / 3;

    for (let r = 0; r < rows; r++) {
      const t = r / (rows - 1);
      const sh = 0.58 + 0.52 * Math.pow(t, 0.75);
      const cr = sh * (isInner ? 1.06 : 0.96);
      const cg = sh * (isInner ? 1.10 : 1.00);
      const cb = sh * 0.90;
      const vUv = 0.515 + t * 0.47;

      for (let ci = 0; ci < cols; ci++) {
        const u = (ci / (cols - 1)) * 2 - 1; // -1, -0.5, 0, +0.5, +1
        const [x, y, z] = evalLeafPt(c, s, px, pz, len, maxW, archH, isInner, l * 1.7, t, u);
        pos.push(x, y, z);

        // Smooth analytic surface normal via finite-difference tangents (dP/du x dP/dt -> silky waxy specular glide!)
        const dt = 0.015;
        const du = 0.04;
        const [xt0, yt0, zt0] = evalLeafPt(c, s, px, pz, len, maxW, archH, isInner, l * 1.7, Math.max(0, t - dt), u);
        const [xt1, yt1, zt1] = evalLeafPt(c, s, px, pz, len, maxW, archH, isInner, l * 1.7, Math.min(1, t + dt), u);
        const [xu0, yu0, zu0] = evalLeafPt(c, s, px, pz, len, maxW, archH, isInner, l * 1.7, t, Math.max(-1, u - du));
        const [xu1, yu1, zu1] = evalLeafPt(c, s, px, pz, len, maxW, archH, isInner, l * 1.7, t, Math.min(1, u + du));
        const tx = xt1 - xt0, ty = yt1 - yt0, tz = zt1 - zt0;
        const ux = xu1 - xu0, uy = yu1 - yu0, uz = zu1 - zu0;
        // ux cross tx points UPWARD (+Y) for our (c, s) radial + (-s, c) perpendicular basis!
        let nx = uy * tz - uz * ty;
        let ny = uz * tx - ux * tz;
        let nz = ux * ty - uy * tx;
        if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
        const nl = Math.hypot(nx, ny, nz) || 1;
        nor.push(nx / nl, ny / nl, nz / nl);

        col.push(cr, cg, cb);
        uvs.push(0.515 + (ci / (cols - 1)) * 0.47, vUv);
      }
    }

    // Upward-facing (+Y) CCW winding across the 8x5 smooth curved grid
    for (let r = 0; r < rows - 1; r++) {
      const r0 = base + r * cols;
      const r1 = r0 + cols;
      for (let ci = 0; ci < cols - 1; ci++) {
        const k0 = r0 + ci;
        const k1 = r1 + ci;
        idx.push(k0, k0 + 1, k1, k0 + 1, k1 + 1, k1);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  return geo;
}

// Silky arching 4-segment veined meadow grass tuft + 2 slender nodding golden-green seed plumes!
export function createGrassTuftGeo(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const blades = 7;
  const segs = 4;
  for (let b = 0; b < blades; b++) {
    const a = (b / blades) * Math.PI * 2 + (b % 3) * 0.27;
    const c = Math.cos(a), s = Math.sin(a);
    const px = -s, pz = c;
    const h = 0.115 + (b % 5) * 0.026 + (b % 2) * 0.014;
    const arch = 0.060 + (b % 3) * 0.032;
    const baseR = 0.010 + (b % 3) * 0.015;
    const baseW = 0.0145;

    const vStart = positions.length / 3;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const r = baseR + arch * Math.pow(t, 1.72);
      const y = h * (t * 1.18 - t * t * 0.34);
      const hw = baseW * (1 - Math.pow(t, 1.18) * 0.92);
      // Dark mossy root base -> lush veined mid-blade -> warm sunlit golden-tipped crest!
      const cr = 0.30 + 0.80 * Math.pow(t, 0.85);
      const cg = 0.38 + 0.72 * Math.pow(t, 0.75);
      const cb = 0.22 + 0.54 * Math.pow(t, 0.95);
      if (i < segs) {
        positions.push(c * r + px * hw, y, s * r + pz * hw);
        positions.push(c * r - px * hw, y, s * r - pz * hw);
        normals.push(0.14 + c * 0.14, 0.96, 0.12 + s * 0.14, 0.14 + c * 0.14, 0.96, 0.12 + s * 0.14);
        colors.push(cr, cg, cb, cr, cg, cb);
        uvs.push(0.04, t, 0.44, t);
      } else {
        positions.push(c * r, y, s * r);
        normals.push(0.14 + c * 0.22, 0.94, 0.12 + s * 0.22);
        colors.push(cr * 1.06, cg * 1.02, cb * 0.90);
        uvs.push(0.24, 1.0);
      }
    }
    for (let i = 0; i < segs - 1; i++) {
      const k = vStart + i * 2;
      indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
    const kLast = vStart + (segs - 1) * 2;
    const tip = kLast + 2;
    indices.push(kLast, kLast + 1, tip);
  }

  // 2 tall slender arching golden-tipped meadow grass culms (silky tapered curved blades, zero chunky diamond tips!)
  for (let p = 0; p < 2; p++) {
    const a = p * 3.14 + 0.85;
    const c = Math.cos(a), s = Math.sin(a);
    const px = -s, pz = c;
    const h = 0.22 + p * 0.04;
    const arch = 0.115 + p * 0.030;
    const pSegs = 5;
    const vStart = positions.length / 3;
    for (let i = 0; i <= pSegs; i++) {
      const t = i / pSegs;
      const r = 0.010 + arch * Math.pow(t, 1.92);
      const y = h * (t * 1.18 - t * t * 0.36);
      const hw = 0.0085 * (1 - Math.pow(t, 1.1) * 0.92);
      // Warm sunlit dry-golden wheat tint toward the drooping tip for natural meadow variety
      const gold = Math.max(0, (t - 0.55) / 0.45);
      const cr = 0.34 + t * 0.62 + gold * 0.24;
      const cg = 0.40 + t * 0.54 + gold * 0.12;
      const cb = 0.22 + t * 0.32 + gold * 0.04;
      if (i < pSegs) {
        positions.push(c * r + px * hw, y, s * r + pz * hw);
        positions.push(c * r - px * hw, y, s * r - pz * hw);
        normals.push(c * 0.2, 0.96, s * 0.2, c * 0.2, 0.96, s * 0.2);
        colors.push(cr, cg, cb, cr, cg, cb);
        uvs.push(0.06, t, 0.42, t);
      } else {
        positions.push(c * r, y, s * r);
        normals.push(c * 0.25, 0.94, s * 0.25);
        colors.push(1.16, 1.04, 0.56);
        uvs.push(0.24, 1.0);
      }
    }
    for (let i = 0; i < pSegs - 1; i++) {
      const k = vStart + i * 2;
      indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
    const kLast = vStart + (pSegs - 1) * 2;
    indices.push(kLast, kLast + 1, kLast + 2);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/**
 * 3D Botanical Floral Spires (Foxgloves / Wild Lavender / Lupines) — split into 2 matched geometries:
 *   1. stemGeo: True botanical green curving stalks, veined lanceolate basal/stem leaves & green calyx pedicels
 *      (NEVER corrupted by pink/purple/yellow instanceColor!).
 *   2. floretGeo: 13 spiraling open 3-petal cupped botanical bell blossoms per stalk, mapped to the speckled
 *      ruffled foxglove/lupine floret alpha texture -> authentic curved floral bells instead of low-poly prisms!
 */

export function createRiverReedGeo(): THREE.BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];

  // 11 gracefully arching veined marsh-emerald sedge blades (6 smooth segments -> zero angular kinks!)
  const blades = 11;
  const segs = 6;
  for (let b = 0; b < blades; b++) {
    const a = (b / blades) * Math.PI * 2 + (b % 3) * 0.24;
    const c = Math.cos(a), s = Math.sin(a);
    const px = -s, pz = c;
    const h = 0.28 + (b % 4) * 0.075 + ((b * 7) % 3) * 0.025;
    const arch = 0.14 + (b % 3) * 0.070;
    const baseR = 0.016 + (b % 2) * 0.022;
    const baseW = 0.0135;

    for (const flip of [false, true]) {
      const vStart = pos.length / 3;
      const shade = flip ? 0.84 : 1.0;
      for (let i = 0; i <= segs; i++) {
        const t = i / segs;
        const r = baseR + arch * Math.pow(t, 1.88);
        const y = h * (t * 1.18 - t * t * 0.34);
        const hw = baseW * (1 - Math.pow(t, 1.25) * 0.93);
        const cr = (0.068 + 0.18 * t) * shade;
        const cg = (0.132 + 0.28 * t) * shade;
        const cb = (0.042 + 0.072 * t) * shade;
        if (i < segs) {
          pos.push(c * r + px * hw, y, s * r + pz * hw);
          pos.push(c * r - px * hw, y, s * r - pz * hw);
          col.push(cr, cg, cb, cr, cg, cb);
          uvs.push(0.04, t, 0.44, t);
        } else {
          pos.push(c * r, y, s * r);
          col.push(cr * 1.08, cg * 1.06, cb);
          uvs.push(0.24, 1.0);
        }
      }
      for (let i = 0; i < segs - 1; i++) {
        const k = vStart + i * 2;
        if (!flip) idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
        else idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
      }
      const kLast = vStart + (segs - 1) * 2;
      const tip = kLast + 2;
      if (!flip) idx.push(kLast, kLast + 1, tip);
      else idx.push(kLast, tip, kLast + 1);
    }
  }

  // 2 gently curving tall reed stalks crowned with smooth 10-sided fuzzy velvety dark-espresso cattail heads
  const cattails: Array<[number, number, number, number, number]> = [
    [0.018, 0.015, 0.50, 0.036, 0.022],
    [-0.026, -0.018, 0.42, -0.030, -0.018],
  ];
  const pushProfileTube = (
    rings: Array<[number, number, number, number, [number, number, number]]>,
    sides: number,
    uMin: number,
    uMax: number
  ) => {
    const base = pos.length / 3;
    const stride = sides + 1;
    for (let r = 0; r < rings.length; r++) {
      const [cx, cy, cz, rad, c] = rings[r];
      const v = r / Math.max(1, rings.length - 1);
      for (let k = 0; k <= sides; k++) {
        const a = (k / sides) * Math.PI * 2;
        pos.push(cx + Math.cos(a) * rad, cy, cz + Math.sin(a) * rad);
        col.push(c[0], c[1], c[2]);
        uvs.push(uMin + (k / sides) * (uMax - uMin), v);
      }
    }
    for (let r = 0; r < rings.length - 1; r++) {
      const a0 = base + r * stride;
      const b0 = a0 + stride;
      for (let k = 0; k < sides; k++) {
        idx.push(a0 + k, b0 + k, a0 + k + 1, a0 + k + 1, b0 + k, b0 + k + 1);
      }
    }
  };

  const stalkPt = (ox: number, oz: number, h: number, lx: number, lz: number, u: number): [number, number, number] => {
    const bend = Math.pow(u, 1.55);
    return [ox + lx * bend, h * u, oz + lz * bend];
  };

  for (const [ox, oz, h, leanX, leanZ] of cattails) {
    // Smoothly curving 5-segment slender stalk (7 sides, veined green UV)
    const stalkRings: Array<[number, number, number, number, [number, number, number]]> = [];
    for (let i = 0; i <= 5; i++) {
      const u = (i / 5) * 0.70;
      const [sx, sy, sz] = stalkPt(ox, oz, h, leanX, leanZ, u);
      const t = i / 5;
      stalkRings.push([
        sx, sy, sz,
        0.0064 * (1 - t * 0.28),
        [0.08 + t * 0.085, 0.145 + t * 0.115, 0.050 + t * 0.042],
      ]);
    }
    pushProfileTube(stalkRings, 7, 0.04, 0.44);

    // Smooth 10-sided fuzzy velvety dark-espresso cattail seed head (7 rounded profile rings, velvet UV 0.54..0.98!)
    const cDeep: [number, number, number] = [0.056, 0.023, 0.010];
    const cVelvet: [number, number, number] = [0.118, 0.048, 0.020];
    const cHighlight: [number, number, number] = [0.155, 0.066, 0.028];
    const headProfile: Array<[number, number, [number, number, number]]> = [
      [0.695, 0.0044, cDeep],
      [0.710, 0.0115, cVelvet],
      [0.735, 0.0155, cHighlight],
      [0.805, 0.0160, cHighlight],
      [0.875, 0.0150, cHighlight],
      [0.908, 0.0112, cVelvet],
      [0.928, 0.0034, cDeep],
    ];
    const headRings: Array<[number, number, number, number, [number, number, number]]> = headProfile.map(
      ([u, rad, colRGB]) => {
        const [hx, hy, hz] = stalkPt(ox, oz, h, leanX, leanZ, u);
        return [hx, hy, hz, rad, colRGB];
      }
    );
    pushProfileTube(headRings, 10, 0.54, 0.98);

    // Delicate tapered dry papery stamen spike above the cattail head
    const [tx0, ty0, tz0] = stalkPt(ox, oz, h, leanX, leanZ, 0.925);
    const [tx1, ty1, tz1] = stalkPt(ox, oz, h, leanX, leanZ, 0.99);
    const [tx2, ty2, tz2] = stalkPt(ox, oz, h, leanX, leanZ, 1.055);
    pushProfileTube([
      [tx0, ty0, tz0, 0.0026, [0.16, 0.105, 0.048]],
      [tx1, ty1, tz1, 0.0016, [0.24, 0.18, 0.092]],
      [tx2, ty2, tz2, 0.0005, [0.28, 0.22, 0.12]],
    ], 5, 0.56, 0.94);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Photorealistic Woodland Mushroom / Toadstool 3-Cap Cluster (1 draw call mapped to textures.mushroomAtlas):
 * - Smooth 14-sided organically undulating convex caps with dappled speckles, curled margins & concave underside gills
 * - Slightly curving 10-sided fibrous ringed stalks with subtly swollen basal volva!
 */
export function createMushroomClusterGeo(): THREE.BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];

  // [x, z, height, capR, leanX, leanZ, capRGB, wavePhase]
  const caps: Array<[number, number, number, number, number, number, [number, number, number], number]> = [
    [0.0,    0.0,   0.090, 0.044,  0.012,  0.006, [0.76, 0.22, 0.12], 0.4],
    [0.049,  0.025, 0.064, 0.032,  0.015, -0.009, [0.80, 0.40, 0.16], 2.1],
    [-0.039, 0.031, 0.050, 0.024, -0.013,  0.011, [0.82, 0.64, 0.38], 4.2],
  ];

  const capSides = 14;
  const stalkSides = 10;

  for (const [mx, mz, h, capR, lx, lz, capCol, wPhase] of caps) {
    // 1. Gently curving 4-ring fibrous mushroom stalk with swollen base & annulus ring (UV: bottom-right of mushroomAtlas!)
    const sBase = pos.length / 3;
    const sStride = stalkSides + 1;
    const stalkRings: Array<[number, number, number]> = [
      // [tHeight, radMult, shade]
      [0.00, 0.36, 0.56], // slightly swollen damp base
      [0.28, 0.25, 0.78],
      [0.62, 0.29, 0.88], // delicate subtle veil/annulus collar bulge
      [0.84, 0.20, 0.68], // shaded under-cap neck
    ];
    for (let r = 0; r < stalkRings.length; r++) {
      const [th, rm, sh] = stalkRings[r];
      const bend = Math.pow(th, 1.45);
      const sx = mx + lx * bend;
      const sy = h * th;
      const sz = mz + lz * bend;
      const rad = capR * rm;
      for (let k = 0; k <= stalkSides; k++) {
        const a = (k / stalkSides) * Math.PI * 2;
        pos.push(sx + Math.cos(a) * rad, sy, sz + Math.sin(a) * rad);
        col.push(sh * 0.96, sh * 0.92, sh * 0.82);
        uvs.push(0.52 + (k / stalkSides) * 0.46, 0.02 + th * 0.44);
      }
    }
    for (let r = 0; r < stalkRings.length - 1; r++) {
      const r0 = sBase + r * sStride;
      const r1 = r0 + sStride;
      for (let k = 0; k < stalkSides; k++) {
        idx.push(r0 + k, r1 + k, r0 + k + 1, r0 + k + 1, r1 + k, r1 + k + 1);
      }
    }

    // 2. Smooth 14-sided organically undulating multi-ring convex cap (UV: top half of mushroomAtlas!)
    const cx = mx + lx, cy = h * 0.81, cz = mz + lz;
    const capProfile: Array<[number, number, number, number]> = [
      // [radFrac, hFrac, uvV, shade]
      [0.001, 0.68, 0.97, 1.12],
      [0.34,  0.60, 0.86, 1.06],
      [0.68,  0.40, 0.73, 0.98],
      [0.94,  0.14, 0.60, 0.88],
      [1.00,  0.02, 0.53, 0.74], // softly rolled organic rim
    ];
    const cBase = pos.length / 3;
    const cStride = capSides + 1;
    for (let r = 0; r < capProfile.length; r++) {
      const [rf, hf, vUv, sh] = capProfile[r];
      for (let k = 0; k <= capSides; k++) {
        const a = (k / capSides) * Math.PI * 2;
        // Subtle natural cap rim undulation so it looks organically grown, not lathe-turned!
        const wave = rf > 0.5 ? Math.sin(a * 3 + wPhase) * 0.045 * capR * rf : 0;
        const asym = 1.0 + Math.cos(a * 2 - wPhase) * 0.06 * rf;
        const rad = capR * rf * asym;
        pos.push(cx + Math.cos(a) * rad, cy + capR * hf + wave, cz + Math.sin(a) * rad);
        col.push(capCol[0] * sh, capCol[1] * sh, capCol[2] * sh);
        uvs.push(k / capSides, vUv);
      }
    }
    for (let r = 0; r < capProfile.length - 1; r++) {
      const r0 = cBase + r * cStride;
      const r1 = r0 + cStride;
      for (let k = 0; k < capSides; k++) {
        // Outward/upward CCW winding from +Y
        idx.push(r0 + k, r0 + k + 1, r1 + k, r0 + k + 1, r1 + k + 1, r1 + k);
      }
    }

    // 3. Concave radial underside gills (UV: bottom-left radial lamellae of mushroomAtlas!)
    const gillCenter = pos.length / 3;
    pos.push(cx, cy + capR * 0.09, cz);
    col.push(0.68, 0.62, 0.50);
    uvs.push(0.25, 0.25);
    const gillRim = pos.length / 3;
    for (let k = 0; k < capSides; k++) {
      const a = (k / capSides) * Math.PI * 2;
      const wave = Math.sin(a * 3 + wPhase) * 0.045 * capR;
      const asym = 1.0 + Math.cos(a * 2 - wPhase) * 0.06;
      const rad = capR * 0.96 * asym;
      pos.push(cx + Math.cos(a) * rad, cy + capR * 0.01 + wave, cz + Math.sin(a) * rad);
      col.push(0.84, 0.78, 0.64);
      uvs.push(0.25 + Math.cos(a) * 0.23, 0.25 + Math.sin(a) * 0.23);
    }
    for (let k = 0; k < capSides; k++) {
      const kn = (k + 1) % capSides;
      idx.push(gillCenter, gillRim + k, gillRim + kn);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Photorealistic 3D botanical wildflower spray geometry — split into THREE matched geometries:
 *   1. stemGeo: 3 gracefully curving veined stems + 5-sepal green calyx cups + 6 arched lanceolate leaves (textures.bladeDetail)
 *   2. centerGeo: Pure luminous stippled golden-amber pollen domes + radiating delicate 3D anther filaments
 *      (textures.flowerPetal top-right, NO instanceColor -> NEVER muddied by purple/blue petals!)
 *   3. blossomGeo: Multi-species silk-veined ruffled alpha-cutout 3D curved petals (6-petal cupped buttercups/anemones
 *      mixed with 8-petal open meadow daisies + 1 tiny side bud, mapped 1:1 to textures.flowerPetal left half!)
 */
