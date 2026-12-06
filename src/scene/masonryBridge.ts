// Continuous sculpted 3D stone-arch bridge geometry generator.
import * as THREE from 'three';
import { fbm2D } from './noise';
import { evalStoneCourse, weldSmoothGeometry } from './masonrySculpt';

export function createSculptedArchBridgeGeometry(opts: {
  span: number;
  width: number;
  archInnerW: number;
  deckAt: (u: number) => number;
  soffitAt: (u: number) => number;
  paraTopAt: (u: number) => number;
}): THREE.BufferGeometry {
  const { span, width, archInnerW, deckAt, soffitAt, paraTopAt } = opts;
  const halfSpan = span * 0.5;
  const halfW = width * 0.5;
  const paraT = 0.17; // parapet wall thickness

  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const pushVert = (x: number, y: number, z: number, cr: number, cg: number, cb: number) => {
    const idx = positions.length / 3;
    positions.push(x, y, z);
    colors.push(cr, cg, cb);
    return idx;
  };

  // Helper: stone-displaced color & micro-relief for any point on bridge masonry
  const stoneSample = (
    uStone: number, vStone: number,
    worldX: number, worldY: number, worldZ: number,
    upWeight: number,
    isVoussoir = false,
    seed = 441
  ): { disp: number; r: number; g: number; b: number } => {
    const sc = evalStoneCourse(
      uStone,
      vStone,
      isVoussoir ? 0.11 : 0.072,
      isVoussoir ? 0.12 : 0.145,
      seed
    );
    // Kept low: at 0.017 each wall stone bulged like a cushion at walking distance.
    const disp = (sc.height - 0.35) * (isVoussoir ? 0.014 : 0.009);
    // Pure continuous 3D position-based weathering + damp water-line darkening near the river springing!
    const stoneVar = 0.80 + 0.16 * fbm2D(worldX * 2.4 + worldZ * 2.1, worldY * 2.8 + 1.3, 2, seed + 41);
    const waterDamp = Math.max(0, Math.min(1, (0.28 - worldY) / 0.45));
    const dampMul = 1.0 - waterDamp * 0.34;
    let r = (stoneVar + sc.warm * 0.55) * dampMul;
    let g = (stoneVar + sc.warm * 0.25) * dampMul;
    let b = (stoneVar - sc.warm * 0.35 - 0.015) * (dampMul + waterDamp * 0.04);

    // Gentle organic damp moss patina near waterline & parapet base (subtle — 3D ivy & stone copings carry the silhouette!)
    const uSpan = (worldX + halfSpan) / span;
    const pTop = paraTopAt(Math.max(0, Math.min(1, uSpan)));
    const nearTop = Math.max(0, 1 - Math.abs(pTop - worldY) / 0.22);
    const mNoise = fbm2D(worldX * 2.8 + worldZ * 1.9, worldY * 3.2 + 4.1, 3, seed + 67);
    const mossK = Math.max(0, Math.min(0.28, (mNoise - 0.36) * (nearTop * 0.55 + waterDamp * 0.72 + upWeight * 0.14)));
    r = r * (1 - mossK) + 0.34 * mossK;
    g = g * (1 - mossK) + 0.46 * mossK;
    b = b * (1 - mossK) + 0.20 * mossK;
    return { disp, r, g, b };
  };

  const addGridPatch = (
    nu: number,
    nv: number,
    evalPt: (iu: number, iv: number) => { x: number; y: number; z: number; r: number; g: number; b: number },
    flip = false
  ) => {
    const base = positions.length / 3;
    for (let iv = 0; iv <= nv; iv++) {
      for (let iu = 0; iu <= nu; iu++) {
        const p = evalPt(iu / nu, iv / nv);
        pushVert(p.x, p.y, p.z, p.r, p.g, p.b);
      }
    }
    const stride = nu + 1;
    for (let iv = 0; iv < nv; iv++) {
      for (let iu = 0; iu < nu; iu++) {
        const a = base + iv * stride + iu;
        const b = a + 1;
        const c = a + stride + 1;
        const d = a + stride;
        if (!flip) {
          indices.push(a, b, c, a, c, d);
        } else {
          indices.push(a, c, b, a, d, c);
        }
      }
    }
  };

  const bottomLimitAt = (x: number) => {
    if (Math.abs(x) < archInnerW) {
      const au = (x + archInnerW) / (archInnerW * 2);
      return soffitAt(au);
    }
    return -0.38;
  };

  // 1. Front (+Z) & Back (-Z) FULL-HEIGHT sculpted spandrel + parapet facades (matched nu=64 -> welded parapet crest!)
  const nuWall = 64, nvWall = 26;
  for (const side of [1, -1]) {
    addGridPatch(
      nuWall,
      nvWall,
      (fu, fv) => {
        const x = -halfSpan + fu * span;
        const yBot = bottomLimitAt(x);
        const yTop = paraTopAt(fu);
        const y = yBot + fv * (yTop - yBot);

        // Detect radial voussoir ring hugging the open semicircular arch!
        let isVoussoir = false;
        let uS = x, vS = y;
        if (Math.abs(x) < archInnerW + 0.08) {
          const au = Math.max(0, Math.min(1, (x + archInnerW) / (archInnerW * 2)));
          const sY = soffitAt(au);
          if (y - sY < 0.16 && y >= sY - 0.02) {
            isVoussoir = true;
            uS = au * archInnerW * 2.4;
            vS = (y - sY) * 1.1;
          }
        }
        const st = stoneSample(uS, vS, x, y, side * halfW, fv > 0.88 ? 0.35 : 0.05, isVoussoir, side > 0 ? 441 : 449);
        // Taper displacement smoothly to 0 along patch boundary seams + roll top shoulder inward slightly for rounded coping!
        const seamFade = Math.min(1, Math.min(fv, 1 - fv) * 10) * Math.min(1, Math.min(fu, 1 - fu) * 24);
        const crestBevel = fv > 0.94 ? Math.pow((fv - 0.94) / 0.06, 2) * 0.012 : 0;
        const z = side * (halfW - crestBevel + st.disp * seamFade);
        return { x, y, z, r: st.r, g: st.g, b: st.b };
      },
      side < 0
    );
  }

  // 2. Sculpted curved parapet TOP coping crests (welded seamlessly to front & inner walls at nu=64!)
  for (const side of [1, -1]) {
    const zOuter = side * (halfW - 0.012);
    const zInner = side * (halfW - paraT + 0.012);
    addGridPatch(
      64,
      6,
      (fu, fv) => {
        const x = -halfSpan + fu * span;
        const z = zInner + fv * (zOuter - zInner);
        const yBase = paraTopAt(fu);
        // Smooth rounded coping crown meeting both walls continuously
        const crown = Math.sin(fv * Math.PI) * 0.010;
        const seamFade = Math.sin(fv * Math.PI) * Math.min(1, Math.min(fu, 1 - fu) * 24);
        const st = stoneSample(x, z * 1.4, x, yBase, z, 0.35, false, 461);
        return { x, y: yBase + crown + st.disp * 0.85 * seamFade, z, r: st.r, g: st.g, b: st.b };
      },
      side > 0
    );

    // Inner roadway-facing parapet wall (matched nu=64 -> welded seamlessly to BOTH the curved curb fillet below AND the parapet crest above!)
    const curbFilletR = 0.058;
    const roadInnerW = halfW - paraT;
    addGridPatch(
      64,
      10,
      (fu, fv) => {
        const x = -halfSpan + fu * span;
        const yBot = deckAt(fu) + curbFilletR;
        const yTop = paraTopAt(fu);
        const y = yBot + fv * (yTop - yBot);
        const seamFade = Math.min(1, Math.min(fv, 1 - fv) * 8) * Math.min(1, Math.min(fu, 1 - fu) * 24);
        const crestBevel = fv > 0.92 ? Math.pow((fv - 0.92) / 0.08, 2) * 0.012 : 0;
        const st = stoneSample(x, y, x, y, side * roadInnerW, 0.2, false, 467);
        // Subtle damp gutter shading near the base of the inner parapet wall matching the curb edge identically
        const baseGutter = Math.pow(1 - fv, 3.0) * 0.24;
        const r = st.r * (1 - baseGutter) + 0.36 * baseGutter;
        const g = st.g * (1 - baseGutter) + 0.44 * baseGutter;
        const b = st.b * (1 - baseGutter) + 0.20 * baseGutter;
        return { x, y, z: side * (roadInnerW + crestBevel) - side * st.disp * 0.75 * seamFade, r, g, b };
      },
      side > 0
    );
  }

  // 3. Sculpted weathered cobblestone arched ROADWAY deck with smooth coved stone curb fillets welded 1:1 to inner parapet walls!
  // Eliminates the sharp 90-degree T-intersection & chopped flagstone seam along both bridge edges!
  const curbFilletR = 0.058;
  const roadInnerW = halfW - paraT;
  const flatHalfW = Math.max(0.08, roadInnerW - curbFilletR);
  addGridPatch(
    64,
    20,
    (fu, fv) => {
      const x = -halfSpan + fu * span;
      const s = fv * 2 - 1; // -1 .. +1
      const sgn = s < 0 ? -1 : 1;
      const a = Math.abs(s);
      const flatSplit = 0.74;
      let z: number;
      let y = deckAt(fu);
      let filletT = 0;

      if (a <= flatSplit) {
        z = sgn * (a / flatSplit) * flatHalfW;
      } else {
        filletT = (a - flatSplit) / (1 - flatSplit); // 0 -> 1 smoothly curving up into inner parapet wall!
        const theta = filletT * Math.PI * 0.5;
        z = sgn * (flatHalfW + Math.sin(theta) * curbFilletR);
        y += (1 - Math.cos(theta)) * curbFilletR;
      }

      const sc = evalStoneCourse(x, z, 0.125, 0.135, 487);
      // Taper roadway cobble relief cleanly to 0 right at the welded wall joint (filletT -> 1)
      const cobbleFade = Math.max(0, 1 - filletT * filletT);
      const cobble = (sc.height - 0.35) * 0.008 * cobbleFade;
      y += cobble;

      // Harmonized warm weathered stone roadway blending smoothly into the inner parapet wall's exact color at filletT=1!
      const wallSt = stoneSample(x, y, x, y, sgn * roadInnerW, 0.2, false, 467);
      const wallGutter = 0.24;
      const wR = wallSt.r * (1 - wallGutter) + 0.36 * wallGutter;
      const wG = wallSt.g * (1 - wallGutter) + 0.44 * wallGutter;
      const wB = wallSt.b * (1 - wallGutter) + 0.20 * wallGutter;

      const curbMoss = Math.pow(a, 2.6) * 0.34;
      const base = (0.72 + sc.shade * 0.20) * (1 - sc.mortar * 0.24);
      let r = (base + 0.03) * (1 - curbMoss) + 0.34 * curbMoss;
      let g = (base + 0.01) * (1 - curbMoss) + 0.44 * curbMoss;
      let b = (base - 0.04) * (1 - curbMoss) + 0.18 * curbMoss;

      // Seamless color & AO transition right into the welded inner parapet base!
      const blendToWall = filletT * filletT * (3 - 2 * filletT);
      r = r * (1 - blendToWall) + wR * blendToWall;
      g = g * (1 - blendToWall) + wG * blendToWall;
      b = b * (1 - blendToWall) + wB * blendToWall;

      return { x, y, z, r, g, b };
    },
    true
  );

  // 4. Sculpted stone ARCH BARREL VAULT underside (watertight mossy stone underside — ZERO black arch wedge!)
  addGridPatch(
    42,
    12,
    (fu, fv) => {
      const x = -archInnerW + fu * archInnerW * 2;
      const z = -halfW + fv * width;
      const yBase = soffitAt(fu);
      const sc = evalStoneCourse(fu * archInnerW * 2.4, z, 0.12, 0.16, 499);
      const damp = 0.62 + 0.20 * sc.shade;
      const seamFade = Math.sin(fv * Math.PI) * Math.sin(fu * Math.PI);
      return {
        x,
        y: yBase - (sc.height - 0.35) * 0.014 * seamFade,
        z,
        r: damp * 0.88,
        g: damp * 0.90,
        b: damp * 0.86,
      };
    },
    false
  );

  // 5. End abutment vertical caps (-halfSpan & +halfSpan) closing the bridge ends completely watertight!
  for (const endSign of [-1, 1]) {
    const xEnd = endSign * halfSpan;
    const fu = endSign < 0 ? 0 : 1;
    // Lower abutment below deck
    addGridPatch(
      12,
      10,
      (fz, fy) => {
        const z = -halfW + fz * width;
        const y = -0.38 + fy * (deckAt(fu) + 0.38);
        const st = stoneSample(z, y, xEnd, y, z, 0.1, false, 503);
        return { x: xEnd + endSign * st.disp * 0.7, y, z, r: st.r, g: st.g, b: st.b };
      },
      endSign > 0
    );
    // Parapet end faces at each end
    for (const side of [-1, 1]) {
      const zA = side > 0 ? halfW - paraT : -halfW;
      const zB = side > 0 ? halfW : -halfW + paraT;
      addGridPatch(
        4,
        8,
        (fz, fy) => {
          const z = zA + fz * (zB - zA);
          const y = deckAt(fu) + fy * (paraTopAt(fu) - deckAt(fu));
          const st = stoneSample(z, y, xEnd, y, z, 0.2, false, 509);
          return { x: xEnd + endSign * st.disp * 0.7, y, z, r: st.r, g: st.g, b: st.b };
        },
        endSign > 0
      );
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  return weldSmoothGeometry(geo, 3e-4);
}

/**
 * Builds a high-subdivision 3D stepped-shingle cottage roof slab with organically sculpted
 * low-profile velvety moss blankets blended directly into the mesh surface (ZERO broccoli balls!).
 */
