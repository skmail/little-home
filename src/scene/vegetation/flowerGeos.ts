// Procedural wildflower geometries: tall floral spires (foxglove/lupine/lavender) and botanical daisy/buttercup/clover blooms.
import * as THREE from 'three';

export function createFloralSpireGeos(): { stemGeo: THREE.BufferGeometry; floretGeo: THREE.BufferGeometry } {
  const sPos: number[] = [];
  const sCol: number[] = [];
  const sUv: number[] = [];
  const sIdx: number[] = [];

  const fPos: number[] = [];
  const fNor: number[] = [];
  const fCol: number[] = [];
  const fUv: number[] = [];
  const fIdx: number[] = [];

  const stalks: Array<[number, number, number, number]> = [
    [0.014,  0.36,  0.010, 1.00],
    [0.056,  0.30,  0.034, 0.86],
    [-0.050, 0.27, -0.036, 0.80],
  ];

  const pushStemTube = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    rA: number, rB: number,
    sides: number,
    vA: number, vB: number,
    cA: [number, number, number], cB: [number, number, number]
  ) => {
    const base = sPos.length / 3;
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz) || 1;
    const ux = dx / len, uy = dy / len, uz = dz / len;
    let rx = Math.abs(uy) < 0.9 ? -uz : 1;
    let ry = 0;
    let rz = Math.abs(uy) < 0.9 ? ux : 0;
    const rl = Math.hypot(rx, ry, rz) || 1;
    rx /= rl; rz /= rl;
    const fx = uy * rz - uz * ry;
    const fy = uz * rx - ux * rz;
    const fz = ux * ry - uy * rx;
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      sPos.push(ax + (rx * ca + fx * sa) * rA, ay + (ry * ca + fy * sa) * rA, az + (rz * ca + fz * sa) * rA);
      sCol.push(cA[0], cA[1], cA[2]);
      sUv.push(0.06 + (k / sides) * 0.36, vA);
    }
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      sPos.push(bx + (rx * ca + fx * sa) * rB, by + (ry * ca + fy * sa) * rB, bz + (rz * ca + fz * sa) * rB);
      sCol.push(cB[0], cB[1], cB[2]);
      sUv.push(0.06 + (k / sides) * 0.36, vB);
    }
    for (let k = 0; k < sides; k++) {
      const kn = (k + 1) % sides;
      sIdx.push(base + k, base + sides + k, base + kn, base + kn, base + sides + k, base + sides + kn);
    }
  };

  // Sculpted 3-petal open cupped botanical foxglove/lupine bell blossom mapped to textures.flowerPetal bottom-right!
  const axisFwd = new THREE.Vector3();
  const axisRight = new THREE.Vector3();
  const axisUp = new THREE.Vector3();
  const worldUp = new THREE.Vector3(0, 1, 0);
  const pushOpenBellFloret = (
    ox: number, oy: number, oz: number,
    dirX: number, dirY: number, dirZ: number,
    len: number, spread: number,
    tint: number
  ) => {
    axisFwd.set(dirX, dirY, dirZ).normalize();
    if (Math.abs(axisFwd.y) > 0.94) axisRight.set(1, 0, 0);
    else axisRight.crossVectors(axisFwd, worldUp).normalize();
    axisUp.crossVectors(axisRight, axisFwd).normalize();

    // 3 overlapping curved bell-lobe petals forming a genuine open-throated tubular botanical floret!
    for (let p = 0; p < 3; p++) {
      const a = (p / 3) * Math.PI * 2 + 0.52;
      const ca = Math.cos(a), sa = Math.sin(a);
      // Outward radial direction of this petal lobe + tangent perpendicular across petal width
      const rx = axisRight.x * ca + axisUp.x * sa;
      const ry = axisRight.y * ca + axisUp.y * sa;
      const rz = axisRight.z * ca + axisUp.z * sa;
      const tx = -axisRight.x * sa + axisUp.x * ca;
      const ty = -axisRight.y * sa + axisUp.y * ca;
      const tz = -axisRight.z * sa + axisUp.z * ca;

      const base = fPos.length / 3;
      // 2 rows x 3 cols cupped bell-petal shell (4 tris/petal, outward-facing winding + speckled alpha silhouette!)
      const rows: Array<[number, number, number, number, number]> = [
        // [alongFwd, radialFlare, halfW, vUV, shade]
        [0.00, 0.22, 0.44, 0.03, 0.66],
        [1.00, 1.04, 0.94, 0.47, 1.04],
      ];
      for (let r = 0; r < rows.length; r++) {
        const [fFrac, rFlare, wFrac, vUV, sh] = rows[r];
        const fl = fFrac * len;
        const rf = rFlare * spread;
        const hw = wFrac * spread * 0.96;
        const cupDip = r === 1 ? -spread * 0.14 : 0;
        const cr = tint * sh;
        const cg = tint * sh;
        const cb = tint * Math.min(1.08, sh * 1.02);

        for (let cIdx = -1; cIdx <= 1; cIdx++) {
          const edgeCurl = cIdx === 0 ? cupDip : spread * 0.12;
          const px = ox + axisFwd.x * fl + rx * (rf + edgeCurl) + tx * (cIdx * hw);
          const py = oy + axisFwd.y * fl + ry * (rf + edgeCurl) + ty * (cIdx * hw);
          const pz = oz + axisFwd.z * fl + rz * (rf + edgeCurl) + tz * (cIdx * hw);
          fPos.push(px, py, pz);
          // Soft outward-and-upward botanical bell normal
          const nx = rx * 0.72 + axisFwd.x * 0.24 + tx * (cIdx * 0.22);
          const ny = ry * 0.72 + axisFwd.y * 0.24 + ty * (cIdx * 0.22) + 0.36;
          const nz = rz * 0.72 + axisFwd.z * 0.24 + tz * (cIdx * 0.22);
          const nl = Math.hypot(nx, ny, nz) || 1;
          fNor.push(nx / nl, ny / nl, nz / nl);
          fCol.push(cr, cg, cb);
          fUv.push(0.75 + cIdx * 0.23, vUV);
        }
      }
      // Outward-facing sunlit winding so outer bell lobes catch direct sunlight!
      const k0 = base;
      const k1 = base + 3;
      fIdx.push(k0, k1, k0 + 1, k0 + 1, k1, k1 + 1);
      fIdx.push(k0 + 1, k1 + 1, k0 + 2, k0 + 2, k1 + 1, k1 + 2);
    }
  };

  // 6 lush curved veined emerald basal leaves around the root collar (untinted botanical green!)
  for (let l = 0; l < 6; l++) {
    const a = (l / 6) * Math.PI * 2 + 0.28;
    const c = Math.cos(a), s = Math.sin(a);
    const px = -s, pz = c;
    const leafLen = 0.092 + (l % 3) * 0.020;
    const leafH = 0.070 + (l % 2) * 0.018;
    const v0 = sPos.length / 3;
    const rings: Array<[number, number, number, number]> = [
      [0.0, 0.008, 0.008, 0.0],
      [0.36, 0.56, 0.018, 0.36],
      [0.72, 0.92, 0.014, 0.72],
      [1.0, 0.84, 0.0, 1.0],
    ];
    for (let i = 0; i < rings.length; i++) {
      const [rt, yt, hw, ct] = rings[i];
      const r = rt * leafLen;
      const y = yt * leafH;
      const cr = 0.095 + 0.14 * ct;
      const cg = 0.185 + 0.22 * ct;
      const cb = 0.052 + 0.068 * ct;
      if (i < rings.length - 1) {
        sPos.push(c * r + px * hw, y + hw * 0.22, s * r + pz * hw);
        sPos.push(c * r - px * hw, y + hw * 0.22, s * r - pz * hw);
        sCol.push(cr, cg, cb, cr, cg, cb);
        sUv.push(0.05, ct, 0.43, ct);
      } else {
        sPos.push(c * r, y, s * r);
        sCol.push(cr * 1.06, cg * 1.06, cb);
        sUv.push(0.24, 1.0);
      }
    }
    sIdx.push(v0, v0 + 1, v0 + 2, v0 + 1, v0 + 3, v0 + 2);
    sIdx.push(v0 + 2, v0 + 3, v0 + 4, v0 + 3, v0 + 5, v0 + 4);
    sIdx.push(v0 + 4, v0 + 5, v0 + 6);
  }

  for (const [tx, ty, tz, sc] of stalks) {
    // Gracefully S-curving 6-segment 6-sided botanical green stalk
    const segs = 6;
    let px = 0, py = 0, pz = 0;
    for (let i = 1; i <= segs; i++) {
      const t = i / segs;
      const arch = Math.pow(t, 1.48);
      const wave = Math.sin(t * Math.PI) * 0.008 * sc;
      const nx = tx * arch + wave;
      const ny = ty * t;
      const nz = tz * arch - wave * 0.6;
      pushStemTube(
        px, py, pz, nx, ny, nz,
        0.0064 * sc * (1 - (t - 0.18) * 0.46),
        0.0026 * sc * (1 - t * 0.35),
        5,
        (i - 1) / segs, t,
        [0.10 + t * 0.09, 0.19 + t * 0.15, 0.06 + t * 0.05],
        [0.14 + t * 0.11, 0.24 + t * 0.17, 0.07 + t * 0.06]
      );
      px = nx; py = ny; pz = nz;
    }

    // 13 tightly spiraling open 3-petal botanical bell florets along the raceme (30% -> 95%)
    const florets = 13;
    for (let b = 0; b < florets; b++) {
      const frac = b / (florets - 1);
      const u = 0.30 + frac * 0.65;
      const ang = b * 2.39996 + tx * 24;
      const arch = Math.pow(u, 1.48);
      const wave = Math.sin(u * Math.PI) * 0.008 * sc;
      const cx = tx * arch + wave;
      const cy = ty * u;
      const cz = tz * arch - wave * 0.6;
      const taper = 1.0 - Math.pow(frac, 1.25) * 0.56;
      const ox = Math.cos(ang), oz = Math.sin(ang);

      // Tiny green pedicel + calyx stem connecting the floret cleanly to the stalk!
      const pedLen = 0.011 * sc * taper;
      const bx = cx + ox * pedLen;
      const by = cy + 0.003 * sc;
      const bz = cz + oz * pedLen;
      pushStemTube(cx, cy, cz, bx, by, bz, 0.0022 * sc, 0.0032 * sc * taper, 4, 0.2, 0.5, [0.12, 0.22, 0.06], [0.18, 0.30, 0.08]);

      const bellLen = 0.036 * sc * taper;
      const bellSpread = 0.0145 * sc * taper;
      // Lower florets nod gracefully outward; upper buds point progressively more upright
      const upPitch = -0.22 + frac * 0.88;
      const tint = 0.80 + 0.24 * frac;
      pushOpenBellFloret(bx, by, bz, ox, upPitch, oz, bellLen, bellSpread, tint);
    }

    // Delicate apical terminal floret bud crowning the raceme tip
    const topWave = Math.sin(0.95 * Math.PI) * 0.008 * sc;
    pushOpenBellFloret(
      tx * 0.94 + topWave, ty * 0.96, tz * 0.94 - topWave * 0.6,
      tx * 0.4, 1.0, tz * 0.4,
      0.025 * sc, 0.0075 * sc, 1.04
    );
  }

  const stemGeo = new THREE.BufferGeometry();
  stemGeo.setAttribute('position', new THREE.Float32BufferAttribute(sPos, 3));
  stemGeo.setAttribute('color', new THREE.Float32BufferAttribute(sCol, 3));
  stemGeo.setAttribute('uv', new THREE.Float32BufferAttribute(sUv, 2));
  stemGeo.setIndex(sIdx);
  stemGeo.computeVertexNormals();

  const floretGeo = new THREE.BufferGeometry();
  floretGeo.setAttribute('position', new THREE.Float32BufferAttribute(fPos, 3));
  floretGeo.setAttribute('normal', new THREE.Float32BufferAttribute(fNor, 3));
  floretGeo.setAttribute('color', new THREE.Float32BufferAttribute(fCol, 3));
  floretGeo.setAttribute('uv', new THREE.Float32BufferAttribute(fUv, 2));
  floretGeo.setIndex(fIdx);

  return { stemGeo, floretGeo };
}

/**
 * Riverbank Sedge Reeds & Plush Velvet Cattails — 1 draw call mapped to textures.bladeDetail:
 * - 11 smooth 6-segment arching veined marsh sedge blades (u 0..0.48)
 * - 2 curving reed stalks crowned with 10-sided fuzzy velvety dark-espresso cattail seed heads (u 0.52..1.0)!
 */

export function createBotanicalFlowerGeos(): {
  stemGeo: THREE.BufferGeometry;
  centerGeo: THREE.BufferGeometry;
  blossomGeo: THREE.BufferGeometry;
} {
  const sPos: number[] = [];
  const sCol: number[] = [];
  const sUv: number[] = [];
  const sIdx: number[] = [];

  const cPos: number[] = [];
  const cNor: number[] = [];
  const cCol: number[] = [];
  const cUv: number[] = [];
  const cIdx: number[] = [];

  const bPos: number[] = [];
  const bNor: number[] = [];
  const bCol: number[] = [];
  const bUv: number[] = [];
  const bIdx: number[] = [];

  // 3 organic stems per spray: [tipX, tipY, tipZ, blossomScale, tiltX, tiltZ, petalCount]
  // Mixes 6-petal cupped wildflower blossoms with an 8-petal open daisy right inside the spray!
  const stalks: Array<[number, number, number, number, number, number, number]> = [
    [0.010,  0.27, 0.008,  1.02,  0.16, -0.10, 6],
    [0.060,  0.22, 0.036,  0.86, -0.26,  0.28, 8],
    [-0.052, 0.20, -0.040, 0.82,  0.28, -0.24, 6],
  ];

  const rotM = new THREE.Matrix4();
  const euler = new THREE.Euler();
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();

  // 1. Build veined 5-sided 4-segment curving stems + 5-sepal cupped green calyxes
  for (const [tx, ty, tz, bSc, tiltX, tiltZ] of stalks) {
    const segs = 4;
    const sides = 5;
    const rBot = 0.0064;
    const rTop = 0.0034;
    const ringBase = sPos.length / 3;
    const stride = sides + 1;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const arch = Math.pow(t, 1.45);
      const cx = tx * arch;
      const cy = ty * t;
      const cz = tz * arch;
      const r = rBot * (1 - t) + rTop * t;
      const cr = 0.095 + t * 0.095;
      const cg = 0.175 + t * 0.16;
      const cb = 0.048 + t * 0.046;
      for (let k = 0; k <= sides; k++) {
        const a = (k / sides) * Math.PI * 2;
        sPos.push(cx + Math.cos(a) * r, cy, cz + Math.sin(a) * r);
        sCol.push(cr, cg, cb);
        sUv.push(0.06 + (k / sides) * 0.36, t);
      }
    }
    for (let i = 0; i < segs; i++) {
      const a0 = ringBase + i * stride;
      const b0 = a0 + stride;
      for (let k = 0; k < sides; k++) {
        sIdx.push(a0 + k, b0 + k, a0 + k + 1, a0 + k + 1, b0 + k, b0 + k + 1);
      }
    }

    // 5-sepal cupped green calyx cradling the underside of each flower head
    euler.set(tiltX, tx * 14 + tz * 9, tiltZ);
    rotM.makeRotationFromEuler(euler);
    const pushStemV = (lx: number, ly: number, lz: number, cr: number, cg: number, cb: number, u: number, vUv: number) => {
      v.set(lx * bSc, ly * bSc, lz * bSc).applyMatrix4(rotM);
      sPos.push(v.x + tx, v.y + ty, v.z + tz);
      sCol.push(cr, cg, cb);
      sUv.push(u, vUv);
    };
    const calyxApex = sPos.length / 3;
    pushStemV(0, -0.014, 0, 0.11, 0.21, 0.055, 0.24, 0.05);
    for (let s = 0; s < 5; s++) {
      const a = (s / 5) * Math.PI * 2 + 0.31;
      const c = Math.cos(a), sn = Math.sin(a);
      const px = -sn, pz = c;
      const sb = sPos.length / 3;
      pushStemV(c * 0.012 + px * 0.006, -0.004, sn * 0.012 + pz * 0.006, 0.16, 0.28, 0.075, 0.08, 0.45);
      pushStemV(c * 0.012 - px * 0.006, -0.004, sn * 0.012 - pz * 0.006, 0.16, 0.28, 0.075, 0.40, 0.45);
      pushStemV(c * 0.032, 0.003, sn * 0.032, 0.22, 0.36, 0.095, 0.24, 0.96);
      sIdx.push(calyxApex, sb, sb + 1, sb, sb + 2, sb + 1);
    }
  }

  // 6 gracefully arched 4-segment veined lanceolate basal leaves around the root collar
  for (let l = 0; l < 6; l++) {
    const a = (l / 6) * Math.PI * 2 + 0.35;
    const c = Math.cos(a), s = Math.sin(a);
    const px = -s, pz = c;
    const len = 0.090 + (l % 2) * 0.026;
    const h = 0.066 + (l % 3) * 0.016;
    const lb = sPos.length / 3;
    const rings: Array<[number, number, number, number]> = [
      [0.0,  0.008, 0.006, 0.0],
      [0.34, 0.56,  0.017, 0.34],
      [0.66, 0.92,  0.015, 0.66],
      [0.88, 0.96,  0.008, 0.88],
      [1.00, 0.84,  0.0,   1.0],
    ];
    for (let i = 0; i < rings.length; i++) {
      const [rt, yt, hw, ct] = rings[i];
      const r = rt * len;
      const y = yt * h;
      const cr = 0.095 + ct * 0.125;
      const cg = 0.178 + ct * 0.205;
      const cb = 0.048 + ct * 0.056;
      if (i < rings.length - 1) {
        sPos.push(c * r + px * hw, y + hw * 0.24, s * r + pz * hw);
        sPos.push(c * r - px * hw, y + hw * 0.24, s * r - pz * hw);
        sCol.push(cr, cg, cb, cr, cg, cb);
        sUv.push(0.05, ct, 0.43, ct);
      } else {
        sPos.push(c * r, y, s * r);
        sCol.push(cr * 1.06, cg * 1.06, cb);
        sUv.push(0.24, 1.0);
      }
    }
    sIdx.push(lb, lb + 1, lb + 2, lb + 1, lb + 3, lb + 2);
    sIdx.push(lb + 2, lb + 3, lb + 4, lb + 3, lb + 5, lb + 4);
    sIdx.push(lb + 4, lb + 5, lb + 6, lb + 5, lb + 7, lb + 6);
    sIdx.push(lb + 6, lb + 7, lb + 8);
  }

  // 2 & 3. Build stippled golden stamen centers (centerGeo) + silk-veined ruffled alpha-cutout curved petals (blossomGeo)
  for (const [tx, ty, tz, bSc, tiltX, tiltZ, petals] of stalks) {
    euler.set(tiltX, tx * 14 + tz * 9, tiltZ);
    rotM.makeRotationFromEuler(euler);

    const pushCenterV = (lx: number, ly: number, lz: number, nx: number, ny: number, nz: number, cr: number, cg: number, cb: number, u: number, vUv: number) => {
      v.set(lx * bSc, ly * bSc, lz * bSc).applyMatrix4(rotM);
      n.set(nx, ny, nz).transformDirection(rotM).normalize();
      cPos.push(v.x + tx, v.y + ty, v.z + tz);
      cNor.push(n.x, n.y, n.z);
      cCol.push(cr, cg, cb);
      cUv.push(u, vUv);
    };

    const pushPetalV = (lx: number, ly: number, lz: number, nx: number, ny: number, nz: number, cr: number, cg: number, cb: number, u: number, vUv: number) => {
      v.set(lx * bSc, ly * bSc, lz * bSc).applyMatrix4(rotM);
      n.set(nx, ny, nz).transformDirection(rotM).normalize();
      bPos.push(v.x + tx, v.y + ty, v.z + tz);
      bNor.push(n.x, n.y, n.z);
      bCol.push(cr, cg, cb);
      bUv.push(u, vUv);
    };

    // A) Pure golden-amber stippled pollen dome (10 sides, 2 smooth rings, UV mapped to top-right of flowerPetal!)
    const cBase = cPos.length / 3;
    const cRad = petals === 8 ? 0.020 : 0.022;
    const cH = 0.016;
    const cSegs = 10;
    pushCenterV(0, cH, 0, 0, 1, 0, 1.05, 0.98, 0.88, 0.75, 0.75);
    for (let k = 0; k < cSegs; k++) {
      const a = (k / cSegs) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      pushCenterV(ca * cRad * 0.62, cH * 0.78, sa * cRad * 0.62, ca * 0.35, 0.94, sa * 0.35, 1.0, 0.96, 0.86, 0.75 + ca * 0.14, 0.75 + sa * 0.14);
    }
    for (let k = 0; k < cSegs; k++) {
      const a = (k / cSegs) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      pushCenterV(ca * cRad, 0.002, sa * cRad, ca * 0.68, 0.74, sa * 0.68, 0.88, 0.82, 0.72, 0.75 + ca * 0.22, 0.75 + sa * 0.22);
    }
    for (let k = 0; k < cSegs; k++) {
      const kn = (k + 1) % cSegs;
      cIdx.push(cBase, cBase + 1 + kn, cBase + 1 + k);
      const r1 = cBase + 1 + k, r1n = cBase + 1 + kn;
      const r2 = cBase + 1 + cSegs + k, r2n = cBase + 1 + cSegs + kn;
      cIdx.push(r1, r1n, r2, r1n, r2n, r2);
    }

    // B) 8 dainty short golden anther filaments tucking softly around the pollen crown!
    const anthers = 8;
    for (let k = 0; k < anthers; k++) {
      const a = (k / anthers) * Math.PI * 2 + 0.22;
      const ca = Math.cos(a), sa = Math.sin(a);
      const px = -sa * 0.0014, pz = ca * 0.0014;
      const ab = cPos.length / 3;
      const rIn = cRad * 0.78;
      const rOut = cRad * 1.18;
      pushCenterV(ca * rIn + px, cH * 0.38, sa * rIn + pz, ca * 0.3, 0.95, sa * 0.3, 0.96, 0.86, 0.58, 0.75, 0.75);
      pushCenterV(ca * rIn - px, cH * 0.38, sa * rIn - pz, ca * 0.3, 0.95, sa * 0.3, 0.96, 0.86, 0.58, 0.75, 0.75);
      pushCenterV(ca * rOut, cH * 0.88, sa * rOut, ca * 0.2, 0.98, sa * 0.2, 1.08, 0.98, 0.68, 0.75, 0.75);
      cIdx.push(ab, ab + 1, ab + 2);
    }

    // C) Smooth 3x3 curved cupped silk-veined alpha-cutout petals mapped 1:1 to flowerPetal left half (u 0.01..0.49, v 0.02..0.98)!
    const isDaisy = petals === 8;
    const pLen = isDaisy ? 0.064 : 0.062;
    const pHalfW = isDaisy ? 0.019 : 0.030;
    for (let p = 0; p < petals; p++) {
      const a = (p / petals) * Math.PI * 2;
      const cos = Math.cos(a), sin = Math.sin(a);
      const px = -sin, pz = cos;
      const isInner = p % 2 === 1;
      const yLift = isInner ? 0.0042 : 0.0;
      const cupBoost = isInner ? 0.0055 : 0.0;

      const r0 = cRad * 0.48;
      // 3 smooth longitudinal rows x 3 columns across the petal (graceful cup + recurved lip, 8 tris/petal!)
      const rows: Array<[number, number, number, number, number]> = [
        // [lenFrac, yBase, edgeCupY, vUV, shade]
        [0.00, 0.001, 0.001, 0.03, 0.82],
        [0.54, 0.019, 0.006, 0.54, 0.98],
        [1.00, 0.016, 0.002, 0.98, 1.04],
      ];
      const pBase = bPos.length / 3;
      for (let r = 0; r < rows.length; r++) {
        const [lf, yB, cupY, vUv, sh] = rows[r];
        const rad = r0 + pLen * lf;
        const yCenter = yB + yLift + cupBoost * lf;
        const wSpan = pHalfW * (r === 0 ? 0.50 : 1.0);
        for (let cCol = -1; cCol <= 1; cCol++) {
          const isEdge = cCol !== 0;
          const yy = yCenter + (isEdge ? cupY : -cupY * 0.35);
          const wx = px * (cCol * wSpan);
          const wz = pz * (cCol * wSpan);
          const nx = cos * (0.14 + lf * 0.28) - px * (cCol * 0.26);
          const nz = sin * (0.14 + lf * 0.28) - pz * (cCol * 0.26);
          const uUv = cCol === -1 ? 0.02 : (cCol === 0 ? 0.25 : 0.48);
          pushPetalV(cos * rad + wx, yy, sin * rad + wz, nx, 0.93, nz, sh, sh, sh * 0.99, uUv, vUv);
        }
      }
      // UPWARD-FACING (+Y) CCW winding so sunlit petal tops are gl_FrontFacing == true (luminous, never dark flipped)!
      for (let r = 0; r < rows.length - 1; r++) {
        const k0 = pBase + r * 3;
        const k1 = k0 + 3;
        bIdx.push(k0, k0 + 1, k1, k0 + 1, k1 + 1, k1);
        bIdx.push(k0 + 1, k0 + 2, k1 + 1, k0 + 2, k1 + 2, k1 + 1);
      }
    }
  }

  const stemGeo = new THREE.BufferGeometry();
  stemGeo.setAttribute('position', new THREE.Float32BufferAttribute(sPos, 3));
  stemGeo.setAttribute('color', new THREE.Float32BufferAttribute(sCol, 3));
  stemGeo.setAttribute('uv', new THREE.Float32BufferAttribute(sUv, 2));
  stemGeo.setIndex(sIdx);
  stemGeo.computeVertexNormals();

  const centerGeo = new THREE.BufferGeometry();
  centerGeo.setAttribute('position', new THREE.Float32BufferAttribute(cPos, 3));
  centerGeo.setAttribute('normal', new THREE.Float32BufferAttribute(cNor, 3));
  centerGeo.setAttribute('color', new THREE.Float32BufferAttribute(cCol, 3));
  centerGeo.setAttribute('uv', new THREE.Float32BufferAttribute(cUv, 2));
  centerGeo.setIndex(cIdx);

  const blossomGeo = new THREE.BufferGeometry();
  blossomGeo.setAttribute('position', new THREE.Float32BufferAttribute(bPos, 3));
  blossomGeo.setAttribute('normal', new THREE.Float32BufferAttribute(bNor, 3));
  blossomGeo.setAttribute('color', new THREE.Float32BufferAttribute(bCol, 3));
  blossomGeo.setAttribute('uv', new THREE.Float32BufferAttribute(bUv, 2));
  blossomGeo.setIndex(bIdx);

  return { stemGeo, centerGeo, blossomGeo };
}

