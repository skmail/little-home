// Sculptural organic-modernist geometry helpers: rounded slabs, curved glass, brise-soleil, green roofs, doors.
import * as THREE from 'three';

export type Pt2 = [number, number];

export interface GreenRoofBed {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  y: number;
  density: number;
  poly: Pt2[];
}

export interface ModernHelperCtx {
  group: THREE.Group;
  track: <T extends { dispose: () => void }>(obj: T) => T;
  concreteMat: THREE.Material;
  steelMat: THREE.Material;
  glassMat: THREE.Material;
  balconyGlassMat: THREE.Material;
  walnutDoorMat: THREE.Material;
  roofSoilMat: THREE.Material;
  brassHardwareMat: THREE.Material;
  addBox: (
    x0: number, y0: number, z0: number,
    x1: number, y1: number, z1: number,
    mat: THREE.Material,
    castShadow?: boolean,
    receiveShadow?: boolean
  ) => THREE.Mesh;
}

export function createModernGeometryHelpers(ctx: ModernHelperCtx) {
  const {
    group, track, concreteMat, steelMat, glassMat, balconyGlassMat,
    walnutDoorMat, roofSoilMat, brassHardwareMat, addBox,
  } = ctx;
  // =========================================================================
  // 1b. SCULPTURAL ORGANIC-MODERNIST GEOMETRY HELPERS (SMOOTH CURVES & BEVELS!)
  // =========================================================================
  type Pt2 = [number, number];

  /** Generates a smooth 2D polygon for a rectangle with independent corner radii [rTL(x0,z0), rTR(x1,z0), rBR(x1,z1), rBL(x0,z1)]. */
  const makeRoundedRectPts = (
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    radii: [number, number, number, number],
    segsPerCorner = 10
  ): Pt2[] => {
    const maxR = Math.min((x1 - x0) * 0.48, (z1 - z0) * 0.48);
    const [rTL, rTR, rBR, rBL] = radii.map(r => Math.max(0.005, Math.min(r, maxR)));
    const pts: Pt2[] = [];
    const addArc = (cx: number, cz: number, r: number, a0: number, a1: number) => {
      for (let i = 0; i <= segsPerCorner; i++) {
        const a = a0 + (a1 - a0) * (i / segsPerCorner);
        pts.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]);
      }
    };
    // Clockwise in (x, z) -> CCW in Shape(x, z) after ExtrudeGeometry rotateX(+PI/2)
    addArc(x0 + rTL, z0 + rTL, rTL, Math.PI, Math.PI * 1.5);
    addArc(x1 - rTR, z0 + rTR, rTR, Math.PI * 1.5, Math.PI * 2.0);
    addArc(x1 - rBR, z1 - rBR, rBR, 0, Math.PI * 0.5);
    addArc(x0 + rBL, z1 - rBL, rBL, Math.PI * 0.5, Math.PI);
    return pts;
  };

  const applyWorldMeterUVs = (geo: THREE.BufferGeometry, uvScale = 0.68) => {
    if (!geo.attributes.normal) geo.computeVertexNormals();
    const pos = geo.attributes.position;
    const norm = geo.attributes.normal;
    const uv = geo.attributes.uv;
    if (!uv) return;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i);
      const py = pos.getY(i);
      const pz = pos.getZ(i);
      const nx = Math.abs(norm.getX(i));
      const ny = Math.abs(norm.getY(i));
      if (ny > 0.55) {
        uv.setXY(i, px * uvScale, pz * uvScale);
      } else if (nx > 0.70) {
        uv.setXY(i, pz * uvScale, py * uvScale);
      } else {
        uv.setXY(i, (px + pz * 0.65) * uvScale, py * uvScale);
      }
    }
    uv.needsUpdate = true;
  };

  const pointInPoly2D = (px: number, pz: number, poly: Pt2[]): boolean => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, zi] = poly[i];
      const [xj, zj] = poly[j];
      if ((zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi) {
        inside = !inside;
      }
    }
    return inside;
  };

  /**
   * Extrudes a smooth 2D organic contour `outerPts` (optional `holePts`) across EXACT `[yBot, yTop]`
   * with silky multi-segment beveled bullnose architectural edges and physical world-meter UVs!
   */
  const addOrganicSlab = (
    outerPts: Pt2[],
    yBot: number,
    yTop: number,
    mat: THREE.Material,
    opts: {
      holePts?: Pt2[];
      bevelSize?: number;
      bevelThick?: number;
      bevelSegments?: number;
      castShadow?: boolean;
      receiveShadow?: boolean;
      uvScale?: number;
    } = {}
  ): THREE.Mesh => {
    const hTotal = Math.max(0.012, yTop - yBot);
    const bevelT = Math.min(opts.bevelThick ?? 0.018, hTotal * 0.36);
    const bevelS = opts.bevelSize ?? bevelT * 0.9;
    const depth = Math.max(0.004, hTotal - bevelT * 2);
    const shape = new THREE.Shape();
    outerPts.forEach(([x, z], idx) => (idx === 0 ? shape.moveTo(x, z) : shape.lineTo(x, z)));
    shape.closePath();
    if (opts.holePts && opts.holePts.length >= 3) {
      const hole = new THREE.Path();
      // Opposite winding for hole
      for (let i = opts.holePts.length - 1; i >= 0; i--) {
        const [x, z] = opts.holePts[i];
        if (i === opts.holePts.length - 1) hole.moveTo(x, z);
        else hole.lineTo(x, z);
      }
      hole.closePath();
      shape.holes.push(hole);
    }
    const geo = track(
      new THREE.ExtrudeGeometry(shape, {
        depth,
        bevelEnabled: bevelT > 0.001,
        bevelSize: bevelS,
        bevelThickness: bevelT,
        bevelSegments: opts.bevelSegments ?? 3,
        curveSegments: 12,
      })
    );
    geo.rotateX(Math.PI * 0.5);
    geo.translate(0, yTop - bevelT, 0);
    applyWorldMeterUVs(geo, opts.uvScale ?? 0.68);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = opts.castShadow ?? true;
    mesh.receiveShadow = opts.receiveShadow ?? true;
    group.add(mesh);
    return mesh;
  };

  /**
   * Builds a sweeping curved ribbon mesh (e.g. curved architectural glass, continuous curved track, or curved balustrade pane)
   * following an open 2D polyline `pts` across `[yBot, yTop]` with exact thickness `halfT * 2`.
   */
  const addCurvedRibbon = (
    pts: Pt2[],
    yBot: number,
    yTop: number,
    halfT: number,
    mat: THREE.Material,
    opts: { castShadow?: boolean; receiveShadow?: boolean; renderOrder?: number } = {}
  ): THREE.Mesh => {
    const leftPts: Pt2[] = [];
    const rightPts: Pt2[] = [];
    for (let i = 0; i < pts.length; i++) {
      const pPrev = pts[Math.max(0, i - 1)];
      const pNext = pts[Math.min(pts.length - 1, i + 1)];
      let tx = pNext[0] - pPrev[0];
      let tz = pNext[1] - pPrev[1];
      const len = Math.hypot(tx, tz) || 1;
      tx /= len;
      tz /= len;
      const nx = -tz;
      const nz = tx;
      leftPts.push([pts[i][0] + nx * halfT, pts[i][1] + nz * halfT]);
      rightPts.push([pts[i][0] - nx * halfT, pts[i][1] - nz * halfT]);
    }
    const ring: Pt2[] = [...leftPts, ...rightPts.reverse()];
    const m = addOrganicSlab(ring, yBot, yTop, mat, {
      bevelSize: 0,
      bevelThick: 0,
      castShadow: opts.castShadow ?? false,
      receiveShadow: opts.receiveShadow ?? false,
    });
    if (opts.renderOrder !== undefined) m.renderOrder = opts.renderOrder;
    return m;
  };

  /**
   * Builds a smooth curved panoramic glass curtain wall arc (`cx, cz, radius, ang0..ang1`) with bent sill/head tracks,
   * curved glass ribbon, and slim cylindrical anodized vertical mullions!
   */
  const addCurvedGlassArc = (
    cx: number,
    cz: number,
    radius: number,
    ang0: number,
    ang1: number,
    y0: number,
    y1: number,
    mullions: number
  ) => {
    const segs = 16;
    // Tracks meet straight sill/head tracks seamlessly (4mm clear -> zero notch, zero coplanar overlap);
    // curved glass pane clears the straight wall's end mullions (18mm clear).
    const padTrackA = 0.004 / Math.max(0.25, radius);
    const padGlassA = 0.018 / Math.max(0.25, radius);
    const trackPts: Pt2[] = [];
    const glassPts: Pt2[] = [];
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const aT = ang0 + padTrackA + (ang1 - ang0 - padTrackA * 2) * t;
      trackPts.push([cx + Math.cos(aT) * radius, cz + Math.sin(aT) * radius]);
      const aG = ang0 + padGlassA + (ang1 - ang0 - padGlassA * 2) * t;
      glassPts.push([cx + Math.cos(aG) * radius, cz + Math.sin(aG) * radius]);
    }
    addCurvedRibbon(trackPts, y0, y0 + 0.038, 0.036, steelMat, { castShadow: true, receiveShadow: true });
    addCurvedRibbon(trackPts, y1 - 0.042, y1, 0.036, steelMat, { castShadow: true, receiveShadow: true });
    addCurvedRibbon(glassPts, y0 + 0.042, y1 - 0.046, 0.006, glassMat, { renderOrder: 3 });
    const hMul = y1 - y0 - 0.088;
    const yMid = (y0 + 0.042 + y1 - 0.046) * 0.5;
    // Skip endpoint mullions (i=0 & i=mullions) because adjacent straight curtain walls already provide end posts!
    for (let i = 1; i < mullions; i++) {
      const a = ang0 + (ang1 - ang0) * (i / mullions);
      const mx = cx + Math.cos(a) * radius;
      const mz = cz + Math.sin(a) * radius;
      const post = new THREE.Mesh(track(new THREE.CylinderGeometry(0.016, 0.016, hMul, 10)), steelMat);
      post.position.set(mx, yMid, mz);
      post.castShadow = true;
      group.add(post);
    }
  };

  /**
   * Builds a continuous curved smoked-glass balcony balustrade following ANY smooth 2D polyline `pts`,
   * with a continuous bent tubular dark-steel handrail, continuous bent floor shoe, and slim round stanchions!
   */
  const addCurvedGlassBalustrade = (pts: Pt2[], baseYLocal: number, railH = 0.36, postCount = 6) => {
    // Continuous curved laminated smoked-glass sheet
    addCurvedRibbon(pts, baseYLocal + 0.022, baseYLocal + railH - 0.028, 0.005, balconyGlassMat, { renderOrder: 4 });
    // Continuous bent tubular top handrail & floor shoe (ZERO miter joints or corner boxes!)
    const topPts = pts.map(([x, z]) => new THREE.Vector3(x, baseYLocal + railH - 0.012, z));
    const botPts = pts.map(([x, z]) => new THREE.Vector3(x, baseYLocal + 0.014, z));
    const topCurve = new THREE.CatmullRomCurve3(topPts, false, 'centripetal', 0.25);
    const botCurve = new THREE.CatmullRomCurve3(botPts, false, 'centripetal', 0.25);
    const topTube = new THREE.Mesh(track(new THREE.TubeGeometry(topCurve, Math.max(24, pts.length * 2), 0.012, 8, false)), steelMat);
    topTube.castShadow = true;
    group.add(topTube);
    const botTube = new THREE.Mesh(track(new THREE.TubeGeometry(botCurve, Math.max(24, pts.length * 2), 0.010, 8, false)), steelMat);
    group.add(botTube);
    // Slim cylindrical anodized stanchions evenly spaced along the curve
    for (let i = 0; i <= postCount; i++) {
      const p = topCurve.getPoint(i / postCount);
      const post = new THREE.Mesh(track(new THREE.CylinderGeometry(0.0085, 0.0085, railH - 0.024, 8)), steelMat);
      post.position.set(p.x, baseYLocal + railH * 0.5, p.z);
      post.castShadow = true;
      group.add(post);
    }
  };

  /**
   * Sculptural curved oiled-walnut vertical architectural brise-soleil louver fins along a 2D curve!
   */
  const addCurvedTimberLouvers = (pts: Pt2[], y0: number, y1: number, count: number, finW = 0.024, finD = 0.072) => {
    const curve = new THREE.CatmullRomCurve3(pts.map(([x, z]) => new THREE.Vector3(x, 0, z)));
    const h = y1 - y0;
    const cy = (y0 + y1) * 0.5;
    for (let i = 0; i <= count; i++) {
      const u = i / count;
      const p = curve.getPoint(u);
      const tang = curve.getTangent(u);
      const ang = Math.atan2(tang.x, tang.z);
      const fin = new THREE.Mesh(track(new THREE.BoxGeometry(finD, h, finW)), walnutDoorMat);
      fin.position.set(p.x, cy, p.z);
      fin.rotation.y = ang;
      fin.castShadow = true;
      fin.receiveShadow = true;
      group.add(fin);
    }
  };

  // Helper: organic curved green-roof parapet tray (ONE continuous beveled concrete ring — zero boxy corner seams!)
  interface GreenRoofBed {
    x0: number;
    x1: number;
    z0: number;
    z1: number;
    poly: Pt2[];
    y: number;
    density: number;
  }
  const greenBeds: GreenRoofBed[] = [];

  const addOrganicGreenRoof = (
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    radii: [number, number, number, number],
    slabBotY: number,
    copingTopY: number,
    lipT = 0.14,
    density = 1.0
  ) => {
    const soilY = copingTopY - 0.095;
    const outerPts = makeRoundedRectPts(x0, z0, x1, z1, radii, 10);
    const innerRadii: [number, number, number, number] = [
      Math.max(0.04, radii[0] - lipT),
      Math.max(0.04, radii[1] - lipT),
      Math.max(0.04, radii[2] - lipT),
      Math.max(0.04, radii[3] - lipT),
    ];
    const holePts = makeRoundedRectPts(x0 + lipT, z0 + lipT, x1 - lipT, z1 - lipT, innerRadii, 10);
    // ONE continuous seamless beveled concrete parapet ring from slabBotY all the way to copingTopY (ZERO horizontal seam!)
    addOrganicSlab(outerPts, slabBotY, copingTopY, concreteMat, {
      holePts,
      bevelSize: 0.018,
      bevelThick: 0.020,
    });
    // Interior waterproof roof deck slab cleanly nested INSIDE the parapet ring (zero coplanar contact!)
    const deckInset = lipT + 0.020;
    const deckRadii: [number, number, number, number] = [
      Math.max(0.03, radii[0] - deckInset),
      Math.max(0.03, radii[1] - deckInset),
      Math.max(0.03, radii[2] - deckInset),
      Math.max(0.03, radii[3] - deckInset),
    ];
    const deckPts = makeRoundedRectPts(x0 + deckInset, z0 + deckInset, x1 - deckInset, z1 - deckInset, deckRadii, 10);
    addOrganicSlab(deckPts, slabBotY + 0.004, soilY - 0.008, concreteMat, {
      bevelSize: 0.0,
      bevelThick: 0.0,
    });
    // Recessed dark soil bed cleanly seated above the roof deck slab
    const soilInset = lipT + 0.022;
    const soilRadii: [number, number, number, number] = [
      Math.max(0.03, radii[0] - soilInset),
      Math.max(0.03, radii[1] - soilInset),
      Math.max(0.03, radii[2] - soilInset),
      Math.max(0.03, radii[3] - soilInset),
    ];
    const soilPts = makeRoundedRectPts(x0 + soilInset, z0 + soilInset, x1 - soilInset, z1 - soilInset, soilRadii, 10);
    addOrganicSlab(soilPts, soilY - 0.004, soilY + 0.025, roofSoilMat, {
      bevelSize: 0.0,
      bevelThick: 0.0,
      castShadow: false,
      receiveShadow: true,
    });
    const tuftInset = lipT + 0.065;
    const tuftRadii: [number, number, number, number] = [
      Math.max(0.02, radii[0] - tuftInset),
      Math.max(0.02, radii[1] - tuftInset),
      Math.max(0.02, radii[2] - tuftInset),
      Math.max(0.02, radii[3] - tuftInset),
    ];
    greenBeds.push({
      x0: x0 + tuftInset,
      x1: x1 - tuftInset,
      z0: z0 + tuftInset,
      z1: z1 - tuftInset,
      poly: makeRoundedRectPts(x0 + tuftInset, z0 + tuftInset, x1 - tuftInset, z1 - tuftInset, tuftRadii, 8),
      y: soilY + 0.026,
      density,
    });
  };

  /**
   * Architectural multi-track sliding glass door + curtain wall assembly along Z = const.
   * When `slidingDoorBay` is set, renders an operable double-track offset sliding patio door leaf
   * with crisp perimeter sash stiles, recessed floor threshold track, and brushed-brass vertical pull handles!
   */
  const addSlidingCurtainWallZ = (
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    z: number,
    bays: number,
    opts: { mullionW?: number; doorBay?: number; doorSlide?: number } = {}
  ) => {
    const mW = opts.mullionW ?? 0.032;
    // Double-track dark aluminum head & recessed sill threshold
    addBox(x0, y0, z - 0.044, x1, y0 + 0.038, z + 0.044, steelMat);
    addBox(x0, y1 - 0.042, z - 0.044, x1, y1, z + 0.044, steelMat);
    // Fixed vertical mullions (clean 2mm vertical inset from head/sill tracks -> ZERO coplanar faces!)
    for (let i = 0; i <= bays; i++) {
      const mx = x0 + ((x1 - x0) * i) / bays;
      addBox(mx - mW * 0.5, y0 + 0.040, z - 0.030, mx + mW * 0.5, y1 - 0.044, z + 0.030, steelMat);
    }
    // Operable offset sliding glass patio door leaf on the outer track!
    const bayW = (x1 - x0) / bays;
    if (opts.doorBay !== undefined) {
      const slide = opts.doorSlide ?? 0.0;
      const dx0 = x0 + opts.doorBay * bayW + slide;
      const dx1 = dx0 + bayW;
      const dz = z + 0.026; // distinct outer track -> zero coplanar overlap!
      const sW = 0.026;
      // 4-sided aluminum sliding door sash frame (rails inset 2mm in Z & 2mm in X/Y -> ZERO coplanar overlap!)
      addBox(dx0, y0 + 0.040, dz - 0.015, dx0 + sW, y1 - 0.044, dz + 0.015, steelMat);
      addBox(dx1 - sW, y0 + 0.040, dz - 0.015, dx1, y1 - 0.044, dz + 0.015, steelMat);
      addBox(dx0 + sW + 0.002, y0 + 0.042, dz - 0.012, dx1 - sW - 0.002, y0 + 0.072, dz + 0.012, steelMat);
      addBox(dx0 + sW + 0.002, y1 - 0.074, dz - 0.012, dx1 - sW - 0.002, y1 - 0.046, dz + 0.012, steelMat);
      // Slim vertical brushed-brass architectural pull handles on BOTH exterior & interior sides of sliding door!
      const hMidY = y0 + (y1 - y0) * 0.44;
      const hX = dx0 + sW + 0.024;
      addBox(hX - 0.008, hMidY - 0.14, dz + 0.026, hX + 0.008, hMidY + 0.14, dz + 0.040, brassHardwareMat, false, false);
      addBox(hX - 0.005, hMidY - 0.11, dz + 0.014, hX + 0.005, hMidY - 0.095, dz + 0.024, brassHardwareMat, false, false);
      addBox(hX - 0.005, hMidY + 0.095, dz + 0.014, hX + 0.005, hMidY + 0.11, dz + 0.024, brassHardwareMat, false, false);
      addBox(hX - 0.008, hMidY - 0.14, dz - 0.040, hX + 0.008, hMidY + 0.14, dz - 0.026, brassHardwareMat, false, false);
      addBox(hX - 0.005, hMidY - 0.11, dz - 0.024, hX + 0.005, hMidY - 0.095, dz - 0.014, brassHardwareMat, false, false);
      addBox(hX - 0.005, hMidY + 0.095, dz - 0.024, hX + 0.005, hMidY + 0.11, dz - 0.014, brassHardwareMat, false, false);
      // Door glass pane
      const dg = addBox(dx0 + sW + 0.002, y0 + 0.074, dz - 0.004, dx1 - sW - 0.002, y1 - 0.076, dz + 0.004, glassMat, false, false);
      dg.renderOrder = 3;
    }
    // Fixed glass sheet on inner track
    const gMesh = addBox(x0 + 0.02, y0 + 0.042, z - 0.016, x1 - 0.02, y1 - 0.046, z - 0.004, glassMat, false, false);
    gMesh.renderOrder = 3;
  };

  const addSlidingCurtainWallX = (
    z0: number,
    z1: number,
    y0: number,
    y1: number,
    x: number,
    bays: number,
    opts: { mullionW?: number; doorBay?: number; doorSlide?: number } = {}
  ) => {
    const mW = opts.mullionW ?? 0.032;
    const slide = opts.doorSlide ?? 0.0;
    const isFlushDoor = opts.doorBay !== undefined && Math.abs(slide) < 0.001;
    addBox(x - 0.044, y0, z0, x + 0.044, y0 + 0.038, z1, steelMat);
    addBox(x - 0.044, y1 - 0.042, z0, x + 0.044, y1, z1, steelMat);
    for (let i = 0; i <= bays; i++) {
      // For a clean flush sliding door, omit the redundant fixed intermediate mullion at the door's inner edge
      // so the door's own meeting stile serves as the single crisp divider (no double black columns!).
      if (isFlushDoor && i > 0 && i < bays && (i === opts.doorBay || i === opts.doorBay! + 1)) continue;
      const mz = z0 + ((z1 - z0) * i) / bays;
      addBox(x - 0.030, y0 + 0.040, mz - mW * 0.5, x + 0.030, y1 - 0.044, mz + mW * 0.5, steelMat);
    }
    const bayW = (z1 - z0) / bays;
    if (opts.doorBay !== undefined) {
      const bayZ0 = z0 + opts.doorBay * bayW;
      const bayZ1 = bayZ0 + bayW;
      const dz0 = isFlushDoor ? (opts.doorBay === 0 ? bayZ0 + mW * 0.5 + 0.002 : bayZ0 - 0.012) : bayZ0 + slide;
      const dz1 = isFlushDoor ? (opts.doorBay === bays - 1 ? bayZ1 - mW * 0.5 - 0.002 : bayZ1 + 0.012) : bayZ1 + slide;
      const dx = x - 0.026;
      const sW = isFlushDoor ? 0.022 : 0.026;
      const halfD = isFlushDoor ? 0.012 : 0.015;
      addBox(dx - halfD, y0 + 0.040, dz0, dx + halfD, y1 - 0.044, dz0 + sW, steelMat);
      addBox(dx - halfD, y0 + 0.040, dz1 - sW, dx + halfD, y1 - 0.044, dz1, steelMat);
      addBox(dx - 0.010, y0 + 0.042, dz0 + sW + 0.002, dx + 0.010, y0 + 0.070, dz1 - sW - 0.002, steelMat);
      addBox(dx - 0.010, y1 - 0.072, dz0 + sW + 0.002, dx + 0.010, y1 - 0.046, dz1 - sW - 0.002, steelMat);
      // Slim vertical brushed-brass pull bars on BOTH exterior & interior sides cleanly clear of standoffs
      const hMidY = y0 + (y1 - y0) * 0.44;
      const hZ = dz1 - sW - 0.024;
      addBox(dx - 0.040, hMidY - 0.14, hZ - 0.008, dx - 0.026, hMidY + 0.14, hZ + 0.008, brassHardwareMat, false, false);
      addBox(dx - 0.024, hMidY - 0.11, hZ - 0.005, dx - 0.014, hMidY - 0.095, hZ + 0.005, brassHardwareMat, false, false);
      addBox(dx - 0.024, hMidY + 0.095, hZ - 0.005, dx - 0.014, hMidY + 0.11, hZ + 0.005, brassHardwareMat, false, false);
      addBox(dx + 0.026, hMidY - 0.14, hZ - 0.008, dx + 0.040, hMidY + 0.14, hZ + 0.008, brassHardwareMat, false, false);
      addBox(dx + 0.014, hMidY - 0.11, hZ - 0.005, dx + 0.024, hMidY - 0.095, hZ + 0.005, brassHardwareMat, false, false);
      addBox(dx + 0.014, hMidY + 0.095, hZ - 0.005, dx + 0.024, hMidY + 0.11, hZ + 0.005, brassHardwareMat, false, false);
      const dg = addBox(dx - 0.004, y0 + 0.072, dz0 + sW + 0.002, dx + 0.004, y1 - 0.074, dz1 - sW - 0.002, glassMat, false, false);
      dg.renderOrder = 3;
      if (isFlushDoor) {
        // Inner fixed glass spans only the non-door bay(s), tucking cleanly behind the door meeting stile!
        for (let b = 0; b < bays; b++) {
          if (b === opts.doorBay) continue;
          const gz0 = b === 0 ? z0 + mW * 0.5 + 0.002 : z0 + b * bayW - 0.008;
          const gz1 = b === bays - 1 ? z1 - mW * 0.5 - 0.002 : z0 + (b + 1) * bayW + 0.008;
          const gBay = addBox(x + 0.004, y0 + 0.042, gz0, x + 0.016, y1 - 0.046, gz1, glassMat, false, false);
          gBay.renderOrder = 3;
        }
        return;
      }
    }
    const gMesh = addBox(x + 0.004, y0 + 0.042, z0 + 0.02, x + 0.016, y1 - 0.046, z1 - 0.02, glassMat, false, false);
    gMesh.renderOrder = 3;
  };



  return {
    greenBeds,
    makeRoundedRectPts,
    pointInPoly2D,
    applyWorldMeterUVs,
    addOrganicSlab,
    addCurvedRibbon,
    addCurvedGlassArc,
    addCurvedGlassBalustrade,
    addCurvedTimberLouvers,
    addOrganicGreenRoof,
    addSlidingCurtainWallZ,
    addSlidingCurtainWallX,
  };
}
