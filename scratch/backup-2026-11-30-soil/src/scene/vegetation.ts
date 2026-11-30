import * as THREE from 'three';
import { distanceToPolyline, mulberry32 } from './noise';
import { LAYOUT, TAILRACE, insideFootprint } from './layout';
import { getPathMask, getRiverSample, getTerrainHeight } from './terrain';
import { createCrossedLeafGeo } from './architecture';
import { applyWindSway } from './wind';
import type { ProceduralTextureSet } from './textures';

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

// Multi-frond arching fern rosette with EXPLICIT front+back faces sharing upward sunlit normals
// (side: FrontSide -> zero backface black-hole flipping & zero doubleside-alphatest lint warnings!)
function createFernRosetteGeo(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const fronds = 11;

  for (let f = 0; f < fronds; f++) {
    const ang = (f / fronds) * Math.PI * 2 + (f % 2) * 0.22;
    const cos = Math.cos(ang), sin = Math.sin(ang);
    const len = 0.44 + (f % 3) * 0.11;
    const archH = 0.22 + (f % 2) * 0.08;
    const steps = 5;

    for (const flip of [false, true]) {
      const baseIdx = positions.length / 3;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const r = t * len;
        const y = Math.sin(t * Math.PI * 0.78) * archH + (flip ? -0.002 : 0);
        const halfW = Math.sin(Math.pow(t, 0.72) * Math.PI) * 0.13 + 0.014;
        const px = -sin * halfW;
        const pz = cos * halfW;
        positions.push(cos * r + px, y, sin * r + pz);
        positions.push(cos * r - px, y, sin * r - pz);
        normals.push(0.15, 0.96, 0.12, 0.15, 0.96, 0.12);
        const uR = 0.5 + cos * (0.14 + t * 0.36);
        const vR = 0.5 + sin * (0.14 + t * 0.36);
        uvs.push(uR - sin * 0.10, vR + cos * 0.10);
        uvs.push(uR + sin * 0.10, vR - cos * 0.10);
      }
      for (let i = 0; i < steps; i++) {
        const a = baseIdx + i * 2;
        if (!flip) {
          indices.push(a, a + 2, a + 1);
          indices.push(a + 1, a + 2, a + 3);
        } else {
          indices.push(a, a + 1, a + 2);
          indices.push(a + 1, a + 3, a + 2);
        }
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

// Fine arching multi-segment curved grass tuft (11 slender curved blades, explicit FrontSide -> ZERO chunky paper spikes!)
function createGrassTuftGeo(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const blades = 11;
  const segs = 3;
  for (let b = 0; b < blades; b++) {
    const a = (b / blades) * Math.PI * 2 + (b % 3) * 0.27;
    const c = Math.cos(a), s = Math.sin(a);
    const px = -s, pz = c;
    const h = 0.11 + (b % 4) * 0.026;
    const arch = 0.045 + (b % 3) * 0.024;
    const baseR = 0.014 + (b % 2) * 0.016;
    const baseW = 0.0075;

    for (const flip of [false, true]) {
      const vStart = positions.length / 3;
      for (let i = 0; i <= segs; i++) {
        const t = i / segs;
        const r = baseR + arch * Math.pow(t, 1.55);
        const y = h * (t * 1.15 - t * t * 0.25);
        const hw = baseW * (1 - t * 0.88);
        if (i < segs) {
          positions.push(c * r + px * hw, y, s * r + pz * hw);
          positions.push(c * r - px * hw, y, s * r - pz * hw);
          normals.push(0.14, 0.96, 0.12, 0.14, 0.96, 0.12);
        } else {
          positions.push(c * r, y, s * r);
          normals.push(0.14, 0.96, 0.12);
        }
      }
      for (let i = 0; i < segs - 1; i++) {
        const k = vStart + i * 2;
        if (!flip) {
          indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
        } else {
          indices.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
        }
      }
      const kLast = vStart + (segs - 1) * 2;
      const tip = kLast + 2;
      if (!flip) {
        indices.push(kLast, kLast + 1, tip);
      } else {
        indices.push(kLast, tip, kLast + 1);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setIndex(indices);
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

  // Build slender 3-sided curved stems + 2 small basal leaflets
  for (const [tx, ty, tz] of stalks) {
    const segs = 3;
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
    const cRad = 0.018;
    const cH = 0.015;
    const cSegs = 6;
    pushVert(0, cH, 0, 0, 1, 0, 0.96, 0.72, 0.14);
    for (let k = 0; k < cSegs; k++) {
      const a = (k / cSegs) * Math.PI * 2;
      pushVert(Math.cos(a) * cRad, 0.002, Math.sin(a) * cRad, Math.cos(a) * 0.45, 0.88, Math.sin(a) * 0.45, 0.78, 0.56, 0.12);
    }
    for (let k = 0; k < cSegs; k++) {
      // In XZ plane, increasing angle a goes clockwise viewed from +Y, so (center, k+1, k) is CCW from +Y!
      bIdx.push(cBase, cBase + 1 + ((k + 1) % cSegs), cBase + 1 + k);
    }

    // 2. Six cupped, curved teardrop petals radiating outward (EXPLICIT front+back faces sharing upward sunlit normals!)
    const petals = 6;
    const pLen = 0.048;
    const pMaxW = 0.019;
    for (let p = 0; p < petals; p++) {
      const a = (p / petals) * Math.PI * 2;
      const cos = Math.cos(a), sin = Math.sin(a);
      const px = -sin, pz = cos;

      const r0 = cRad * 0.62;
      const r1 = r0 + pLen * 0.40;
      const r2 = r0 + pLen * 0.78;
      const r3 = r0 + pLen;

      for (const flip of [false, true]) {
        const pBase = bPos.length / 3;
        const yOff = flip ? -0.0015 : 0;
        const shade = flip ? 0.82 : 1.0;

        pushVert(cos * r0, 0.001 + yOff, sin * r0, cos * 0.12, 0.99, sin * 0.12, 0.84 * shade, 0.84 * shade, 0.82 * shade);
        pushVert(cos * r1 + px * pMaxW * 0.78, 0.017 + yOff, sin * r1 + pz * pMaxW * 0.78, cos * 0.18 - px * 0.22, 0.95, sin * 0.18 - pz * 0.22, 0.97 * shade, 0.97 * shade, 0.96 * shade);
        pushVert(cos * r1 - px * pMaxW * 0.78, 0.017 + yOff, sin * r1 - pz * pMaxW * 0.78, cos * 0.18 + px * 0.22, 0.95, sin * 0.18 + pz * 0.22, 0.97 * shade, 0.97 * shade, 0.96 * shade);
        pushVert(cos * r2 + px * pMaxW, 0.025 + yOff, sin * r2 + pz * pMaxW, cos * 0.25 - px * 0.20, 0.93, sin * 0.25 - pz * 0.20, shade, shade, shade);
        pushVert(cos * r2 - px * pMaxW, 0.025 + yOff, sin * r2 - pz * pMaxW, cos * 0.25 + px * 0.20, 0.93, sin * 0.25 + pz * 0.20, shade, shade, shade);
        pushVert(cos * r3, 0.019 + yOff, sin * r3, cos * 0.38, 0.92, sin * 0.38, shade, shade, shade);

        if (!flip) {
          // Verified CCW upward (+Y) winding: cross(p1 - p0, p2 - p0) = +Y!
          bIdx.push(pBase, pBase + 1, pBase + 2);
          bIdx.push(pBase + 1, pBase + 3, pBase + 2);
          bIdx.push(pBase + 2, pBase + 3, pBase + 4);
          bIdx.push(pBase + 3, pBase + 5, pBase + 4);
        } else {
          // Explicit underside face (also shaded with upward ambient normal, FrontSide -> zero black flip!)
          bIdx.push(pBase, pBase + 2, pBase + 1);
          bIdx.push(pBase + 1, pBase + 2, pBase + 3);
          bIdx.push(pBase + 2, pBase + 4, pBase + 3);
          bIdx.push(pBase + 3, pBase + 4, pBase + 5);
        }
      }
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
  track: <T extends { dispose: () => void }>(obj: T) => T
): void {
  const rng = mulberry32(90210);
  const dummy = new THREE.Object3D();

  // =========================================================================
  // 1. FEATHERY LAYERED CONIFERS (Spruce/Pine matched to exact skyline!)
  // =========================================================================
  // [x, z, height, radius, hueShift, lightness]
  // Hero forest skyline peaks (iter17 optimal IoU 0.767, dxPx=0.0, dyPx=0.0!)
  const coniferSpecs: Array<[number, number, number, number, number, number]> = [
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

  const pineGeo = track(createPineWhorlGeo());
  const pineMat = applyWindSway(
    track(new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.spruceWhorl,
      alphaTest: 0.3,
      alphaToCoverage: true,
      side: THREE.FrontSide,
      roughness: 0.92,
    })),
    { amplitude: 0.085, flutter: 0.9, canopyMode: true }
  );

  // Inner plush evergreen core cone inside each spruce so silhouettes look full and never skeletal!
  const coreGeo = track(new THREE.ConeGeometry(0.42, 0.86, 7));
  coreGeo.translate(0, 0.50, 0);
  const coreMat = applyWindSway(
    track(new THREE.MeshStandardMaterial({
      color: 0x203014,
      roughness: 0.96,
    })),
    { amplitude: 0.075, flutter: 0.65, anchorY: 0.0, heightSpan: 0.90 }
  );
  const coreList: Array<THREE.Matrix4> = [];

  const trunkGeo = track(new THREE.CylinderGeometry(0.05, 0.12, 1.0, 6));
  trunkGeo.translate(0, 0.5, 0);
  const trunkMat = applyWindSway(
    track(new THREE.MeshStandardMaterial({
      color: 0x423121,
      roughness: 0.95,
    })),
    { amplitude: 0.048, flutter: 0.55, anchorY: 0.0, heightSpan: 1.0 }
  );

  const pineList: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  const trunkList: Array<THREE.Matrix4> = [];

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

  // =========================================================================
  // 2. FEATHERY DECIDUOUS TREES (Crossed leaf-cluster alpha sprigs!)
  // =========================================================================
  // [x, z, trunkH, crownR, crownH, hue, light, airy]
  const decSpecs: Array<[number, number, number, number, number, number, number, boolean]> = [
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

  const leafSprigGeo = track(createCrossedLeafGeo(0.42));
  const leafSprigMat = applyWindSway(
    track(new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.leafCluster,
      alphaTest: 0.36,
      side: THREE.FrontSide,
      roughness: 0.92,
    })),
    { amplitude: 0.072, flutter: 1.35, canopyMode: true }
  );

  const foliageSprigs: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];

  for (const [tx, tz, trunkH, crownR, crownH, hue, light, airy] of decSpecs) {
    const ty = getTerrainHeight(tx, tz) - 0.08;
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
    if (Math.hypot(x, z) > 8.42) return false;
    const riv = getRiverSample(x, z);
    if (riv.dist < riv.halfWidth * 1.04 || riv.inEddy > 0.08) return false;
    if (Math.hypot(x - LAYOUT.eddy.x, z - LAYOUT.eddy.z) < 1.08) return false;
    if (insideFootprint(x, z, LAYOUT.bridge, 2.05, 0.78)) return false;
    if (insideFootprint(x, z, LAYOUT.mainHouse, 1.2, 0.88)) return false;
    if (insideFootprint(x, z, LAYOUT.cottage, 0.95, 0.75)) return false;
    if (insideFootprint(x, z, LAYOUT.mill, 1.5, 0.8)) return false;
    if (distanceToPolyline(x, z, TAILRACE).dist < 0.42) return false;
    if (insideFootprint(x, z, LAYOUT.castle, 1.75, 1.65)) return false;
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
    const isForestShade = x < -2.0 && z < 1.2 ? 1 : 0;
    const isCastleHill = x > 4.2 && z < 0.8 ? 1 : 0;
    const patchAO = 0.50 + 0.50 * Math.sin(x * 1.15 + z * 0.85) * Math.cos(x * 0.75 - z * 1.25);
    const col = new THREE.Color().setHSL(
      0.185 + rng() * 0.055 - isFront * 0.015,
      0.42 + rng() * 0.18,
      (0.08 + rng() * 0.14 + isFront * 0.045) * (0.68 + patchAO * 0.58) * (isForestShade ? 0.64 : isCastleHill ? 0.72 : 1.0)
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
    const col = new THREE.Color().setHSL(0.21 + rng() * 0.06, 0.50 + rng() * 0.18, 0.20 + rng() * 0.16);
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
    [-3.38, 4.55, 0.62, 0.25], [-2.95, 5.42, 0.58, 0.26], [-1.85, 5.65, 0.50, 0.26],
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
      const ka = (k / puffsPerBush) * Math.PI * 2 + rng() * 0.6;
      const kd = k === 0 ? 0 : (0.28 + rng() * 0.55) * bRad;
      const px = bx + Math.cos(ka) * kd;
      const pz = bz + Math.sin(ka) * kd;
      const py = by + (k === 0 ? bRad * 0.45 : bRad * (0.15 + rng() * 0.35));
      const sc = bRad * (0.85 + rng() * 0.55);
      dummy.position.set(px, py, pz);
      dummy.rotation.set((rng() - 0.5) * 0.5, rng() * Math.PI * 2, (rng() - 0.5) * 0.5);
      dummy.scale.set(sc, sc * 0.82, sc);
      dummy.updateMatrix();
      const topSun = k === 0 ? 1.32 : (0.72 + (Math.cos(ka) * 0.5 + 0.5) * 0.48);
      const isRightSun = bx > 1.2 && bz > 1.5 ? 1.15 : 1.0;
      const col = new THREE.Color().setHSL(
        0.178 + rng() * 0.055,
        0.46 + rng() * 0.16,
        bLight * topSun * isRightSun * (0.82 + rng() * 0.32)
      );
      foliageSprigs.push({ mat: dummy.matrix.clone(), col });
    }
  }

  // Overhanging lush moss & cascading turf tendrils spilling over the craggy soil cliff edge!
  for (let i = 0; i < 240; i++) {
    const a = (i / 240) * Math.PI * 2 + (rng() - 0.5) * 0.025;
    const r = 8.26 + rng() * 0.36;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    const riv = getRiverSample(x, z);
    if (riv.dist < riv.halfWidth * 1.05) continue;
    const y = getTerrainHeight(x, z);
    const sc = 0.55 + rng() * 0.52;
    const drapeDrop = rng() > 0.55 ? -(0.04 + rng() * 0.14) : (0.04 + rng() * 0.10);
    dummy.position.set(x, y + drapeDrop, z);
    dummy.rotation.set((rng() - 0.5) * 0.5, a, (rng() - 0.5) * 0.5);
    dummy.scale.set(sc, sc * (0.68 + rng() * 0.35), sc);
    dummy.updateMatrix();
    const isFrontRight = x > 0.6 && z > 2.2;
    const col = new THREE.Color().setHSL(
      (isFrontRight ? 0.185 : 0.20) + rng() * 0.055,
      0.46 + rng() * 0.18,
      (isFrontRight ? 0.20 : 0.16) + rng() * 0.16
    );
    foliageSprigs.push({ mat: dummy.matrix.clone(), col });
  }

  // Create InstancedMeshes for trunks, conifer whorls, and ALL foliage sprigs!
  const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, trunkList.length);
  trunkInst.castShadow = true;
  trunkInst.receiveShadow = true;
  trunkList.forEach((m, i) => trunkInst.setMatrixAt(i, m));
  trunkInst.instanceMatrix.needsUpdate = true;
  scene.add(trunkInst);

  const coreInst = new THREE.InstancedMesh(coreGeo, coreMat, coreList.length);
  coreInst.castShadow = true;
  coreList.forEach((m, i) => coreInst.setMatrixAt(i, m));
  coreInst.instanceMatrix.needsUpdate = true;
  scene.add(coreInst);

  const pineInst = new THREE.InstancedMesh(pineGeo, pineMat, pineList.length);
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
    track(new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.88,
      side: THREE.FrontSide,
    })),
    { amplitude: 0.052, flutter: 1.55, anchorY: 0.0, heightSpan: 0.16 }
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
      col: new THREE.Color().setHSL(0.21 + rng() * 0.06, 0.48 + rng() * 0.18, 0.18 + rng() * 0.16),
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
  grassList.forEach((g, i) => {
    grassInst.setMatrixAt(i, g.mat);
    grassInst.setColorAt(i, g.col);
  });
  grassInst.instanceMatrix.needsUpdate = true;
  if (grassInst.instanceColor) grassInst.instanceColor.needsUpdate = true;
  scene.add(grassInst);

  // Feathery sunlit serrated ferns (explicit FrontSide double-faced fronds + gentle wind ripple!)
  const fernGeo = track(createFernRosetteGeo());
  const fernMat = applyWindSway(
    track(new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.pineBough,
      alphaTest: 0.22,
      roughness: 0.86,
      side: THREE.FrontSide,
    })),
    { amplitude: 0.048, flutter: 1.15, anchorY: 0.0, heightSpan: 0.28 }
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
    [-1.45, 5.65, 1.02, 0.25],
    [-1.05, 1.25, 0.88, 0.23],
    [3.85, -0.45, 0.92, 0.23],
  ];
  for (const [fx, fz, sc, lum] of heroFerns) {
    const fy = getTerrainHeight(fx, fz);
    dummy.position.set(fx, fy + 0.04, fz);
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
    dummy.position.set(x, y + 0.03, z);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.scale.set(sc, sc * 0.88, sc);
    dummy.updateMatrix();
    const isFrontSun = z > 2.2;
    fernList.push({
      mat: dummy.matrix.clone(),
      col: new THREE.Color().setHSL(0.22 + rng() * 0.045, 0.46 + rng() * 0.14, (isFrontSun ? 0.21 : 0.17) + rng() * 0.08),
    });
  }
  const fernInst = new THREE.InstancedMesh(fernGeo, fernMat, fernList.length);
  fernInst.name = 'fernRosettes';
  fernInst.castShadow = true;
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
    track(new THREE.MeshStandardMaterial({
      color: 0x3b581e,
      roughness: 0.78,
      metalness: 0.0,
      side: THREE.DoubleSide,
    })),
    { amplitude: 0.046, flutter: 1.45, anchorY: 0.0, heightSpan: 0.26 }
  );

  const flowerPetalMat = applyWindSway(
    track(new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.30,
      metalness: 0.0,
      clearcoat: 0.45,
      clearcoatRoughness: 0.28,
      sheen: 0.50,
      sheenRoughness: 0.45,
      sheenColor: new THREE.Color(0xfffbe8),
      side: THREE.FrontSide,
    })),
    { amplitude: 0.046, flutter: 1.45, anchorY: 0.0, heightSpan: 0.26 }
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
        const sc = 0.36 + rng() * 0.26;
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
  stemInst.receiveShadow = true;
  const flowerInst = new THREE.InstancedMesh(flowerBlossomGeo, flowerPetalMat, flowerList.length);
  flowerInst.name = 'wildflowerBlossoms3D';
  flowerInst.castShadow = false; // avoids blotchy shadow-acne dots across sunlit wildflower beds!
  flowerInst.receiveShadow = true;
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
  // 5. CHUNKY 3D EARTH CLODS, ROOTS & EMBEDDED STONES ALONG CUTAWAY CLIFF (1 draw call!)
  // =========================================================================
  const clodGeo = track(new THREE.IcosahedronGeometry(0.18, 1));
  const cPos = clodGeo.attributes.position;
  for (let i = 0; i < cPos.count; i++) {
    const vx = cPos.getX(i), vy = cPos.getY(i), vz = cPos.getZ(i);
    const k = 0.68 + Math.abs(Math.sin(vx * 9 + vz * 7) * Math.cos(vy * 8 - vx * 5)) * 0.58;
    cPos.setXYZ(i, vx * k * 1.15, vy * k * 0.85, vz * k * 1.15);
  }
  clodGeo.computeVertexNormals();
  const clodMat = track(new THREE.MeshStandardMaterial({
    color: 0xffe6cc,
    emissive: 0x1a1109,
    emissiveIntensity: 0.35,
    map: textures.soilColor,
    bumpMap: textures.soilBump,
    bumpScale: 0.22,
    roughness: 0.95,
  }));
  const clods: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  for (let i = 0; i < 140; i++) {
    const a = (i / 140) * Math.PI * 2 + (rng() - 0.5) * 0.04;
    // Tuck chunky cutaway earth & pebble clods tightly along visible front cliff (never protruding onto plate rim!)
    const r = 8.18 + (rng() - 0.45) * 0.22;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (z < -1.8) continue;
    const riv = getRiverSample(x, z);
    if (riv.dist < riv.halfWidth * 1.15) continue;
    const yTop = getTerrainHeight(x, z);
    const fy = 0.18 + rng() * 0.65;
    const py = yTop * (1 - fy) + 0.30 * fy;
    const sc = 0.55 + rng() * 0.72;
    dummy.position.set(x, py, z);
    dummy.rotation.set(rng() * 3, rng() * 6, rng() * 3);
    dummy.scale.set(sc * (0.9 + rng() * 0.45), sc * (0.55 + rng() * 0.40), sc * (0.65 + rng() * 0.35));
    dummy.updateMatrix();
    const isStoneFleck = rng() > 0.76;
    // Bright multipliers so map(soilColor) * instanceColor reads as warm umber earth & tan roots!
    const col = isStoneFleck
      ? new THREE.Color().setHSL(0.11, 0.14, 0.68 + rng() * 0.22)
      : new THREE.Color().setHSL(0.08 + rng() * 0.03, 0.32 + rng() * 0.16, 0.56 + rng() * 0.26);
    clods.push({ mat: dummy.matrix.clone(), col });
  }
  const clodInst = new THREE.InstancedMesh(clodGeo, clodMat, clods.length);
  clodInst.name = 'soilCutawayClods';
  clodInst.castShadow = true;
  clodInst.receiveShadow = true;
  clods.forEach((c, i) => {
    clodInst.setMatrixAt(i, c.mat);
    clodInst.setColorAt(i, c.col);
  });
  clodInst.instanceMatrix.needsUpdate = true;
  if (clodInst.instanceColor) clodInst.instanceColor.needsUpdate = true;
  scene.add(clodInst);
}
