import * as THREE from 'three';
import { distanceToPolyline, mulberry32 } from './noise';
import { HEADRACE, LAYOUT, MILL_POND, MODERN_BROOK, TAILRACE, insideFootprint } from './layout';
import { createSoilMaterial, getIslandRadiusAtAngle, getPathMask, getRiverSample, getSoilWallPoint, getTerrainHeight, getTurfLipPoint } from './terrain';
import { createCrossedLeafGeo } from './architecture';
import { applyWindSway } from './wind';
import { isInsideTrainMountain2D, isNearTrainTrack2D } from './trainTrack';
import type { ProceduralTextureSet } from './textures';
import type { SceneVariant } from './params';

// One conifer tier: a drooping bough disc with radial UVs. Three rings give the boughs a real
// profile (they fall away from the trunk, then the tips turn up), and the normals lean outward so the
// light rig shades the lit and the far side of the tree differently.
export const WHORL_PARAMS = {
  segments: 18,
  // [radius, height] from the trunk to the tip
  profile: [[0.0, 0.26], [0.3, 0.06], [0.62, -0.16], [0.86, -0.22], [1.0, -0.15]] as Array<[number, number]>,
  normalOut: 0.5,
  tiersPerUnitHeight: 6.4,
};

function createPineWhorlGeo(): THREE.BufferGeometry {
  const { segments: segs, profile, normalOut } = WHORL_PARAMS;
  const positions: number[] = [0, profile[0][1], 0];
  const normals: number[] = [0, 1, 0];
  const uvs: number[] = [0.5, 0.5];
  const indices: number[] = [];
  const R = 0.72;

  for (let ring = 1; ring < profile.length; ring++) {
    const [pr, py] = profile[ring];
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const c = Math.cos(a), s = Math.sin(a);
      positions.push(c * R * pr, py, s * R * pr);
      const n = new THREE.Vector3(c * normalOut, 0.86, s * normalOut).normalize();
      normals.push(n.x, n.y, n.z);
      uvs.push(0.5 + c * 0.5 * pr, 0.5 + s * 0.5 * pr);
    }
  }
  const ringStart = (ring: number) => 1 + (ring - 1) * (segs + 1);
  for (let i = 0; i < segs; i++) {
    indices.push(0, ringStart(1) + i + 1, ringStart(1) + i);
  }
  for (let ring = 1; ring < profile.length - 1; ring++) {
    const r0 = ringStart(ring), r1 = ringStart(ring + 1);
    for (let i = 0; i < segs; i++) {
      indices.push(r0 + i, r0 + i + 1, r1 + i, r0 + i + 1, r1 + i + 1, r1 + i);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/**
 * Volumetric double-faced alpine spruce whorl for `?scene=modern`:
 * - Explicitly builds BOTH top and underside faces with sculpted bounce-lit normals (never disappears looking up in FPS!)
 * - Adds organic radial bough-arm droop modulation so silhouettes read as distinct branches, not flat discs
 * - Includes an inner steep-pitched needle collar hugging the trunk, eliminating any need for a primitive filler cone!
 */
function createModernPineWhorlGeo(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const addLayeredDisc = (
    segs: number,
    R: number,
    profile: ReadonlyArray<[number, number]>,
    normalOut: number,
    thickness: number,
    lobeAmp: number,
    lobePhase: number,
    uvRotate: number
  ) => {
    const cosRot = Math.cos(uvRotate);
    const sinRot = Math.sin(uvRotate);

    const buildSurface = (isBottom: boolean) => {
      const centerIdx = positions.length / 3;
      const yOff = isBottom ? -thickness : 0;
      positions.push(0, profile[0][1] + yOff, 0);
      normals.push(0, isBottom ? 0.35 : 1.0, 0);
      uvs.push(0.5, 0.5);

      for (let ring = 1; ring < profile.length; ring++) {
        const [pr, py] = profile[ring];
        const edgeFade = Math.sin(pr * Math.PI); // thick in middle, feather-thin at needle tips
        for (let i = 0; i <= segs; i++) {
          const a = (i / segs) * Math.PI * 2;
          const c = Math.cos(a);
          const s = Math.sin(a);
          // Organic multi-branch droop undulation (breaks uniform circular umbrella look!)
          const droop =
            (Math.sin(a * 7 + lobePhase) * 0.62 + Math.cos(a * 11 - lobePhase * 1.3) * 0.38) *
            lobeAmp *
            pr;
          const radJitter = 1.0 + Math.sin(a * 5 + lobePhase * 0.7) * 0.07 * pr;
          const px = c * R * pr * radJitter;
          const pz = s * R * pr * radJitter;
          const yVal = py + droop + (isBottom ? -thickness * (0.35 + 0.65 * edgeFade) : 0);
          positions.push(px, yVal, pz);

          // Underside normals lean softly outward & slightly upward so shaded branches catch warm ambient bounce
          const ny = isBottom ? 0.28 : 0.84;
          const nOut = isBottom ? normalOut * 1.18 : normalOut;
          const n = new THREE.Vector3(c * nOut, ny, s * nOut).normalize();
          normals.push(n.x, n.y, n.z);

          const uDir = c * cosRot - s * sinRot;
          const vDir = s * cosRot + c * sinRot;
          uvs.push(0.5 + uDir * 0.5 * pr, 0.5 + vDir * 0.5 * pr);
        }
      }

      const ringStart = (ring: number) => centerIdx + 1 + (ring - 1) * (segs + 1);
      for (let i = 0; i < segs; i++) {
        if (isBottom) {
          indices.push(centerIdx, ringStart(1) + i, ringStart(1) + i + 1);
        } else {
          indices.push(centerIdx, ringStart(1) + i + 1, ringStart(1) + i);
        }
      }
      for (let ring = 1; ring < profile.length - 1; ring++) {
        const r0 = ringStart(ring);
        const r1 = ringStart(ring + 1);
        for (let i = 0; i < segs; i++) {
          if (isBottom) {
            indices.push(r0 + i, r1 + i, r0 + i + 1, r0 + i + 1, r1 + i, r1 + i + 1);
          } else {
            indices.push(r0 + i, r0 + i + 1, r1 + i, r0 + i + 1, r1 + i + 1, r1 + i);
          }
        }
      }
    };

    buildSurface(false);
    buildSurface(true);
  };

  // Main wide sweeping spruce bough tier (10 segs x 3 rings -> -50% pineBoughs tris with identical silhouette!)
  addLayeredDisc(
    10,
    0.74,
    [
      [0.0, 0.28],
      [0.42, -0.02],
      [0.80, -0.22],
      [1.0, -0.14],
    ],
    0.58,
    0.028,
    0.055,
    0.0,
    0.0
  );

  // Steep inner shaded evergreen collar (hugs the wooden trunk & fills the interior naturally with real needles!)
  addLayeredDisc(
    8,
    0.46,
    [
      [0.0, 0.34],
      [0.45, 0.04],
      [1.0, -0.34],
    ],
    0.78,
    0.022,
    0.035,
    1.9,
    1.15
  );

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/**
 * Natural tapered conifer trunk with gentle buttress root flare & bark UVs for `?scene=modern`.
 */
function createModernTrunkGeo(): THREE.BufferGeometry {
  const segs = 10;
  const rings = 7;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let r = 0; r <= rings; r++) {
    const t = r / rings; // 0 = ground base, 1 = apex tip
    const rootFlare = Math.pow(Math.max(0, 1 - t * 4.5), 2.2) * 0.065;
    const rad = (0.105 * (1 - t * 0.86) + 0.012) + rootFlare;
    const bendX = Math.sin(t * Math.PI * 1.1) * 0.022;
    const bendZ = Math.cos(t * Math.PI * 0.85) * 0.016 - 0.016;

    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const flute = rootFlare > 0.002 ? 1.0 + Math.sin(a * 5 + 0.6) * rootFlare * 2.2 : 1.0;
      const rx = rad * flute;
      positions.push(bendX + Math.cos(a) * rx, t, bendZ + Math.sin(a) * rx);
      uvs.push((i / segs) * 2.0, t * 4.5);
    }
  }

  for (let r = 0; r < rings; r++) {
    const r0 = r * (segs + 1);
    const r1 = (r + 1) * (segs + 1);
    for (let i = 0; i < segs; i++) {
      indices.push(r0 + i, r0 + i + 1, r1 + i, r0 + i + 1, r1 + i + 1, r1 + i);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// True botanical 12-frond arching V-trough fern rosette mapped 1:1 to textures.fernFrond!
// Explicit front+back faces share upward sunlit normals (side: FrontSide -> zero backface black-hole flipping!).
function createFernRosetteGeo(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const fronds = 6;

  for (let f = 0; f < fronds; f++) {
    const isInner = f % 3 === 0;
    const ang = (f / fronds) * Math.PI * 2 + (f % 2) * 0.24;
    const cos = Math.cos(ang), sin = Math.sin(ang);
    const len = isInner ? (0.36 + (f % 2) * 0.06) : (0.50 + (f % 3) * 0.09);
    const archH = isInner ? 0.27 : (0.21 + (f % 2) * 0.06);
    const maxW = isInner ? 0.115 : 0.155;
    const steps = 2;

    const baseIdx = positions.length / 3;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const r = 0.015 + t * len;
      // Arching frond with a natural graceful drooping tip at t > 0.72
      const yMid = Math.sin(t * Math.PI * 0.84) * archH - Math.pow(t, 3.0) * 0.055;
      // Subtle 3D V-trough fold: outer pinnae rise slightly above central rachis stem!
      const yEdge = yMid + Math.sin(t * Math.PI) * 0.018;
      const halfW = maxW * (0.28 + 0.72 * Math.sin(Math.pow(t, 0.72) * Math.PI));
      const px = -sin * halfW;
      const pz = cos * halfW;

      // 3 vertices across each frond rib (left pinna, central rachis, right pinna)
      positions.push(cos * r + px, yEdge, sin * r + pz);
      positions.push(cos * r, yMid, sin * r);
      positions.push(cos * r - px, yEdge, sin * r - pz);

      const nxL = (cos * 0.18 - sin * 0.24), nzL = (sin * 0.18 + cos * 0.24);
      const nxR = (cos * 0.18 + sin * 0.24), nzR = (sin * 0.18 - cos * 0.24);
      normals.push(nxL, 0.94, nzL, cos * 0.16, 0.98, sin * 0.16, nxR, 0.94, nzR);

      // Rich botanical base-to-tip lighting gradient (grounded shaded stem -> luminous sunlit frond tip)
      const grad = 0.48 + 0.58 * Math.pow(t, 0.75);
      const tipWarm = t * t * 0.06;
      colors.push(
        grad + tipWarm, grad * 1.02 + tipWarm * 0.6, grad * 0.88,
        grad * 0.92, grad * 0.96, grad * 0.82,
        grad + tipWarm, grad * 1.02 + tipWarm * 0.6, grad * 0.88
      );

      uvs.push(0.0, t, 0.5, t, 1.0, t);
    }

    for (let i = 0; i < steps; i++) {
      const a = baseIdx + i * 3;
      const b = a + 3;
      indices.push(a, b, a + 1, a + 1, b, b + 1);
      indices.push(a + 1, b + 1, a + 2, a + 2, b + 1, b + 2);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

// Fine arching 2-segment curved meadow grass tuft with root-to-tip botanical vertex color shading (21 tris/tuft)!
function createGrassTuftGeo(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const blades = 5;
  const segs = 2;
  for (let b = 0; b < blades; b++) {
    const a = (b / blades) * Math.PI * 2 + (b % 3) * 0.25;
    const c = Math.cos(a), s = Math.sin(a);
    const px = -s, pz = c;
    const h = 0.11 + (b % 5) * 0.025;
    const arch = 0.055 + (b % 3) * 0.028;
    const baseR = 0.012 + (b % 3) * 0.014;
    const baseW = 0.0165;

    const vStart = positions.length / 3;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const r = baseR + arch * Math.pow(t, 1.65);
      const y = h * (t * 1.18 - t * t * 0.30);
      const hw = baseW * (1 - Math.pow(t, 1.15) * 0.90);
      // Dark mossy root base -> vibrant emerald mid-blade -> warm sunlit golden-tipped crest!
      const cr = 0.34 + 0.78 * Math.pow(t, 0.85);
      const cg = 0.40 + 0.72 * Math.pow(t, 0.75);
      const cb = 0.24 + 0.56 * Math.pow(t, 0.95);
      if (i < segs) {
        positions.push(c * r + px * hw, y, s * r + pz * hw);
        positions.push(c * r - px * hw, y, s * r - pz * hw);
        normals.push(0.14 + c * 0.14, 0.96, 0.12 + s * 0.14, 0.14 + c * 0.14, 0.96, 0.12 + s * 0.14);
        colors.push(cr, cg, cb, cr, cg, cb);
      } else {
        positions.push(c * r, y, s * r);
        normals.push(0.14 + c * 0.20, 0.94, 0.12 + s * 0.20);
        colors.push(cr * 1.04, cg * 1.02, cb * 0.94);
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
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  return geo;
}

/**
 * 3D Vertical Botanical Floral Spires (Foxgloves / Wild Lavender / Lupines) — 1 draw call!
 * 3 gently curving stalks crowned with spiraling whorls of tapered tubular bells & shaded basal stems.
 */
function createFloralSpireGeo(): THREE.BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];

  const stalks: Array<[number, number, number, number]> = [
    [0.0,    0.34,  0.0,   1.00],
    [0.048,  0.28,  0.028, 0.84],
    [-0.042, 0.25, -0.032, 0.78],
  ];

  const pushTriPrism = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    rA: number, rB: number,
    cA: [number, number, number], cB: [number, number, number]
  ) => {
    const base = pos.length / 3;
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
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      pos.push(ax + (rx * ca + fx * sa) * rA, ay + (ry * ca + fy * sa) * rA, az + (rz * ca + fz * sa) * rA);
      col.push(cA[0], cA[1], cA[2]);
    }
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      pos.push(bx + (rx * ca + fx * sa) * rB, by + (ry * ca + fy * sa) * rB, bz + (rz * ca + fz * sa) * rB);
      col.push(cB[0], cB[1], cB[2]);
    }
    for (let k = 0; k < 3; k++) {
      const kn = (k + 1) % 3;
      idx.push(base + k, base + 3 + k, base + kn, base + kn, base + 3 + k, base + 3 + kn);
    }
  };

  for (const [tx, ty, tz, sc] of stalks) {
    // Slender shaded stalk
    const segs = 3;
    let px = 0, py = 0, pz = 0;
    for (let i = 1; i <= segs; i++) {
      const t = i / segs;
      const nx = tx * Math.pow(t, 1.3);
      const ny = ty * t;
      const nz = tz * Math.pow(t, 1.3);
      pushTriPrism(
        px, py, pz, nx, ny, nz,
        0.008 * sc * (1 - (t - 0.25) * 0.4),
        0.0045 * sc * (1 - t * 0.4),
        [0.14, 0.20, 0.14],
        [0.24, 0.30, 0.24]
      );
      px = nx; py = ny; pz = nz;
    }

    // Spiraling floral raceme bells from 38% to 98% up the stalk (pure bright vertex color -> tinted by instanceColor!)
    const bells = 5;
    for (let b = 0; b < bells; b++) {
      const u = 0.36 + (b / (bells - 1)) * 0.62;
      const ang = b * 2.39996 + tx * 20;
      const cx = tx * Math.pow(u, 1.3);
      const cy = ty * u;
      const cz = tz * Math.pow(u, 1.3);
      const taper = 1.0 - Math.pow((u - 0.36) / 0.64, 1.35) * 0.58;
      const bellLen = 0.040 * sc * taper;
      const bellR = 0.017 * sc * taper;
      const ox = Math.cos(ang), oz = Math.sin(ang);
      const ex = cx + ox * bellLen;
      const ey = cy - 0.006 * sc + (u > 0.85 ? 0.012 * sc : 0);
      const ez = cz + oz * bellLen;
      const tint = 0.78 + 0.26 * u;
      pushTriPrism(cx, cy, cz, ex, ey, ez, bellR * 0.38, bellR, [tint * 0.72, tint * 0.72, tint * 0.74], [tint, tint, tint]);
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
 * Riverbank Sedge Reeds & Velvet Cattails — 1 single draw call with emerald blades & chestnut cattail heads!
 */
function createRiverReedGeo(): THREE.BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];

  // 9 gracefully arching dark-emerald sedge blades
  const blades = 9;
  const segs = 4;
  for (let b = 0; b < blades; b++) {
    const a = (b / blades) * Math.PI * 2 + (b % 3) * 0.22;
    const c = Math.cos(a), s = Math.sin(a);
    const px = -s, pz = c;
    const h = 0.32 + (b % 4) * 0.075;
    const arch = 0.14 + (b % 3) * 0.065;
    const baseR = 0.02 + (b % 2) * 0.025;
    const baseW = 0.016;

    for (const flip of [false, true]) {
      const vStart = pos.length / 3;
      const shade = flip ? 0.86 : 1.0;
      for (let i = 0; i <= segs; i++) {
        const t = i / segs;
        const r = baseR + arch * Math.pow(t, 1.85);
        const y = h * (t * 1.15 - t * t * 0.28);
        const hw = baseW * (1 - t * 0.90);
        const cr = (0.10 + 0.24 * t) * shade;
        const cg = (0.18 + 0.34 * t) * shade;
        const cb = (0.06 + 0.10 * t) * shade;
        if (i < segs) {
          pos.push(c * r + px * hw, y, s * r + pz * hw);
          pos.push(c * r - px * hw, y, s * r - pz * hw);
          col.push(cr, cg, cb, cr, cg, cb);
        } else {
          pos.push(c * r, y, s * r);
          col.push(cr * 1.08, cg * 1.05, cb);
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

  // 2 tall upright reed stalks crowned with velvety dark-chestnut cattail seed heads
  const cattails: Array<[number, number, number, number, number]> = [
    [0.018, 0.015, 0.50, 0.03, 0.02],
    [-0.026, -0.018, 0.42, -0.025, -0.015],
  ];
  const pushTube = (
    x0: number, y0: number, z0: number,
    x1: number, y1: number, z1: number,
    r0: number, r1: number, sides: number,
    c0: [number, number, number], c1: [number, number, number]
  ) => {
    const base = pos.length / 3;
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      pos.push(x0 + Math.cos(a) * r0, y0, z0 + Math.sin(a) * r0);
      col.push(c0[0], c0[1], c0[2]);
    }
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      pos.push(x1 + Math.cos(a) * r1, y1, z1 + Math.sin(a) * r1);
      col.push(c1[0], c1[1], c1[2]);
    }
    for (let k = 0; k < sides; k++) {
      const kn = (k + 1) % sides;
      idx.push(base + k, base + sides + k, base + kn, base + kn, base + sides + k, base + sides + kn);
    }
  };

  for (const [ox, oz, h, leanX, leanZ] of cattails) {
    // Slender stalk
    pushTube(ox, 0, oz, ox + leanX * 0.72, h * 0.72, oz + leanZ * 0.72, 0.007, 0.005, 5, [0.10, 0.17, 0.07], [0.22, 0.30, 0.12]);
    // Velvety chestnut-brown cattail head (bulging cylinder tapered at both ends)
    const cx0 = ox + leanX * 0.72, cy0 = h * 0.72, cz0 = oz + leanZ * 0.72;
    const cx1 = ox + leanX * 0.76, cy1 = h * 0.75, cz1 = oz + leanZ * 0.76;
    const cx2 = ox + leanX * 0.90, cy2 = h * 0.90, cz2 = oz + leanZ * 0.90;
    const cx3 = ox + leanX * 0.94, cy3 = h * 0.94, cz3 = oz + leanZ * 0.94;
    const cDark: [number, number, number] = [0.16, 0.075, 0.032];
    const cRich: [number, number, number] = [0.28, 0.135, 0.055];
    pushTube(cx0, cy0, cz0, cx1, cy1, cz1, 0.006, 0.017, 6, cDark, cRich);
    pushTube(cx1, cy1, cz1, cx2, cy2, cz2, 0.017, 0.016, 6, cRich, cRich);
    pushTube(cx2, cy2, cz2, cx3, cy3, cz3, 0.016, 0.003, 6, cRich, cDark);
    // Thin dry spike above cattail
    pushTube(cx3, cy3, cz3, ox + leanX * 1.05, h * 1.06, oz + leanZ * 1.05, 0.003, 0.001, 4, [0.34, 0.28, 0.16], [0.42, 0.36, 0.22]);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Woodland Mushroom / Toadstool 3-Cap Cluster — charming forest-floor botanical detail (1 draw call)!
 */
function createMushroomClusterGeo(): THREE.BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];

  // [x, z, height, capR, leanX, leanZ, capRGB]
  const caps: Array<[number, number, number, number, number, number, [number, number, number]]> = [
    [0.0,    0.0,   0.088, 0.044,  0.010,  0.005, [0.68, 0.18, 0.10]],
    [0.048,  0.025, 0.062, 0.032,  0.014, -0.008, [0.76, 0.34, 0.14]],
    [-0.038, 0.030, 0.048, 0.024, -0.012,  0.010, [0.78, 0.62, 0.38]],
  ];

  const sides = 7;
  for (const [mx, mz, h, capR, lx, lz, capCol] of caps) {
    // Ivory stalk
    const sBase = pos.length / 3;
    const rBot = capR * 0.34, rTop = capR * 0.22;
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      pos.push(mx + Math.cos(a) * rBot, 0, mz + Math.sin(a) * rBot);
      col.push(0.58, 0.54, 0.44);
    }
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      pos.push(mx + lx + Math.cos(a) * rTop, h * 0.84, mz + lz + Math.sin(a) * rTop);
      col.push(0.86, 0.82, 0.70);
    }
    for (let k = 0; k < sides; k++) {
      const kn = (k + 1) % sides;
      idx.push(sBase + k, sBase + sides + k, sBase + kn, sBase + kn, sBase + sides + k, sBase + sides + kn);
    }

    // Domed mushroom cap (apex + mid ring + rim + underside gill ring)
    const cx = mx + lx, cy = h * 0.82, cz = mz + lz;
    const apex = pos.length / 3;
    pos.push(cx, cy + capR * 0.68, cz);
    col.push(capCol[0] * 1.15, capCol[1] * 1.12, capCol[2] * 1.08);
    const midStart = pos.length / 3;
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      pos.push(cx + Math.cos(a) * capR * 0.68, cy + capR * 0.42, cz + Math.sin(a) * capR * 0.68);
      col.push(capCol[0], capCol[1], capCol[2]);
    }
    const rimStart = pos.length / 3;
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      pos.push(cx + Math.cos(a) * capR, cy + capR * 0.04, cz + Math.sin(a) * capR);
      col.push(capCol[0] * 0.78, capCol[1] * 0.78, capCol[2] * 0.76);
    }
    const gillCenter = pos.length / 3;
    pos.push(cx, cy + capR * 0.02, cz);
    col.push(0.55, 0.48, 0.36);

    for (let k = 0; k < sides; k++) {
      const kn = (k + 1) % sides;
      // Top dome (CCW from +Y)
      idx.push(apex, midStart + kn, midStart + k);
      idx.push(midStart + k, midStart + kn, rimStart + k, midStart + kn, rimStart + kn, rimStart + k);
      // Underside gills
      idx.push(gillCenter, rimStart + k, rimStart + kn);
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
 * Real 3D botanical wildflower spray geometry:
 * - Returns TWO matched geometries sharing the exact same bouquet origin (rooted at y = 0):
 *   1. stemGeo: 3 slender gently curving 3D stems + tiny basal leaves (rooted in the ground/moss!)
 *   2. blossomGeo: 3 detailed cupped 6-petal 3D flower heads at each stem tip, with curved tapered
 *      petals, raised stamen/disc centers, smooth sunlit normals & vertex colors (center vs petals)
 *      so specular highlights genuinely reflect off each petal up close!
 */
function createBotanicalFlowerGeos(): { stemGeo: THREE.BufferGeometry; blossomGeo: THREE.BufferGeometry } {
  const sPos: number[] = [];
  const sIdx: number[] = [];

  const bPos: number[] = [];
  const bNor: number[] = [];
  const bCol: number[] = [];
  const bIdx: number[] = [];

  // 3 organic stems per spray: [tipX, tipY, tipZ, blossomScale, tiltX, tiltZ]
  const stalks: Array<[number, number, number, number, number, number]> = [
    [0.0,    0.26, 0.0,    1.00,  0.12, -0.08],
    [0.055,  0.22, 0.032,  0.86, -0.22,  0.25],
    [-0.048, 0.21, -0.036, 0.82,  0.24, -0.22],
  ];

  // Build slender 3-sided curved stems (2 segs) + 3 small basal leaflets
  for (const [tx, ty, tz] of stalks) {
    const segs = 2;
    const rBot = 0.008;
    const rTop = 0.0045;
    const ringBase = sPos.length / 3;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const cx = tx * Math.pow(t, 1.35);
      const cy = ty * t;
      const cz = tz * Math.pow(t, 1.35);
      const r = rBot * (1 - t) + rTop * t;
      for (let k = 0; k < 3; k++) {
        const a = (k / 3) * Math.PI * 2;
        sPos.push(cx + Math.cos(a) * r, cy, cz + Math.sin(a) * r);
      }
    }
    for (let i = 0; i < segs; i++) {
      const a0 = ringBase + i * 3;
      const b0 = a0 + 3;
      for (let k = 0; k < 3; k++) {
        const kn = (k + 1) % 3;
        sIdx.push(a0 + k, b0 + k, a0 + kn);
        sIdx.push(a0 + kn, b0 + k, b0 + kn);
      }
    }
  }
  // 3 small pointed green basal leaves around stem base
  for (let l = 0; l < 3; l++) {
    const a = (l / 3) * Math.PI * 2 + 0.5;
    const c = Math.cos(a), s = Math.sin(a);
    const lb = sPos.length / 3;
    sPos.push(0, 0.02, 0);
    sPos.push(c * 0.045 - s * 0.018, 0.065, s * 0.045 + c * 0.018);
    sPos.push(c * 0.045 + s * 0.018, 0.065, s * 0.045 - c * 0.018);
    sPos.push(c * 0.095, 0.075, s * 0.095);
    sIdx.push(lb, lb + 1, lb + 3, lb, lb + 3, lb + 2);
  }

  // Build cupped 6-petal 3D blossom with raised golden/dark center at each stalk tip
  const rotM = new THREE.Matrix4();
  const euler = new THREE.Euler();
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();

  for (const [tx, ty, tz, bSc, tiltX, tiltZ] of stalks) {
    euler.set(tiltX, tx * 14 + tz * 9, tiltZ);
    rotM.makeRotationFromEuler(euler);

    const pushVert = (lx: number, ly: number, lz: number, nx: number, ny: number, nz: number, cr: number, cg: number, cb: number) => {
      v.set(lx * bSc, ly * bSc, lz * bSc).applyMatrix4(rotM);
      n.set(nx, ny, nz).transformDirection(rotM).normalize();
      bPos.push(v.x + tx, v.y + ty, v.z + tz);
      bNor.push(n.x, n.y, n.z);
      bCol.push(cr, cg, cb);
    };

    // 1. Raised domed pollen center disc (OUTWARD/UPWARD +Y winding!)
    const cBase = bPos.length / 3;
    const cRad = 0.024;
    const cH = 0.016;
    const cSegs = 5;
    pushVert(0, cH, 0, 0, 1, 0, 0.96, 0.72, 0.14);
    for (let k = 0; k < cSegs; k++) {
      const a = (k / cSegs) * Math.PI * 2;
      pushVert(Math.cos(a) * cRad, 0.002, Math.sin(a) * cRad, Math.cos(a) * 0.45, 0.88, Math.sin(a) * 0.45, 0.78, 0.56, 0.12);
    }
    for (let k = 0; k < cSegs; k++) {
      bIdx.push(cBase, cBase + 1 + ((k + 1) % cSegs), cBase + 1 + k);
    }

    // 2. Six crisp cupped teardrop petals (2 tris/petal, DoubleSide -> 51 tris/spray, -68% flower tris!)
    const petals = 6;
    const pLen = 0.054;
    const pMaxW = 0.031;
    for (let p = 0; p < petals; p++) {
      const a = (p / petals) * Math.PI * 2;
      const cos = Math.cos(a), sin = Math.sin(a);
      const px = -sin, pz = cos;

      const r0 = cRad * 0.60;
      const rMid = r0 + pLen * 0.58;
      const rTip = r0 + pLen;

      const pBase = bPos.length / 3;
      pushVert(cos * r0, 0.001, sin * r0, cos * 0.12, 0.99, sin * 0.12, 0.84, 0.84, 0.82);
      pushVert(cos * rMid + px * pMaxW, 0.022, sin * rMid + pz * pMaxW, cos * 0.22 - px * 0.20, 0.94, sin * 0.22 - pz * 0.20, 1.0, 1.0, 0.98);
      pushVert(cos * rMid - px * pMaxW, 0.022, sin * rMid - pz * pMaxW, cos * 0.22 + px * 0.20, 0.94, sin * 0.22 + pz * 0.20, 1.0, 1.0, 0.98);
      pushVert(cos * rTip, 0.019, sin * rTip, cos * 0.38, 0.92, sin * 0.38, 1.0, 1.0, 1.0);

      bIdx.push(pBase, pBase + 1, pBase + 2);
      bIdx.push(pBase + 1, pBase + 3, pBase + 2);
    }
  }

  const stemGeo = new THREE.BufferGeometry();
  stemGeo.setAttribute('position', new THREE.Float32BufferAttribute(sPos, 3));
  stemGeo.setIndex(sIdx);
  stemGeo.computeVertexNormals();

  const blossomGeo = new THREE.BufferGeometry();
  blossomGeo.setAttribute('position', new THREE.Float32BufferAttribute(bPos, 3));
  blossomGeo.setAttribute('normal', new THREE.Float32BufferAttribute(bNor, 3));
  blossomGeo.setAttribute('color', new THREE.Float32BufferAttribute(bCol, 3));
  blossomGeo.setIndex(bIdx);

  return { stemGeo, blossomGeo };
}

export function buildVegetation(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  variant: SceneVariant = 'classic'
): void {
  const isModern = variant === 'modern';
  const isTrain = variant === 'train';
  const useVolumetricTrees = isModern || isTrain;
  const rng = mulberry32(90210);
  const dummy = new THREE.Object3D();

  // =========================================================================
  // 1. FEATHERY LAYERED CONIFERS (Spruce/Pine matched to exact skyline!)
  // =========================================================================
  // [x, z, height, radius, hueShift, lightness]
  // Hero forest skyline peaks (iter17 optimal IoU 0.767, dxPx=0.0, dyPx=0.0!)
  const rawConiferSpecs: Array<[number, number, number, number, number, number]> = [
    [-4.95, -5.65, 3.55, 1.10, 0.00, 0.24],
    [-5.85, -4.75, 2.95, 1.02, 0.03, 0.23],
    [-6.55, -3.45, 2.85, 0.98, -0.01, 0.22],
    [-7.35, -2.05, 3.05, 0.96, 0.02, 0.22],
    [-7.65, -0.65, 2.55, 0.92, 0.04, 0.22],
    [-7.55, 0.85, 2.25, 0.88, 0.02, 0.23],
    [-4.35, -4.55, 2.68, 0.92, 0.02, 0.21],
    [-5.25, -3.15, 2.65, 0.94, 0.05, 0.25],
    [-2.55, -6.55, 2.88, 0.98, 0.01, 0.22],
    [-1.65, -6.45, 3.22, 1.02, 0.00, 0.23],
    [-0.75, -6.15, 2.85, 0.96, 0.02, 0.22],
    [0.05, -5.95, 2.52, 0.88, 0.03, 0.21],
    [-0.55, -4.65, 2.55, 0.94, 0.06, 0.26],
    [-1.45, -5.15, 2.48, 0.88, 0.01, 0.20],
    [-3.65, -5.25, 2.62, 0.90, -0.01, 0.19],
    [-6.05, -1.65, 2.35, 0.86, 0.02, 0.20],
    [-5.55, 2.15, 2.35, 0.98, 0.06, 0.27],
    [-6.85, 1.55, 2.00, 0.88, 0.03, 0.23],
    [-4.95, 3.25, 1.48, 0.72, -0.02, 0.27],
  ];
  const trainConiferExtras: Array<[number, number, number, number, number, number]> = [
    // Dense skyline & inner-horseshoe alpine spruce forest cleanly tucked between unified track coils!
    [-4.85, -6.05, 4.15, 1.12, 0.00, 0.20],
    [-5.85, -5.25, 3.70, 1.04, 0.02, 0.19],
    [-6.95, -3.55, 3.40, 1.00, -0.01, 0.19],
    [-7.35, -2.35, 3.15, 0.94, 0.01, 0.19],
    [-6.78,  0.65, 2.65, 0.90, 0.02, 0.20],
    [-6.62,  2.15, 2.55, 0.90, 0.02, 0.20],
    [-3.85, -1.85, 3.05, 0.94, 0.01, 0.19],
    [-4.55, -0.55, 2.65, 0.84, 0.02, 0.20],
    // Back-center evergreen screen behind the viaduct & locomotive smoke (tucked between Leg 5 and Leg 2!)
    [-2.55, -5.78, 3.45, 1.02, 0.01, 0.20],
    [-1.45, -5.65, 3.55, 1.04, 0.00, 0.19],
    [-0.45, -5.52, 3.15, 0.96, 0.02, 0.20],
    [-2.45, -3.55, 2.85, 0.90, 0.01, 0.19],
    // Tall dark alpine spruce hugging the mountain's left shoulder beside the viaduct bend!
    [ 4.48, -1.25, 3.35, 0.68, -0.01, 0.16],
  ];
  const coniferSpecs: Array<[number, number, number, number, number, number]> = isTrain
    ? [
        ...rawConiferSpecs.filter(([tx, tz]) => !isNearTrainTrack2D(tx, tz, 0.78) && !isInsideTrainMountain2D(tx, tz, 2.3)),
        ...trainConiferExtras.filter(([tx, tz]) => !isNearTrainTrack2D(tx, tz, 0.72)),
      ]
    : rawConiferSpecs;

  const pineGeo = track(useVolumetricTrees ? createModernPineWhorlGeo() : createPineWhorlGeo());
  const pineMat = applyWindSway(
    track(new THREE.MeshLambertMaterial({
      color: 0xffffff,
      map: textures.spruceWhorl,
      alphaTest: useVolumetricTrees ? 0.28 : 0.3,
      alphaToCoverage: true,
      side: THREE.FrontSide,
    })),
    { amplitude: 0.085, flutter: 0.9, canopyMode: true, translucency: useVolumetricTrees ? 0.24 : 0.12, pushScale: 0.85, crownPivot: 'ring' }
  );

  // Inner plush evergreen core cone inside each spruce (classic diorama only; modern/train use real volumetric double-faced boughs!)
  const coreGeo = !useVolumetricTrees ? track(new THREE.ConeGeometry(0.42, 0.86, 7)) : null;
  if (coreGeo) coreGeo.translate(0, 0.50, 0);
  const coreMat = !useVolumetricTrees
    ? applyWindSway(
        track(new THREE.MeshLambertMaterial({
          color: 0x203014,
        })),
        { amplitude: 0.075, flutter: 0.65, anchorY: 0.0, heightSpan: 0.90, pushScale: 0.0 }
      )
    : null;
  const coreList: Array<THREE.Matrix4> = [];

  const trunkGeo = track(useVolumetricTrees ? createModernTrunkGeo() : new THREE.CylinderGeometry(0.05, 0.12, 1.0, 6));
  if (!useVolumetricTrees) trunkGeo.translate(0, 0.5, 0);
  const trunkMat = applyWindSway(
    track(
      useVolumetricTrees
        ? new THREE.MeshLambertMaterial({
            color: 0x6f553f,
            map: textures.woodColor,
          })
        : new THREE.MeshLambertMaterial({
            color: 0x423121,
          })
    ),
    { amplitude: 0.048, flutter: 0.55, anchorY: 0.0, heightSpan: 1.0, pushScale: 0.0 }
  );

  const pineList: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  const trunkList: Array<THREE.Matrix4> = [];

  if (useVolumetricTrees) {
    const mRng = mulberry32(48271);
    for (const [tx, tz, h, r, hueShift, light] of coniferSpecs) {
      const ty = getTerrainHeight(tx, tz) - 0.08;
      const leanX = (mRng() - 0.5) * 0.045;
      const leanZ = (mRng() - 0.5) * 0.045;

      // Real tapered furrowed conifer trunk reaching 93% of tree height (visible naturally between lower boughs)
      dummy.position.set(tx, ty, tz);
      dummy.rotation.set(leanX, mRng() * Math.PI * 2, leanZ);
      dummy.scale.set(r * 0.82, h * 0.93, r * 0.82);
      dummy.updateMatrix();
      trunkList.push(dummy.matrix.clone());

      // Dense, organic volumetric spruce boughs — zero primitive filler cone!
      const isBlueSpruce = hueShift >= 0.045;
      const baseHue = isBlueSpruce ? 0.34 : 0.255 + hueShift * 0.45;
      const baseSat = isBlueSpruce ? 0.27 : 0.34;
      const tiers = Math.max(22, Math.round(h * 10.6));

      for (let t = 0; t < tiers; t++) {
        const u = t / (tiers - 1);
        // Slightly denser spacing near the upper spire so crown tips blend seamlessly
        const f = Math.pow(u, 0.94);
        const tierY = ty + h * (0.12 + f * 0.84);
        // Natural conifer silhouette: lush wide skirt at base, smooth organic taper to feathery tip
        const env = Math.pow(1.0 - f * 0.87, 0.92);
        const tierR = r * env * (0.86 + mRng() * 0.28);
        // Generous vertical drape so adjacent bough tiers overlap tightly from eye level too
        const tierH = (h / tiers) * (4.1 + f * 1.6) * (0.88 + mRng() * 0.24);

        const swayX = Math.sin(f * Math.PI * 1.1) * 0.022 * r + (mRng() - 0.5) * 0.04;
        const swayZ = (Math.cos(f * Math.PI * 0.85) - 1) * 0.016 * r + (mRng() - 0.5) * 0.04;
        dummy.position.set(tx + swayX, tierY, tz + swayZ);
        // Golden-angle spiral rotation (~2.399 rad) breaks any aligned vertical seam between whorls
        dummy.rotation.set(
          leanX + (mRng() - 0.5) * 0.22,
          t * 2.39996 + mRng() * 0.45,
          leanZ + (mRng() - 0.5) * 0.22
        );
        dummy.scale.set(tierR * 1.56, tierH, tierR * 1.56);
        dummy.updateMatrix();

        const col = new THREE.Color().setHSL(
          baseHue - f * 0.022 + (mRng() - 0.5) * 0.018,
          baseSat + mRng() * 0.09,
          light * (0.42 + f * f * 0.62) + (mRng() - 0.5) * 0.028
        );
        pineList.push({ mat: dummy.matrix.clone(), col });
      }

      // Feathery apical leader spire: 4 tightly nested steep bough tufts capping the very tip cleanly
      for (let s = 0; s < 4; s++) {
        const sf = s / 3;
        const tipY = ty + h * (0.89 + sf * 0.095);
        const tipR = r * (0.24 - sf * 0.145);
        const tipH = h * (0.17 - sf * 0.055);
        dummy.position.set(tx, tipY, tz);
        dummy.rotation.set(
          leanX + (mRng() - 0.5) * 0.12,
          s * 1.57 + mRng() * 0.4,
          leanZ + (mRng() - 0.5) * 0.12
        );
        dummy.scale.set(tipR * 1.48, tipH, tipR * 1.48);
        dummy.updateMatrix();
        const col = new THREE.Color().setHSL(
          baseHue - 0.02 + (mRng() - 0.5) * 0.015,
          baseSat + 0.05,
          light * (0.86 + sf * 0.18)
        );
        pineList.push({ mat: dummy.matrix.clone(), col });
      }
    }
  } else {
    for (const [tx, tz, h, r, hueShift, light] of coniferSpecs) {
      const ty = getTerrainHeight(tx, tz) - 0.08;
      dummy.position.set(tx, ty, tz);
      dummy.rotation.set((rng() - 0.5) * 0.05, rng() * Math.PI * 2, (rng() - 0.5) * 0.05);
      dummy.scale.set(r * 0.72, h * 0.78, r * 0.72);
      dummy.updateMatrix();
      trunkList.push(dummy.matrix.clone());

      dummy.scale.set(r * 1.15, h * 0.96, r * 1.15);
      dummy.updateMatrix();
      coreList.push(dummy.matrix.clone());

      // Dense feathered needle whorls (12-18 overlapping layers per tree!)
      const tiers = Math.max(14, Math.round(h * WHORL_PARAMS.tiersPerUnitHeight));
      for (let t = 0; t < tiers; t++) {
        const f = t / (tiers - 1);
        const tierY = ty + h * (0.14 + f * 0.84);
        // Uneven tier width and a random lean break the regular stacked look.
        const tierR = r * (1.0 - f * 0.85) * (0.8 + rng() * 0.4);
        const tierH = (h / tiers) * 3.0 * (0.85 + rng() * 0.3);

        dummy.position.set(tx + (rng() - 0.5) * 0.05, tierY, tz + (rng() - 0.5) * 0.05);
        dummy.rotation.set((rng() - 0.5) * 0.3, t * 1.4 + rng() * 0.7, (rng() - 0.5) * 0.3);
        dummy.scale.set(tierR * 1.65, tierH, tierR * 1.65);
        dummy.updateMatrix();

        // Distinct species palette: cool blue-spruce vs deep dark pine with strong shadow depth (P10 ~ 20!)
        const isBlueSpruce = hueShift >= 0.045;
        const baseHue = isBlueSpruce ? 0.34 : 0.25 + hueShift * 0.5;
        const baseSat = isBlueSpruce ? 0.26 : 0.32;
        const col = new THREE.Color().setHSL(
          baseHue - f * 0.025 + (rng() - 0.5) * 0.02,
          baseSat + rng() * 0.10,
          light * (0.28 + f * f * 0.68) + (rng() - 0.5) * 0.03
        );
        pineList.push({ mat: dummy.matrix.clone(), col });
      }
    }
  }

  // =========================================================================
  // 2. FEATHERY DECIDUOUS TREES (Crossed leaf-cluster alpha sprigs!)
  // =========================================================================
  // [x, z, trunkH, crownR, crownH, hue, light, airy, baseYOverride?]
  const rawDecSpecs: Array<[number, number, number, number, number, number, number, boolean, number?]> = [
    [-3.55, -6.15, 1.15, 1.18, 1.75, 0.22, 0.31, false],
    [0.88, -5.85, 1.48, 0.75, 1.55, 0.22, 0.34, true],
    [-2.45, -4.65, 0.95, 0.95, 1.42, 0.22, 0.31, false],
    [-5.95, -2.55, 0.82, 0.98, 1.48, 0.23, 0.33, false],
    [-6.65, -0.35, 0.75, 0.92, 1.32, 0.22, 0.34, false],
    [-5.95, 0.45, 0.62, 0.75, 1.02, 0.24, 0.30, false],
    [-4.35, -3.55, 0.82, 0.82, 1.15, 0.25, 0.26, false],
    [-1.15, -4.25, 0.78, 0.82, 1.15, 0.22, 0.30, false],
    [-0.15, -4.95, 0.75, 0.74, 1.08, 0.23, 0.29, false],
  ];
  const decSpecs: Array<[number, number, number, number, number, number, number, boolean, number?]> = isTrain
    ? [
        ...rawDecSpecs.filter(([tx, tz]) => !isNearTrainTrack2D(tx, tz, 0.85) && !isInsideTrainMountain2D(tx, tz, 2.3)),
        // Broadleaf tree crowning the mountain summit ridge (u=0.80, v=0.16 in reference!)
        [ 6.18, -1.18, 0.62, 0.82, 1.18, 0.22, 0.31, false, 3.60],
        // Tall leafy tree standing on the rocky promontory cleanly right of the tunnel portal & rails!
        [ 8.32,  0.42, 1.52, 0.84, 1.24, 0.22, 0.30, false, 1.48],
        // Warm olive broadleaf trees tucked cleanly inside the forest clearings between unified track coils!
        [-6.68,  1.15, 1.45, 0.94, 1.36, 0.22, 0.31, false],
        [-6.25, -1.48, 1.55, 0.88, 1.32, 0.22, 0.30, false],
        [ 0.40, -5.45, 1.55, 0.82, 1.38, 0.22, 0.32, true],
        [-1.35, -3.55, 1.25, 0.95, 1.35, 0.22, 0.29, false],
      ]
    : rawDecSpecs;
  if (isModern) {
    // Leafy framing tree standing on the crag shoulder cleanly outside the rocket's right spiral staircase
    decSpecs.push([8.62, 0.35, 1.38, 0.94, 1.54, 0.22, 0.28, true]);
  }

  const leafSprigGeo = track(createCrossedLeafGeo(0.42));
  const leafSprigMat = applyWindSway(
    track(new THREE.MeshLambertMaterial({
      color: 0xffffff,
      map: textures.leafCluster,
      alphaTest: 0.32,
      alphaToCoverage: true,
      side: THREE.FrontSide,
    })),
    { amplitude: 0.072, flutter: 1.35, canopyMode: true, translucency: 0.18, crownPivot: 'ground' }
  );

  const foliageSprigs: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];

  for (const [tx, tz, trunkH, crownR, crownH, hue, light, airy, baseYOverride] of decSpecs) {
    const ty = baseYOverride !== undefined ? baseYOverride : (getTerrainHeight(tx, tz) - 0.08);
    dummy.position.set(tx, ty, tz);
    dummy.rotation.set((rng() - 0.5) * 0.08, rng() * Math.PI * 2, (rng() - 0.5) * 0.08);
    dummy.scale.set(airy ? 0.55 : 0.9, trunkH + crownH * 0.45, airy ? 0.55 : 0.9);
    dummy.updateMatrix();
    trunkList.push(dummy.matrix.clone());

    for (let b = 0; b < 3; b++) {
      const ba = (b / 3) * Math.PI * 2 + rng() * 0.8;
      dummy.position.set(tx, ty + trunkH * 0.72, tz);
      dummy.rotation.set(Math.cos(ba) * 0.42, ba, Math.sin(ba) * 0.42);
      dummy.scale.set(0.42, crownH * 0.5, 0.42);
      dummy.updateMatrix();
      trunkList.push(dummy.matrix.clone());
    }

    const puffs = airy ? 72 : 92;
    for (let i = 0; i < puffs; i++) {
      const u = rng();
      const theta = rng() * Math.PI * 2;
      const phi = Math.acos(2 * rng() - 1);
      const radFrac = airy ? (0.28 + Math.pow(u, 0.55) * 0.76) : (0.20 + Math.pow(u, 0.5) * 0.85);
      const px = tx + Math.sin(phi) * Math.cos(theta) * crownR * radFrac;
      const py = ty + trunkH + crownH * 0.44 + Math.cos(phi) * crownH * 0.56 * radFrac;
      const pz = tz + Math.sin(phi) * Math.sin(theta) * crownR * radFrac;

      const sc = (airy ? 0.68 : 0.86) + rng() * 0.62;
      dummy.position.set(px, py, pz);
      dummy.rotation.set((rng() - 0.5) * 0.8, rng() * Math.PI * 2, (rng() - 0.5) * 0.8);
      dummy.scale.set(sc, sc * (0.85 + rng() * 0.3), sc);
      dummy.updateMatrix();

      // Deep shaded interior + left side vs warm golden-olive sunlit upper-right crown (reduces +20 green bias!)
      const heightShade = Math.max(0, Math.min(1, (py - (ty + trunkH)) / crownH));
      const sunSide = Math.max(0, Math.min(1, ((px - tx) / crownR) * 0.5 + 0.5));
      const ao = 0.22 + Math.pow(heightShade, 1.4) * 0.52 + Math.pow(sunSide, 1.3) * 0.36;
      const col = new THREE.Color().setHSL(
        hue - 0.015 - heightShade * 0.025 + (rng() - 0.5) * 0.025,
        0.38 + rng() * 0.14,
        light * ao + (rng() - 0.5) * 0.03
      );
      foliageSprigs.push({ mat: dummy.matrix.clone(), col });
    }
  }

  // =========================================================================
  // 3. LUSH GROUND SHRUBS & MOSS (added to the SAME foliageSprigs InstancedMesh -> 0 extra draw calls!)
  // =========================================================================
  function isClearGround(x: number, z: number, allowNearPath = false): boolean {
    const maxR = getIslandRadiusAtAngle(Math.atan2(z, x)) - 0.18;
    if (Math.hypot(x, z) > maxR) return false;
    const riv = getRiverSample(x, z);
    if (riv.dist < riv.halfWidth * 1.08 || riv.inEddy > 0.06) return false;
    if (Math.hypot(x - LAYOUT.eddy.x, z - LAYOUT.eddy.z) < 1.08) return false;
    if (insideFootprint(x, z, LAYOUT.bridge, 2.05, 0.78)) return false;
    if (isModern) {
      if (insideFootprint(x, z, LAYOUT.modernBuilding, 2.85, 2.62)) return false;
      if (insideFootprint(x, z, LAYOUT.rocket, 1.85, 1.85)) return false;
      // Keep the rocket's curved fieldstone entry stairway & bottom landing pad cleanly free of shrubs, ferns & flowers!
      if (x > 4.90 && x < 6.45 && z > 1.05 && z < 3.55) return false;
      if (distanceToPolyline(x, z, MODERN_BROOK).dist < 0.46) return false;
    } else if (isTrain) {
      if (isInsideTrainMountain2D(x, z, 2.35)) return false;
      if (distanceToPolyline(x, z, MODERN_BROOK).dist < 0.46) return false;
    } else {
      if (insideFootprint(x, z, LAYOUT.mainHouse, 1.2, 0.88)) return false;
      if (insideFootprint(x, z, LAYOUT.cottage, 0.95, 0.75)) return false;
      if (insideFootprint(x, z, LAYOUT.mill, 1.5, 0.8)) return false;
      if (Math.hypot(x - MILL_POND.x, z - MILL_POND.z) < MILL_POND.r * 0.96) return false;
      if (distanceToPolyline(x, z, TAILRACE).dist < 0.42) return false;
      if (distanceToPolyline(x, z, HEADRACE).dist < 0.46) return false;
      if (Math.hypot(x + 2.6, z - 0.3) < 0.62) return false; // keep rocking-chair doorstep clear of clipping ferns!
    }
    // Keep tall shrubs, ferns & tall wildflowers out of the sheep pastures so sheep stand cleanly on short grass!
    if (Math.hypot(x - 3.7, z - 5.3) < 0.82) return false;
    if (Math.hypot(x - 6.2, z - 2.4) < 0.96) return false;
    if (Math.hypot(x - 0.65, z + 5.6) < 0.64) return false;
    if (Math.hypot(x + 0.45, z + 3.5) < 0.64) return false;
    if (!isModern && !isTrain && insideFootprint(x, z, LAYOUT.castle, 1.75, 1.65)) return false;
    if (!allowNearPath && getPathMask(x, z) > 0.45) return false;
    return true;
  }

  for (let i = 0; i < 2150; i++) {
    const a = rng() * Math.PI * 2;
    const r = Math.sqrt(rng()) * 8.46;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (!isClearGround(x, z, false)) continue;
    const y = getTerrainHeight(x, z);
    const sc = 0.34 + rng() * 0.56;
    dummy.position.set(x, y + sc * 0.10, z);
    dummy.rotation.set((rng() - 0.5) * 0.45, rng() * Math.PI * 2, (rng() - 0.5) * 0.45);
    dummy.scale.set(sc * (0.95 + rng() * 0.4), sc * (0.58 + rng() * 0.34), sc * (0.95 + rng() * 0.4));
    dummy.updateMatrix();

    // Rich dark crevices + sunlit warm golden-olive moss crests carpeting ALL meadows & garden borders!
    const isFront = z > 1.5 ? 1 : 0;
    const isFrontLeft = x < -0.5 && z > 1.2 ? 1 : 0;
    const isForestShade = x < -2.0 && z < 1.2 ? 1 : 0;
    const isCastleHill = x > 4.2 && z < 0.8 ? 1 : 0;
    const patchAO = 0.50 + 0.50 * Math.sin(x * 1.15 + z * 0.85) * Math.cos(x * 0.75 - z * 1.25);
    const col = new THREE.Color().setHSL(
      0.190 + rng() * 0.058 - isFront * 0.012,
      0.48 + rng() * 0.18,
      (0.050 + rng() * 0.105 + isFront * 0.026) * (0.58 + patchAO * 0.58) * (isForestShade ? 0.56 : isCastleHill ? 0.56 : isFrontLeft ? 0.84 : 1.0)
    );
    foliageSprigs.push({ mat: dummy.matrix.clone(), col });
  }

  // Extra lush velvety moss cushions covering the castle hill flanks!
  for (let i = 0; i < 95; i++) {
    const a = rng() * Math.PI * 2;
    const d = 1.15 + rng() * 2.1;
    const x = LAYOUT.crag.x + Math.cos(a) * d * 1.3;
    const z = LAYOUT.crag.z + Math.sin(a) * d * 1.3;
    if (Math.hypot(x, z) > 8.1) continue;
    const riv = getRiverSample(x, z);
    if (riv.dist < riv.halfWidth * 1.05) continue;
    if (getPathMask(x, z) > 0.55) continue;
    const y = getTerrainHeight(x, z);
    const sc = 0.48 + rng() * 0.62;
    dummy.position.set(x, y + sc * 0.14, z);
    dummy.rotation.set((rng() - 0.5) * 0.4, rng() * Math.PI * 2, (rng() - 0.5) * 0.4);
    dummy.scale.set(sc * 1.1, sc * 0.65, sc * 1.1);
    dummy.updateMatrix();
    const col = new THREE.Color().setHSL(0.215 + rng() * 0.055, 0.48 + rng() * 0.18, 0.12 + rng() * 0.12);
    foliageSprigs.push({ mat: dummy.matrix.clone(), col });
  }

  // Lush 3D SHRUB & BUSH MOUNDS (175 multi-sprig volumetric bushes creating deep 3D meadow relief & overhanging rim!)
  // Uses the SAME foliageInst InstancedMesh -> ZERO extra draw calls!!
  const shrubCenters: Array<[number, number, number, number]> = [
    // Prominent right-meadow, wildflower bed & overhanging front-right rim bushes!
    [6.4, 2.0, 0.72, 0.28], [7.1, 1.2, 0.68, 0.26], [7.4, 2.4, 0.68, 0.29],
    [6.8, 3.2, 0.72, 0.28], [6.2, 4.2, 0.74, 0.30], [5.8, 3.6, 0.70, 0.30],
    [5.1, 4.6, 0.78, 0.32], [4.3, 5.3, 0.80, 0.33], [3.5, 5.9, 0.78, 0.32],
    [2.6, 6.4, 0.76, 0.31], [1.7, 6.8, 0.74, 0.30], [1.1, 7.2, 0.68, 0.28],
    [3.8, 4.2, 0.72, 0.31], [2.8, 4.9, 0.74, 0.30], [2.1, 5.5, 0.70, 0.29],
    [3.6, 2.4, 0.66, 0.26], [4.4, 2.8, 0.64, 0.28], [5.5, 5.6, 0.74, 0.30],
    // Front-left meadow & bridge bank lush bush mounds
    [-2.8, 5.4, 0.72, 0.27], [-3.8, 5.2, 0.74, 0.28], [-4.8, 4.6, 0.72, 0.26],
    [-5.8, 3.8, 0.68, 0.25], [-6.6, 2.8, 0.66, 0.24], [-3.3, 3.3, 0.65, 0.27],
    [-2.4, 2.1, 0.62, 0.28], [-1.3, 1.8, 0.60, 0.29], [-0.4, 1.5, 0.58, 0.26],
    // Village cottage garden borders right beside doors & millrace!
    [-3.6, -1.2, 0.50, 0.27], [-2.1, -1.7, 0.48, 0.28], [-0.9, -1.5, 0.55, 0.28],
    [-4.8, 1.8, 0.58, 0.26], [-3.2, 2.0, 0.56, 0.28],
    // Lush mossy cushions clothing the rocky eddy cove upper bank (matching cove reference crop!)
    [-2.45, 3.18, 0.54, 0.25], [-1.72, 3.05, 0.52, 0.27], [-3.15, 3.72, 0.58, 0.26],
    [-3.38, 4.55, 0.62, 0.25], [-2.95, 5.42, 0.58, 0.26], [-2.75, 6.25, 0.50, 0.26],
  ];
  // Add 130 procedural meadow & rim bush mounds around the diorama
  for (let i = 0; i < 130; i++) {
    const a = rng() * Math.PI * 2;
    const r = i < 55 ? (7.45 + rng() * 1.05) : (2.2 + Math.sqrt(rng()) * 6.1);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (!isClearGround(x, z, false)) continue;
    shrubCenters.push([x, z, 0.42 + rng() * 0.36, 0.22 + rng() * 0.10]);
  }
  for (const [bx, bz, bRad, bLight] of shrubCenters) {
    const by = getTerrainHeight(bx, bz);
    const puffsPerBush = 7;
    for (let k = 0; k < puffsPerBush; k++) {
      // Draw all rng() values upfront to keep the downstream random stream untouched!
      const rAng = rng();
      const rDist = k === 0 ? 0 : rng();
      const rH = k === 0 ? 0 : rng();
      const rSc = rng();
      const rRx = rng();
      const rRy = rng();
      const rRz = rng();
      const rHue = rng();
      const rSat = rng();
      const rVal = rng();

      const ka = (k / puffsPerBush) * Math.PI * 2 + rAng * 0.6;
      const kd = k === 0 ? 0 : (0.24 + rDist * 0.42) * bRad;
      const px = bx + Math.cos(ka) * kd;
      const pz = bz + Math.sin(ka) * kd;

      // Reject any outer puff that falls off the island rim, over the river/cove water, or over the millpond!
      const pRad = Math.hypot(px, pz);
      if (pRad > getIslandRadiusAtAngle(Math.atan2(pz, px)) - 0.16) continue;
      const pRiv = getRiverSample(px, pz);
      if (pRiv.dist < pRiv.halfWidth * 1.06 || pRiv.inEddy > 0.06) continue;
      if (Math.hypot(px - LAYOUT.eddy.x, pz - LAYOUT.eddy.z) < 1.02) continue;
      if (isModern || isTrain) {
        if (distanceToPolyline(px, pz, MODERN_BROOK).dist < 0.44) continue;
        if (isTrain && isInsideTrainMountain2D(px, pz, 2.25)) continue;
      } else {
        if (Math.hypot(px - MILL_POND.x, pz - MILL_POND.z) < MILL_POND.r * 0.94) continue;
      }

      // Ground every individual puff to the EXACT terrain height at (px, pz) -> ZERO floating bushes over banks!
      const puffGroundY = getTerrainHeight(px, pz);
      if (Math.abs(puffGroundY - by) > 0.36) continue;
      const py = k === 0
        ? puffGroundY + bRad * 0.30
        : puffGroundY + bRad * (0.05 + rH * 0.14);

      const sc = bRad * (0.85 + rSc * 0.55);
      dummy.position.set(px, py, pz);
      dummy.rotation.set((rRx - 0.5) * 0.5, rRy * Math.PI * 2, (rRz - 0.5) * 0.5);
      dummy.scale.set(sc, sc * 0.82, sc);
      dummy.updateMatrix();
      const topSun = k === 0 ? 1.26 : (0.64 + (Math.cos(ka) * 0.5 + 0.5) * 0.48);
      const isRightSun = bx > 1.2 && bz > 1.5 ? 1.12 : (bx < -0.5 && bz > 1.2 ? 0.82 : 1.0);
      const col = new THREE.Color().setHSL(
        0.178 + rHue * 0.055,
        0.48 + rSat * 0.16,
        bLight * topSun * isRightSun * (0.76 + rVal * 0.30)
      );
      foliageSprigs.push({ mat: dummy.matrix.clone(), col });
    }
  }

  // Moss and leaf clumps that grow on the turf lip and hang over the cut soil edge. Each clump sits
  // on the lip surface (terrain.ts); the lower it sits on the lip, the more it leans out and down.
  // The ground cover below (grass, ferns, flowers) was laid out with the shared random stream as it
  // stood after the old edge-sprig loop. These draws keep the stream at that position, so the
  // accepted layout does not move. The clumps use their own stream.
  for (let i = 0; i < 240; i++) {
    const a = (i / 240) * Math.PI * 2 + (rng() - 0.5) * 0.025;
    const r = 8.26 + rng() * 0.36;
    const riv = getRiverSample(Math.cos(a) * r, Math.sin(a) * r);
    if (riv.dist < riv.halfWidth * 1.05) continue;
    for (let k = 0; k < 9; k++) rng();
  }
  const lipRng = mulberry32(51877);
  const lipPt = new THREE.Vector3();
  const hangDir = new THREE.Vector3();
  const sprigUp = new THREE.Vector3(0, 1, 0);
  const twistQ = new THREE.Quaternion();
  const LIP_CLUMPS = 520;
  for (let i = 0; i < LIP_CLUMPS; i++) {
    const a = (i / LIP_CLUMPS) * Math.PI * 2 + (lipRng() - 0.5) * 0.02;
    const along = 2.5 + lipRng() * 4.4;
    const sc = 0.34 + lipRng() * 0.38;
    const twist = lipRng() * Math.PI * 2;
    const lean = 0.25 + lipRng() * 0.3;
    const hue = lipRng();
    const light = lipRng();
    const keep = lipRng();
    const presence = getTurfLipPoint(a, along, lipPt);
    if (keep > presence) continue; // thin where the turf is thin, none at the river mouth
    const hang = Math.min(1, Math.max(0, (along - 3) / 3));
    const tilt = lean + hang * 1.1; // radians from upright toward outward-and-down
    hangDir.set(Math.cos(a) * Math.sin(tilt), Math.cos(tilt), Math.sin(a) * Math.sin(tilt));
    dummy.position.copy(lipPt).addScaledVector(hangDir, 0.42 * sc * 0.22);
    dummy.quaternion.setFromUnitVectors(sprigUp, hangDir).multiply(twistQ.setFromAxisAngle(sprigUp, twist));
    dummy.scale.set(sc, sc * (0.7 + hang * 0.5), sc);
    dummy.updateMatrix();
    const isFrontRight = lipPt.x > 0.6 && lipPt.z > 2.2;
    // The hanging clumps are in the shade of the lip: darker than the turf on top.
    const col = new THREE.Color().setHSL(
      (isFrontRight ? 0.185 : 0.2) + hue * 0.055,
      0.46 + hue * 0.18,
      ((isFrontRight ? 0.2 : 0.16) + light * 0.16) * (1 - 0.3 * hang)
    );
    foliageSprigs.push({ mat: dummy.matrix.clone(), col });
  }
  dummy.rotation.set(0, 0, 0);

  // Create InstancedMeshes for trunks, conifer whorls, and ALL foliage sprigs!
  const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, trunkList.length);
  trunkInst.name = 'treeTrunks';
  trunkInst.castShadow = true;
  trunkInst.receiveShadow = true;
  trunkList.forEach((m, i) => trunkInst.setMatrixAt(i, m));
  trunkInst.instanceMatrix.needsUpdate = true;
  scene.add(trunkInst);

  if (coreGeo && coreMat && coreList.length > 0) {
    const coreInst = new THREE.InstancedMesh(coreGeo, coreMat, coreList.length);
    coreInst.castShadow = true;
    coreList.forEach((m, i) => coreInst.setMatrixAt(i, m));
    coreInst.instanceMatrix.needsUpdate = true;
    scene.add(coreInst);
  }

  const pineInst = new THREE.InstancedMesh(pineGeo, pineMat, pineList.length);
  pineInst.name = 'pineBoughs';
  pineInst.castShadow = true;
  pineInst.receiveShadow = true;
  pineList.forEach((b, i) => {
    pineInst.setMatrixAt(i, b.mat);
    pineInst.setColorAt(i, b.col);
  });
  pineInst.instanceMatrix.needsUpdate = true;
  if (pineInst.instanceColor) pineInst.instanceColor.needsUpdate = true;
  scene.add(pineInst);

  const foliageInst = new THREE.InstancedMesh(leafSprigGeo, leafSprigMat, foliageSprigs.length);
  foliageInst.name = 'bushFoliage';
  foliageInst.castShadow = true;
  foliageInst.receiveShadow = true;
  foliageSprigs.forEach((c, i) => {
    foliageInst.setMatrixAt(i, c.mat);
    foliageInst.setColorAt(i, c.col);
  });
  foliageInst.instanceMatrix.needsUpdate = true;
  if (foliageInst.instanceColor) foliageInst.instanceColor.needsUpdate = true;
  scene.add(foliageInst);

  // =========================================================================
  // 4. FINE GRASS TUFTS, LUSH FERNS & VIVID WILDFLOWERS
  // =========================================================================
  const grassGeo = track(createGrassTuftGeo());
  const grassMat = applyWindSway(
    track(new THREE.MeshLambertMaterial({
      color: 0xffffff,
      vertexColors: true,
      side: THREE.DoubleSide,
    })),
    { amplitude: 0.052, flutter: 1.55, anchorY: 0.0, heightSpan: 0.16, translucency: 0.22, pushScale: 1.08 }
  );
  const grassList: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  for (let i = 0; i < 1150; i++) {
    const a = rng() * Math.PI * 2;
    const r = Math.sqrt(rng()) * 8.15;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (!isClearGround(x, z, false)) continue;
    const y = getTerrainHeight(x, z);
    const sc = 0.72 + rng() * 0.85;
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.scale.set(sc, sc, sc);
    dummy.updateMatrix();
    grassList.push({
      mat: dummy.matrix.clone(),
      col: new THREE.Color().setHSL(0.215 + rng() * 0.055, 0.50 + rng() * 0.18, 0.13 + rng() * 0.13),
    });
  }
  // Extra dense fine grass cushions framing the rocky eddy cove bank!
  for (let i = 0; i < 140; i++) {
    const a = rng() * Math.PI * 2;
    const rad = 1.24 + rng() * 1.15;
    const x = LAYOUT.eddy.x + Math.cos(a) * rad;
    const z = LAYOUT.eddy.z + Math.sin(a) * rad * 0.92;
    if (!isClearGround(x, z, false)) continue;
    const y = getTerrainHeight(x, z);
    const sc = 0.78 + rng() * 0.75;
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.scale.set(sc, sc, sc);
    dummy.updateMatrix();
    grassList.push({
      mat: dummy.matrix.clone(),
      col: new THREE.Color().setHSL(0.21 + rng() * 0.05, 0.48 + rng() * 0.16, 0.17 + rng() * 0.15),
    });
  }
  const grassInst = new THREE.InstancedMesh(grassGeo, grassMat, grassList.length);
  grassInst.name = 'grassTufts';
  grassList.forEach((g, i) => {
    grassInst.setMatrixAt(i, g.mat);
    grassInst.setColorAt(i, g.col);
  });
  grassInst.instanceMatrix.needsUpdate = true;
  if (grassInst.instanceColor) grassInst.instanceColor.needsUpdate = true;
  scene.add(grassInst);

  // Botanical serrated pinnate ferns (true 3D V-trough fronds mapped 1:1 to textures.fernFrond + sunlit SSS!)
  const fernGeo = track(createFernRosetteGeo());
  const fernMat = applyWindSway(
    track(new THREE.MeshLambertMaterial({
      color: 0xffffff,
      map: textures.fernFrond,
      vertexColors: true,
      alphaTest: 0.24,
      alphaToCoverage: true,
      side: THREE.FrontSide,
    })),
    { amplitude: 0.048, flutter: 1.15, anchorY: 0.0, heightSpan: 0.28, translucency: 0.26, pushScale: 1.15, radialPush: true }
  );
  const fernList: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  const heroFerns: Array<[number, number, number, number]> = [
    // Natural lush foreground-right fern rosettes (balanced scale & rich olive-emerald green!)
    [1.35, 6.75, 1.18, 0.27],
    [1.82, 6.20, 1.05, 0.26],
    [1.15, 5.55, 1.02, 0.25],
    [4.45, 5.25, 1.24, 0.28],
    [5.15, 4.65, 1.10, 0.26],
    [3.55, 4.65, 1.02, 0.25],
    [2.65, 3.65, 1.04, 0.25],
    [3.85, 3.15, 1.02, 0.24],
    [6.15, 4.05, 0.98, 0.24],
    // Prominent foreground-left, rocky eddy cove & bridge-bank ferns (matching cove reference crop!)
    [-2.05, 2.75, 1.14, 0.26],
    [-2.25, 3.22, 1.24, 0.27],
    [-2.85, 3.55, 1.12, 0.25],
    [-3.28, 4.35, 1.22, 0.26],
    [-3.45, 5.05, 1.16, 0.25],
    [-2.95, 5.52, 1.04, 0.24],
    [-4.75, 4.15, 1.02, 0.24],
    [-2.85, 6.05, 0.96, 0.25],
    [-1.05, 1.25, 0.88, 0.23],
    [3.85, -0.45, 0.92, 0.23],
  ];
  for (const [fx, fz, sc, lum] of heroFerns) {
    const fy = getTerrainHeight(fx, fz);
    dummy.position.set(fx, fy - 0.01, fz);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.scale.set(sc, sc * 0.92, sc);
    dummy.updateMatrix();
    fernList.push({
      mat: dummy.matrix.clone(),
      col: new THREE.Color().setHSL(0.22 + rng() * 0.035, 0.48, lum + rng() * 0.05),
    });
  }
  for (let i = 0; i < 240; i++) {
    const a = rng() * Math.PI * 2;
    const r = 1.5 + rng() * 6.7;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (!isClearGround(x, z, false)) continue;
    const y = getTerrainHeight(x, z);
    const sc = 0.6 + rng() * 0.62;
    dummy.position.set(x, y - 0.01, z);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.scale.set(sc, sc * 0.88, sc);
    dummy.updateMatrix();
    const isFrontSun = z > 2.2;
    fernList.push({
      mat: dummy.matrix.clone(),
      col: new THREE.Color().setHSL(0.22 + rng() * 0.045, 0.50 + rng() * 0.14, (isFrontSun ? 0.16 : 0.12) + rng() * 0.07),
    });
  }
  const fernInst = new THREE.InstancedMesh(fernGeo, fernMat, fernList.length);
  fernInst.name = 'fernRosettes';
  fernInst.castShadow = false; // GTAO contact shadows ground low ferns cleanly without alpha-tested shadow-map cost!
  fernInst.receiveShadow = true;
  fernList.forEach((f, i) => {
    fernInst.setMatrixAt(i, f.mat);
    fernInst.setColorAt(i, f.col);
  });
  fernInst.instanceMatrix.needsUpdate = true;
  if (fernInst.instanceColor) fernInst.instanceColor.needsUpdate = true;
  scene.add(fernInst);

  // REAL 3D multi-petal wildflower sprays rooted on slender green stems with glossy waxy petal reflections!
  // (Replaces primitive floating OctahedronGeometry crystals -> 2 draw calls total: stems + cupped 6-petal blossoms!)
  const { stemGeo: flowerStemGeo, blossomGeo: flowerBlossomGeo } = createBotanicalFlowerGeos();
  track(flowerStemGeo);
  track(flowerBlossomGeo);

  const flowerStemMat = applyWindSway(
    track(new THREE.MeshLambertMaterial({
      color: 0x3b581e,
      side: THREE.DoubleSide,
    })),
    { amplitude: 0.046, flutter: 1.45, anchorY: 0.0, heightSpan: 0.26, pushScale: 1.15 }
  );

  const flowerPetalMat = applyWindSway(
    track(new THREE.MeshLambertMaterial({
      color: 0xffffff,
      vertexColors: true,
      side: THREE.DoubleSide,
    })),
    { amplitude: 0.046, flutter: 1.45, anchorY: 0.0, heightSpan: 0.26, translucency: 0.16, pushScale: 1.15 }
  );

  const flowerList: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];

  // [cx, cz, radius, sprayClusterCount, palette] — rich vivid miniature wildflower colors!
  const flowerZones: Array<[number, number, number, number, Array<number>]> = [
    [3.35, 5.75, 1.85, 62, [0xffc412, 0xe89b08, 0xffe033, 0xf8f4e2]],
    [2.25, 6.20, 0.98, 22, [0x7644d8, 0xf8f5eb, 0xffc010, 0x9b66e8]],
    [4.85, 4.95, 1.45, 32, [0xfcb810, 0xe89c0c, 0xf8f2dc]],
    [3.85, 3.65, 1.35, 20, [0xf6b412, 0xf6f0dc, 0x7c48d4]],
    // Rich vivid white, golden-yellow & deep violet wildflower bank above the rocky eddy cove!
    [-2.35, 2.55, 1.25, 40, [0xffffff, 0xffc214, 0x7b46da, 0xffd828]],
    [-3.42, 3.65, 1.15, 34, [0xffffff, 0xffbe12, 0x723ed0, 0xf6f0de]],
    // Foreground-left & bridge-bank wildflowers
    [-3.6, 4.6, 2.0, 26, [0x7c62b2, 0xe8e4d8, 0xe2b61e]],
    [-5.8, 3.2, 1.4, 16, [0x785eac, 0xe0b21e, 0xe6e2d2]],
    [-1.6, 1.4, 1.5, 22, [0xe8e4d4, 0xe4b820, 0x8268b6]],
    [4.6, -2.5, 1.4, 18, [0xe4b81e, 0xd29c14]],
    [4.3, 0.2, 1.2, 12, [0x7c62b0, 0xe8e4d4]],
  ];

  for (const [cx, cz, rad, clusters, palette] of flowerZones) {
    for (let b = 0; b < clusters; b++) {
      const a = rng() * Math.PI * 2;
      const d = Math.sqrt(rng()) * rad;
      const bx = cx + Math.cos(a) * d;
      const bz = cz + Math.sin(a) * d;
      if (!isClearGround(bx, bz, true)) continue;
      if (getPathMask(bx, bz) > 0.62) continue;
      const hex = palette[Math.floor(rng() * palette.length)];
      const baseCol = new THREE.Color(hex);
      const spraysInCluster = 2 + Math.floor(rng() * 2);

      for (let f = 0; f < spraysInCluster; f++) {
        const fa = rng() * Math.PI * 2;
        const fd = rng() * 0.14;
        const fx = bx + Math.cos(fa) * fd;
        const fz = bz + Math.sin(fa) * fd;
        const fy = getTerrainHeight(fx, fz) - 0.01;
        const sc = 0.45 + rng() * 0.30;
        dummy.position.set(fx, fy, fz);
        dummy.rotation.set((rng() - 0.5) * 0.24, rng() * Math.PI * 2, (rng() - 0.5) * 0.24);
        dummy.scale.set(sc, sc * (0.9 + rng() * 0.35), sc);
        dummy.updateMatrix();
        const c = baseCol.clone().offsetHSL((rng() - 0.5) * 0.015, 0, (rng() - 0.5) * 0.06);
        flowerList.push({ mat: dummy.matrix.clone(), col: c });
      }
    }
  }

  const stemInst = new THREE.InstancedMesh(flowerStemGeo, flowerStemMat, flowerList.length);
  stemInst.name = 'wildflowerStems';
  stemInst.receiveShadow = false; // tiny stems grounded by GTAO & Contact Shadows -> avoids PCF shadow cost!
  const flowerInst = new THREE.InstancedMesh(flowerBlossomGeo, flowerPetalMat, flowerList.length);
  flowerInst.name = 'wildflowerBlossoms3D';
  flowerInst.castShadow = false; // avoids blotchy shadow-acne dots across sunlit wildflower beds!
  flowerInst.receiveShadow = false;
  flowerList.forEach((fl, i) => {
    stemInst.setMatrixAt(i, fl.mat);
    flowerInst.setMatrixAt(i, fl.mat);
    flowerInst.setColorAt(i, fl.col);
  });
  stemInst.instanceMatrix.needsUpdate = true;
  flowerInst.instanceMatrix.needsUpdate = true;
  if (flowerInst.instanceColor) flowerInst.instanceColor.needsUpdate = true;
  scene.add(stemInst, flowerInst);

  // =========================================================================
  // 4b. BOTANICAL DIVERSITY: WILDFLOWER SPIRES, RIVERBANK REEDS/CATTAILS & WOODLAND MUSHROOMS (3 draw calls!)
  // =========================================================================
  const botRng = mulberry32(61423);

  // A) Wild Foxglove / Lavender / Lupine Botanical Spires (vertical cottage-garden floral rhythm!)
  const spireGeo = track(createFloralSpireGeo());
  const spireMat = applyWindSway(
    track(new THREE.MeshLambertMaterial({
      color: 0xffffff,
      vertexColors: true,
    })),
    { amplitude: 0.056, flutter: 1.4, anchorY: 0.0, heightSpan: 0.34, translucency: 0.18, pushScale: 1.18 }
  );
  const spireList: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  const spireZones: Array<[number, number, number, number, number[]]> = [
    [3.2, 5.4, 1.85, 34, [0x8e5ce6, 0x7346d4, 0xd86b9c, 0xf2c029]],
    [4.9, 4.5, 1.55, 22, [0x8654e0, 0xf0be26, 0xd46292]],
    [-2.5, 2.7, 1.45, 28, [0x8b58e2, 0xdc72a4, 0xf6c938, 0x6280e8]],
    [-3.7, 4.3, 1.85, 26, [0x8454dc, 0x677ee2, 0xd86c9a]],
    [-1.4, 1.35, 1.35, 18, [0x9260ea, 0xdc72a2, 0xf2c436]],
    [4.5, 1.4, 1.35, 16, [0x8656de, 0xf0c02c]],
    [4.4, -2.4, 1.25, 14, [0x8858de, 0xe8b824]],
  ];
  for (const [cx, cz, rad, cnt, pal] of spireZones) {
    for (let i = 0; i < cnt; i++) {
      const a = botRng() * Math.PI * 2;
      const d = Math.sqrt(botRng()) * rad;
      const x = cx + Math.cos(a) * d;
      const z = cz + Math.sin(a) * d;
      if (!isClearGround(x, z, true) || getPathMask(x, z) > 0.56) continue;
      if (Math.hypot(x + 2.6, z - 0.3) < 0.68) continue; // keep cottage rocking chair clear!
      const y = getTerrainHeight(x, z) - 0.012;
      const sc = 0.72 + botRng() * 0.58;
      dummy.position.set(x, y, z);
      dummy.rotation.set((botRng() - 0.5) * 0.20, botRng() * Math.PI * 2, (botRng() - 0.5) * 0.20);
      dummy.scale.set(sc, sc * (0.88 + botRng() * 0.36), sc);
      dummy.updateMatrix();
      const col = new THREE.Color(pal[Math.floor(botRng() * pal.length)]).offsetHSL((botRng() - 0.5) * 0.02, 0, (botRng() - 0.5) * 0.06);
      spireList.push({ mat: dummy.matrix.clone(), col });
    }
  }
  const spireInst = new THREE.InstancedMesh(spireGeo, spireMat, spireList.length);
  spireInst.name = 'wildflowerSpires';
  spireInst.castShadow = false;
  spireInst.receiveShadow = false;
  spireList.forEach((s, i) => {
    spireInst.setMatrixAt(i, s.mat);
    spireInst.setColorAt(i, s.col);
  });
  spireInst.instanceMatrix.needsUpdate = true;
  if (spireInst.instanceColor) spireInst.instanceColor.needsUpdate = true;
  scene.add(spireInst);

  // B) Riverbank Sedge Reeds & Velvet Cattails hugging the river edges, eddy cove & tailrace!
  const reedGeo = track(createRiverReedGeo());
  const reedMat = applyWindSway(
    track(new THREE.MeshLambertMaterial({
      color: 0xffffff,
      vertexColors: true,
      side: THREE.FrontSide,
    })),
    { amplitude: 0.064, flutter: 1.35, anchorY: 0.0, heightSpan: 0.45, translucency: 0.20, pushScale: 1.24 }
  );
  const reedList: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  for (let i = 0; i < 420 && reedList.length < 92; i++) {
    const a = botRng() * Math.PI * 2;
    const r = Math.sqrt(botRng()) * 8.25;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    const riv = getRiverSample(x, z);
    const nearRiverBank = riv.dist >= riv.halfWidth * 0.92 && riv.dist <= riv.halfWidth * 1.34;
    const dEddy = Math.hypot(x - LAYOUT.eddy.x, z - LAYOUT.eddy.z);
    const nearEddyRim = dEddy >= 1.24 && dEddy <= 1.58;
    const nearTailrace = (isModern || isTrain)
      ? (distanceToPolyline(x, z, MODERN_BROOK).dist >= 0.34 && distanceToPolyline(x, z, MODERN_BROOK).dist <= 0.66)
      : (distanceToPolyline(x, z, TAILRACE).dist >= 0.28 && distanceToPolyline(x, z, TAILRACE).dist <= 0.62);
    if (!nearRiverBank && !nearEddyRim && !nearTailrace) continue;
    if (riv.dist < riv.halfWidth * 0.90 || riv.inEddy > 0.06 || dEddy < 1.22) continue;
    if (insideFootprint(x, z, LAYOUT.bridge, 2.15, 0.92)) continue;
    if (isModern) {
      if (insideFootprint(x, z, LAYOUT.modernBuilding, 2.85, 2.25)) continue;
      if (distanceToPolyline(x, z, MODERN_BROOK).dist < 0.34) continue;
    } else if (isTrain) {
      if (isInsideTrainMountain2D(x, z, 2.30)) continue;
      if (distanceToPolyline(x, z, MODERN_BROOK).dist < 0.34) continue;
    } else {
      if (insideFootprint(x, z, LAYOUT.mill, 1.55, 0.85)) continue;
      if (Math.hypot(x - MILL_POND.x, z - MILL_POND.z) < MILL_POND.r * 0.92) continue;
      if (distanceToPolyline(x, z, HEADRACE).dist < 0.56) continue;
    }
    if (getPathMask(x, z) > 0.48) continue;
    const y = getTerrainHeight(x, z) - 0.02;
    const sc = 0.68 + botRng() * 0.56;
    dummy.position.set(x, y, z);
    dummy.rotation.set((botRng() - 0.5) * 0.14, botRng() * Math.PI * 2, (botRng() - 0.5) * 0.14);
    dummy.scale.set(sc, sc * (0.85 + botRng() * 0.38), sc);
    dummy.updateMatrix();
    // Neutral subtle tint multiplier preserves both emerald sedge blades and chestnut cattail heads!
    const v = 0.84 + botRng() * 0.30;
    reedList.push({ mat: dummy.matrix.clone(), col: new THREE.Color(v * 0.96, v, v * 0.92) });
  }
  const reedInst = new THREE.InstancedMesh(reedGeo, reedMat, reedList.length);
  reedInst.name = 'riverbankReedsAndCattails';
  reedInst.castShadow = false; // GTAO contact shadows ground reeds cleanly at 0 shadow-map cost!
  reedInst.receiveShadow = false;
  reedList.forEach((rd, i) => {
    reedInst.setMatrixAt(i, rd.mat);
    reedInst.setColorAt(i, rd.col);
  });
  reedInst.instanceMatrix.needsUpdate = true;
  if (reedInst.instanceColor) reedInst.instanceColor.needsUpdate = true;
  scene.add(reedInst);

  // C) Woodland Mushrooms / Toadstools tucked into shady mossy forest roots & damp stones!
  const mushGeo = track(createMushroomClusterGeo());
  const mushMat = track(new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
  }));
  const mushList: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  for (let i = 0; i < 260 && mushList.length < 72; i++) {
    const a = botRng() * Math.PI * 2;
    const r = 1.4 + Math.sqrt(botRng()) * 6.6;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (!isClearGround(x, z, false)) continue;
    // Prefer mossy forest shade, damp creek margins, and village garden borders
    const inForestOrDamp = (x < -1.0 && z < 3.6) || getRiverSample(x, z).dist < 2.2 || (x > 3.5 && z < 1.8);
    if (!inForestOrDamp) continue;
    const y = getTerrainHeight(x, z) - 0.008;
    const sc = 0.78 + botRng() * 0.78;
    dummy.position.set(x, y, z);
    dummy.rotation.set((botRng() - 0.5) * 0.18, botRng() * Math.PI * 2, (botRng() - 0.5) * 0.18);
    dummy.scale.set(sc, sc * (0.85 + botRng() * 0.35), sc);
    dummy.updateMatrix();
    const v = 0.82 + botRng() * 0.30;
    mushList.push({ mat: dummy.matrix.clone(), col: new THREE.Color(v, v * 0.98, v * 0.94) });
  }
  const mushInst = new THREE.InstancedMesh(mushGeo, mushMat, mushList.length);
  mushInst.name = 'woodlandMushrooms';
  mushInst.castShadow = false;
  mushInst.receiveShadow = false;
  mushList.forEach((m, i) => {
    mushInst.setMatrixAt(i, m.mat);
    mushInst.setColorAt(i, m.col);
  });
  mushInst.instanceMatrix.needsUpdate = true;
  if (mushInst.instanceColor) mushInst.instanceColor.needsUpdate = true;
  scene.add(mushInst);

  // =========================================================================
  // 5. CHUNKY 3D EARTH CLODS, ROOTS & EMBEDDED STONES ALONG CUTAWAY CLIFF (1 draw call!)
  // =========================================================================
  const clodGeo = track(new THREE.IcosahedronGeometry(0.1, 1));
  const cPos = clodGeo.attributes.position;
  for (let i = 0; i < cPos.count; i++) {
    const vx = cPos.getX(i), vy = cPos.getY(i), vz = cPos.getZ(i);
    // Low-frequency lobes: a rounded lump with a few dents, not a faceted ball.
    const k = 0.82 + 0.2 * Math.sin(vx * 23 + 1.3) * Math.sin(vz * 19 + 0.4) + 0.14 * Math.sin(vy * 31 + vx * 17);
    cPos.setXYZ(i, vx * k, vy * k, vz * k);
  }
  clodGeo.computeVertexNormals();
  // The top quarter of the soil map (v near 1) is painted moss: keep the clods below it.
  const cUv = clodGeo.attributes.uv;
  for (let i = 0; i < cUv.count; i++) cUv.setY(i, cUv.getY(i) * 0.7);
  const clodMat = track(createSoilMaterial(textures, false));
  const clods: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  const wallPt = new THREE.Vector3();
  const CLODS = 300;
  for (let i = 0; i < CLODS; i++) {
    const a = (i / CLODS) * Math.PI * 2 + (rng() - 0.5) * 0.02;
    // More clods low on the wall, where fallen soil collects.
    const fy = 0.22 + Math.pow(rng(), 0.6) * 0.72;
    const sc = 0.45 + rng() * 0.75;
    const flat = 0.6 + rng() * 0.3;
    const rx = rng() * 3, ry = rng() * 6, rz = rng() * 3;
    const tone = rng();
    getSoilWallPoint(a, fy, wallPt);
    if (wallPt.z < -1.8) continue; // the back of the island is behind the forest
    const riv = getRiverSample(wallPt.x, wallPt.z);
    if (riv.dist < riv.halfWidth * 1.15) continue;
    // Sunk into the wall by 40% of the radius: the clod sticks out and breaks the outline.
    const sink = 0.1 * sc * 0.4;
    dummy.position.set(wallPt.x - Math.cos(a) * sink, wallPt.y, wallPt.z - Math.sin(a) * sink);
    dummy.rotation.set(rx, ry, rz);
    dummy.scale.set(sc * 1.15, sc * flat, sc);
    dummy.updateMatrix();
    // Neutral multipliers on the soil map, in the range of the wall vertex colours.
    const col = new THREE.Color().setHSL(0.09, 0.1 + tone * 0.08, 0.5 + tone * 0.3);
    clods.push({ mat: dummy.matrix.clone(), col });
  }
  const clodInst = new THREE.InstancedMesh(clodGeo, clodMat, clods.length);
  clodInst.name = 'soilCutawayClods';
  // Small soil clods seated along the cutaway wall are grounded by GTAO & Contact Shadows (saves 12.2k shadow tris)
  clodInst.castShadow = false;
  clodInst.receiveShadow = true;
  clods.forEach((c, i) => {
    clodInst.setMatrixAt(i, c.mat);
    clodInst.setColorAt(i, c.col);
  });
  clodInst.instanceMatrix.needsUpdate = true;
  if (clodInst.instanceColor) clodInst.instanceColor.needsUpdate = true;
  scene.add(clodInst);

  // --- Stones embedded in the wall: pale cobbles, more than half sunk into the soil (1 draw call) ---
  const stoneGeo = track(new THREE.IcosahedronGeometry(0.1, 1));
  const stPos = stoneGeo.attributes.position;
  for (let i = 0; i < stPos.count; i++) {
    const vx = stPos.getX(i), vy = stPos.getY(i), vz = stPos.getZ(i);
    // Broad flats and soft corners: a water-worn cobble.
    const k = 0.9 + 0.13 * Math.sin(vx * 14 + 0.7) * Math.cos(vz * 12 - 0.5) + 0.07 * Math.sin(vy * 21 + vz * 9);
    stPos.setXYZ(i, vx * k, vy * k * 0.78, vz * k);
  }
  stoneGeo.computeVertexNormals();
  const stoneMat = track(new THREE.MeshStandardMaterial({
    map: textures.rockColor,
    bumpMap: textures.rockBump,
    bumpScale: 0.12,
    roughness: 0.92,
    metalness: 0.0,
  }));
  const stoneRng = mulberry32(73301);
  const stones: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  const STONES = 150;
  for (let i = 0; i < STONES; i++) {
    const a = (i / STONES) * Math.PI * 2 + (stoneRng() - 0.5) * 0.03;
    const fy = 0.16 + stoneRng() * 0.74;
    // Many small stones, few large ones.
    const sc = 0.28 + Math.pow(stoneRng(), 2.6) * 0.8;
    const rx = stoneRng() * 6, ry = stoneRng() * 6, rz = stoneRng() * 6;
    const wide = 0.85 + stoneRng() * 0.5;
    const tone = stoneRng();
    const warm = stoneRng();
    getSoilWallPoint(a, fy, wallPt);
    if (wallPt.z < -1.8) continue;
    const riv = getRiverSample(wallPt.x, wallPt.z);
    if (riv.dist < riv.halfWidth * 1.15) continue;
    // The centre lies 45% of the radius inside the wall: about a quarter of the stone shows.
    const sink = 0.1 * sc * 0.45;
    dummy.position.set(wallPt.x - Math.cos(a) * sink, wallPt.y, wallPt.z - Math.sin(a) * sink);
    dummy.rotation.set(rx, ry, rz);
    dummy.scale.set(sc * wide, sc * 0.8, sc);
    dummy.updateMatrix();
    // Grey limestone to warm sandstone, a little lighter than the soil round it.
    const col = new THREE.Color().setHSL(0.08 + warm * 0.05, 0.05 + warm * 0.12, 0.34 + tone * 0.26);
    stones.push({ mat: dummy.matrix.clone(), col });
  }
  const stoneInst = new THREE.InstancedMesh(stoneGeo, stoneMat, stones.length);
  stoneInst.name = 'soilWallStones';
  stoneInst.castShadow = false; // small and mostly buried: the wall shades them
  stoneInst.receiveShadow = true;
  stones.forEach((c, i) => {
    stoneInst.setMatrixAt(i, c.mat);
    stoneInst.setColorAt(i, c.col);
  });
  stoneInst.instanceMatrix.needsUpdate = true;
  if (stoneInst.instanceColor) stoneInst.instanceColor.needsUpdate = true;
  scene.add(stoneInst);

  // --- Roots that come out of the soil below the turf and hang down the wall (1 merged mesh) ---
  // Each root is a tapered tube along a curve that follows the wall relief. About a third go back
  // into the soil lower down; the rest end free. A root is at least 0.02 thick at its base (more
  // than one pixel from the hero camera).
  const rootRng = mulberry32(88213);
  const ROOT_SEGS = 8;
  const ROOT_SIDES = 5;
  const rPos: number[] = [];
  const rCol: number[] = [];
  const rUv: number[] = [];
  const rIdx: number[] = [];
  const cRootBark = new THREE.Color(0x3d2f20);
  const cRootPale = new THREE.Color(0x7d6648);
  const rootCol = new THREE.Color();
  const ringPt = new THREE.Vector3();
  const addRoot = (a0: number, fy0: number, length: number, radius: number, drift: number, reenter: boolean): void => {
    const wallH = 0.78;
    const out = 0.015 + rootRng() * 0.04;
    const pts: THREE.Vector3[] = [];
    for (let k = 0; k < 5; k++) {
      const t = k / 4;
      const a = a0 + drift * t + (rootRng() - 0.5) * 0.004;
      const fy = Math.min(0.97, fy0 + (length * t) / wallH);
      getSoilWallPoint(a, fy, wallPt);
      // In the soil at the start, clear of the wall in the middle, back in (or free) at the end.
      const lift = k === 0 ? -0.03 : k === 4 ? (reenter ? -0.03 : out * 0.4) : out * Math.sin(t * Math.PI) + 0.012;
      pts.push(new THREE.Vector3(wallPt.x + Math.cos(a) * lift, wallPt.y, wallPt.z + Math.sin(a) * lift));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const frames = curve.computeFrenetFrames(ROOT_SEGS, false);
    const pale = rootRng();
    const base = rPos.length / 3;
    for (let k = 0; k <= ROOT_SEGS; k++) {
      const t = k / ROOT_SEGS;
      const centre = curve.getPointAt(t);
      const rad = radius * (1 - 0.65 * t);
      rootCol.copy(cRootBark).lerp(cRootPale, pale * 0.6 + t * 0.3);
      for (let j = 0; j < ROOT_SIDES; j++) {
        const th = (j / ROOT_SIDES) * Math.PI * 2;
        ringPt.copy(centre)
          .addScaledVector(frames.normals[k], Math.cos(th) * rad)
          .addScaledVector(frames.binormals[k], Math.sin(th) * rad);
        rPos.push(ringPt.x, ringPt.y, ringPt.z);
        rCol.push(rootCol.r, rootCol.g, rootCol.b);
        rUv.push(j / ROOT_SIDES, t * length * 6);
      }
    }
    for (let k = 0; k < ROOT_SEGS; k++) {
      for (let j = 0; j < ROOT_SIDES; j++) {
        const p0 = base + k * ROOT_SIDES + j;
        const p1 = base + k * ROOT_SIDES + ((j + 1) % ROOT_SIDES);
        const q0 = p0 + ROOT_SIDES;
        const q1 = p1 + ROOT_SIDES;
        rIdx.push(p0, q0, p1, p1, q0, q1);
      }
    }
  };
  const ROOTS = 110;
  for (let i = 0; i < ROOTS; i++) {
    const a = (i / ROOTS) * Math.PI * 2 + (rootRng() - 0.5) * 0.04;
    const fy0 = 0.08 + rootRng() * 0.22;
    const length = 0.2 + rootRng() * 0.36;
    const radius = 0.01 + Math.pow(rootRng(), 2) * 0.012;
    const drift = (rootRng() - 0.5) * 0.02;
    const reenter = rootRng() < 0.35;
    const branch = rootRng() < 0.4;
    getSoilWallPoint(a, fy0, wallPt);
    if (wallPt.z < -1.8) continue;
    const riv = getRiverSample(wallPt.x, wallPt.z);
    if (riv.dist < riv.halfWidth * 1.3) continue;
    addRoot(a, fy0, length, radius, drift, reenter);
    // A side root leaves the main root part of the way down.
    if (branch) addRoot(a + drift * 0.4, fy0 + (length * 0.4) / 0.78, length * 0.55, Math.max(0.01, radius * 0.7), -drift * 1.6 + 0.012, false);
  }
  const rootGeo = track(new THREE.BufferGeometry());
  rootGeo.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
  rootGeo.setAttribute('color', new THREE.Float32BufferAttribute(rCol, 3));
  rootGeo.setAttribute('uv', new THREE.Float32BufferAttribute(rUv, 2));
  rootGeo.setIndex(rIdx);
  rootGeo.computeVertexNormals();
  const rootMat = track(new THREE.MeshStandardMaterial({
    vertexColors: true,
    bumpMap: textures.soilBump,
    bumpScale: 0.1,
    roughness: 0.9,
    metalness: 0.0,
  }));
  const rootMesh = new THREE.Mesh(rootGeo, rootMat);
  rootMesh.name = 'soilWallRoots';
  rootMesh.receiveShadow = true;
  scene.add(rootMesh);
}
