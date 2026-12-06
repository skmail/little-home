// Continuous sculpted 3D stone ruined castle, keep tower, curtain walls, ivy, crag, and stepping rocks.
import * as THREE from 'three';
import { mulberry32 } from '../noise';
import { getTerrainHeight } from '../terrain';
import { LAYOUT } from '../layout';
import { createFracturedRockGeo } from '../triplanarPBR';
import {
  createChiseledStoneBlockGeo,
  createSculptedArchWall,
  createSculptedMasonryBox,
  createStoneFragmentGeo,
} from '../masonrySculpt';
import {
  createAshBedGeo, createCharcoalGeo, createCharredLogGeo, createFireBasketGeo, createForgedLegGeo,
  createSootDecalGeo, topSurfaceSampler, ASH_Y, type DarkSpot,
} from '../brazierSculpt';
import { buildCastleBotanicalIvy } from '../botanicalIvy';
import { createNailHeadGeo, createRustedRingGeo, createRustedStrapGeo, createWornPlankGeo } from '../hatchSculpt';
import { lambertMaterial, standardMaterial, triplanarMaterial } from '../../look/material';
import type { ArchContext } from './materials';

export function* buildRuinedCastle(ctx: ArchContext, root: THREE.Group): Generator<void, THREE.Group, void> {
  const { textures, track, sculptedMasonryMat, trimStoneMat, darkRecessMat, roofFlockGeo, roofFlockMat, ironMat } = ctx;
  const dummy = new THREE.Object3D();
  let castleRef: THREE.Group | null = null;

  // =========================================================================
  // 5. CONTINUOUS SCULPTED 3D STONE RUINED CASTLE + OPEN COBBLED COURTYARD + MOSSY CRAG
  // =========================================================================
  // Watertight displaced stone masonry walls, hollow arched gateway, open sky-lit mossy flagstone keep
  // & courtyard floors with fallen stone rubble (ZERO brown filler boxes, ZERO brick gaps!)
  const castle = new THREE.Group();
  castleRef = castle;
  castle.name = 'castle';
  const cX = LAYOUT.castle.x, cZ = LAYOUT.castle.z;
  const cBaseY = LAYOUT.castle.baseY;
  castle.position.set(cX, cBaseY, cZ);
  castle.rotation.y = LAYOUT.castle.rotY;
  castle.scale.setScalar(LAYOUT.castle.scale);

  const cRng = mulberry32(9317);
  let wallSeed = 800;
  const addSculptedWall = (
    name: string,
    cx: number, cy: number, cz: number,
    w: number, h: number, d: number,
    opts: {
      ruinTop?: boolean; courseH?: number; mossTop?: number; relief?: number;
      // A course frame shared with neighbours, so the sculpted courses run on across the pieces
      // (parapet belt into merlons). The texture already does: the castle merge puts every piece in castle space.
      frame?: { origin: THREE.Vector3; seed: number }; flatBottom?: boolean;
      // Footprints [x0, z0, x1, z1] in the castle frame of pieces standing on this one.
      crispTop?: ReadonlyArray<readonly [number, number, number, number]>;
      footTuck?: readonly [number, number];
      stepDens?: number;
      crown?: boolean;
    } = {}
  ) => {
    const f = opts.frame;
    const off = f ? [cx - f.origin.x, cy - f.origin.y, cz - f.origin.z] as const : undefined;
    const geo = track(createSculptedMasonryBox(w, h, d, {
      courseH: opts.courseH ?? 0.095,
      stoneW: 0.165,
      relief: opts.relief ?? 0.022,
      ruinTop: opts.ruinTop ?? false,
      mossTop: opts.mossTop ?? 0.50,
      seed: wallSeed++,
      stepDens: opts.stepDens ?? 0.044,
      frame: off,
      courseSeed: f?.seed,
      flatBottom: opts.flatBottom,
      footTuck: opts.footTuck,
      crispTop: opts.crispTop?.map(([ax, az, bx, bz]) => [ax - cx, az - cz, bx - cx, bz - cz] as const),
      crown: opts.crown,
    }));
    const mesh = new THREE.Mesh(geo, sculptedMasonryMat);
    mesh.name = name;
    mesh.position.set(cx, cy, cz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    castle.add(mesh);
    return mesh;
  };

  // Sculpted weathered stone foundation plinth + open courtyard floor (flush with front gate wall, no sticking-out porch slab!)
  addSculptedWall('foundationPlinth', 0.0, -0.34, -0.02, 2.24, 0.72, 1.88, { courseH: 0.085, mossTop: 0.58, relief: 0.016 });

  // === 1. TALL CENTRAL SQUARE KEEP TOWER (TRUE HOLLOW ARCHED WINDOWS + OVERHANGING CORNICE + STEPPED MERLONS!) ===
  const keepX = 0.04, keepZ = -0.38;
  const keepW = 1.14, keepH = 2.16, keepD = 1.08;
  const kt = 0.22;
  // Front keep wall: hollow arched courtyard doorway + REAL HOLLOW ARCHED LANCET WINDOW cut right through the 22cm stone!
  const keepFrontGeo = track(createSculptedArchWall(
    keepW, keepH, kt, 0.20, 0.44, 831, undefined,
    [{ x: -0.16, y: 1.54, w: 0.145, h: 0.29 }]
  ));
  const keepFrontMesh = new THREE.Mesh(keepFrontGeo, sculptedMasonryMat);
  keepFrontMesh.name = 'keepFrontWall';
  keepFrontMesh.position.set(keepX, 0.0, keepZ + keepD * 0.5 - kt * 0.5);
  keepFrontMesh.castShadow = true;
  keepFrontMesh.receiveShadow = true;
  castle.add(keepFrontMesh);
  // Right keep wall: REAL HOLLOW ARCHED LANCET WINDOW so golden sunlight pours INSIDE the upper keep chamber!
  const keepRightGeo = track(createSculptedArchWall(
    keepD - kt * 1.9, keepH, kt, 0, 0, 837, undefined,
    [{ x: -0.06, y: 1.54, w: 0.14, h: 0.28 }]
  ));
  keepRightGeo.rotateY(Math.PI / 2);
  const keepRightMesh = new THREE.Mesh(keepRightGeo, sculptedMasonryMat);
  keepRightMesh.name = 'keepRightWall';
  keepRightMesh.position.set(keepX + keepW * 0.5 - kt * 0.5, 0.0, keepZ);
  keepRightMesh.castShadow = true;
  keepRightMesh.receiveShadow = true;
  castle.add(keepRightMesh);
  yield; // a repaint point (each half ~50 ms on a 4x throttled CPU, measured 2026-12-04)

  // Rear & left keep walls (full height, forming a hollow sunlit upper chamber behind the lancet windows!)
  addSculptedWall('keepRearWall', keepX, keepH * 0.5, keepZ - keepD * 0.5 + kt * 0.5, keepW, keepH, kt, { courseH: 0.072, mossTop: 0.42, relief: 0.016 });
  addSculptedWall('keepLeftWall', keepX - keepW * 0.5 + kt * 0.5, keepH * 0.5, keepZ, kt, keepH, keepD - kt * 1.9, { courseH: 0.072, mossTop: 0.42, relief: 0.016 });
  // Interior stone floor inside upper keep chamber (y = 1.24) so light entering through the right window bounces warmly inside!
  addSculptedWall('keepChamberFloor', keepX, 1.20, keepZ, keepW - kt * 1.92, 0.10, keepD - kt * 1.92, { courseH: 0.072, mossTop: 0.0, relief: 0.010 });

  // Recessed paved flat stone keep roof terrace (matching reference where flat stone roof sits just inside battlements!)
  const keepRoof = addSculptedWall('keepRoof', keepX, keepH - 0.14, keepZ, keepW - kt * 1.82, 0.16, keepD - kt * 1.82, { courseH: 0.072, mossTop: 0.18, relief: 0.012 });
  // Dark shadowed lower keep chamber ONLY behind the lower arched doorway (leaves upper window chamber 100% hollow & sunlit!)
  const keepInteriorDark = new THREE.Mesh(
    track(new THREE.BoxGeometry(keepW - kt * 2.08, 0.82, keepD - kt * 2.08)),
    darkRecessMat
  );
  keepInteriorDark.name = 'keepDarkInterior';
  keepInteriorDark.position.set(keepX, 0.41, keepZ - 0.04);
  castle.add(keepInteriorDark);

  const ov = 0.068; // parapet steps outward 6.8cm past the lower keep shaft on all 4 sides!

  // === STEPPED L-SHAPED MEDIEVAL KEEP BATTLEMENTS (aligned flush with overhanging parapet belt, matching reference!) ===
  // Uses rough sculpted weathered stone courses (NO flat smooth green lids!), with corner merlons stepping down cleanly!
  const pX = keepW * 0.5 + ov - 0.13;
  const pZ = keepD * 0.5 + ov - 0.13;
  // Last field: a crumbled crown. An eroded top on every merlon read as soft cushions set on the wall.
  const keepMerlons: Array<[number, number, number, number, number, boolean]> = [
    // Front-left corner (stepped high outer tooth + lower inner shoulder)
    [-pX,        0.30,  pZ,        0.26, 0.24, false],
    [-pX + 0.18, 0.17,  pZ,        0.18, 0.22, false],
    // Front-right L-corner merlon (prominent stepped twin corner matching reference!)
    [ pX,        0.34,  pZ,        0.27, 0.25, false],
    [ pX - 0.18, 0.20,  pZ,        0.18, 0.23, false],
    [ pX,        0.22,  pZ - 0.18, 0.23, 0.18, false],
    // Back-left crumbled high corner + decaying inner tail (draped in ivy!)
    [-pX,        0.38, -pZ,        0.28, 0.25, true],
    [-pX + 0.20, 0.22, -pZ,        0.20, 0.22, true],
    // Back-center merlon
    [ 0.04,      0.24, -pZ,        0.25, 0.22, false],
    // Back-right tall corner merlon + stepped inner wing
    [ pX,        0.36, -pZ,        0.28, 0.25, false],
    [ pX,        0.20, -pZ + 0.20, 0.24, 0.18, false],
    // Mid-left & mid-right parapet teeth
    [-pX,        0.24,  0.02,      0.23, 0.24, false],
    [ pX,        0.22,  0.02,      0.23, 0.22, false],
  ];
  // An outer merlon face within 2.5 cm of the belt's face is set 2 mm proud of it, so the wall face runs
  // up from the belt into the merlon (no ledge of belt top in front, no lip hanging past it).
  const beltOutX = keepW * 0.5 + ov, beltOutZ = keepD * 0.5 + ov;
  const toBeltFace = (lo: number, hi: number, plane: number): [number, number] => [
    Math.abs(lo + plane) < 0.025 ? -plane - 0.002 : lo,
    Math.abs(hi - plane) < 0.025 ? plane + 0.002 : hi,
  ];
  // Merlon boxes in the castle frame.
  const merlonBoxes = keepMerlons.map(([mx, mh, mz, mw, md, ruin]) => {
    const [x0, x1] = toBeltFace(mx - mw * 0.5, mx + mw * 0.5, beltOutX);
    const [z0, z1] = toBeltFace(mz - md * 0.5, mz + md * 0.5, beltOutZ);
    return { x0: keepX + x0, x1: keepX + x1, z0: keepZ + z0, z1: keepZ + z1, h: mh, ruin };
  });
  const merlonFeet = merlonBoxes.map((m) => [m.x0, m.z0, m.x1, m.z1] as const);

  // === CONTINUOUS OVERHANGING STONE PARAPET CORNICE BELT (matches reference keep overhang casting deep shadow band!) ===
  const beltH = 0.16;
  const beltY = keepH - beltH * 0.5 + 0.02;
  const beltT = kt + ov;
  // The belt and the merlons share one course frame (origin on the keep top), so courses and joints run
  // from the belt up into each merlon instead of restarting at every merlon's base.
  // A finer mesh than other walls (2.2 cm): both pieces sample the course field closely enough to
  // meet at the merlon foot instead of each smoothing it its own way.
  const parapetCourses = { courseH: 0.064, stepDens: 0.022, frame: { origin: new THREE.Vector3(keepX, keepH, keepZ), seed: 877 } };
  addSculptedWall('parapetBelt', keepX, beltY, keepZ + keepD * 0.5 + ov - beltT * 0.5, keepW + ov * 2, beltH, beltT, { ...parapetCourses, mossTop: 0.22, relief: 0.016, crispTop: merlonFeet });
  addSculptedWall('parapetBelt', keepX, beltY, keepZ - keepD * 0.5 - ov + beltT * 0.5, keepW + ov * 2, beltH, beltT, { ...parapetCourses, mossTop: 0.22, relief: 0.016, crispTop: merlonFeet });
  addSculptedWall('parapetBelt', keepX - keepW * 0.5 - ov + beltT * 0.5, beltY, keepZ, beltT, beltH, keepD - kt * 1.7, { ...parapetCourses, mossTop: 0.22, relief: 0.016, crispTop: merlonFeet });
  addSculptedWall('parapetBelt', keepX + keepW * 0.5 + ov - beltT * 0.5, beltY, keepZ, beltT, beltH, keepD - kt * 1.7, { ...parapetCourses, mossTop: 0.22, relief: 0.016, crispTop: merlonFeet });

  // Repaint points in the castle: one ~83 ms task before (measured 2026-12-04).
  yield;

  // Ancient fractured weathered monolithic limestone slabs for coping stones, quoins & sills (ZERO tiled mortar grid!)
  const copingStoneMat = track(triplanarMaterial('castle.coping', textures));
  // 3 distinct sculpted 3D chiseled, beveled & physically cracked stone block templates (ZERO razor-sharp 90° cubes!)
  const stoneBlockA = track(createChiseledStoneBlockGeo({ bevel: 0.18, crack: false, chipCorner: 0, seed: 501 }));
  const stoneBlockB = track(createChiseledStoneBlockGeo({ bevel: 0.20, crack: true,  chipCorner: 1, seed: 617 }));
  const stoneBlockC = track(createChiseledStoneBlockGeo({ bevel: 0.22, crack: true,  chipCorner: 3, seed: 733 }));
  const stoneBlockPool = [stoneBlockA, stoneBlockB, stoneBlockC];
  let copingSeed = 613;
  const addCopingCap = (name: string, cx: number, cy: number, cz: number, w: number, h: number, d: number, tiltX = 0, tiltZ = 0) => {
    const s = copingSeed++;
    const capGeo = track(createChiseledStoneBlockGeo({
      w, h, d,
      bevel: 0.22,
      crack: s % 2 === 0,
      chipCorner: s % 3 === 0 ? ((s % 4) + 1) : 0,
      seed: s,
    }));
    const cap = new THREE.Mesh(capGeo, copingStoneMat);
    cap.name = name;
    cap.position.set(cx, cy, cz);
    cap.rotation.set(tiltX, 0, tiltZ);
    cap.castShadow = true;
    cap.receiveShadow = true;
    castle.add(cap);
  };

  for (const m of merlonBoxes) {
    addSculptedWall('keepMerlon', (m.x0 + m.x1) * 0.5, keepH + m.h * 0.5, (m.z0 + m.z1) * 0.5, m.x1 - m.x0, m.h, m.z1 - m.z0, {
      // The foot tucks 5 mm behind the belt face over its lowest 1.4 cm (all inside the belt), so no
      // bottom edge shows: the merlon face comes out of the belt face.
      // Intact merlons end in a course of dressed caps with a flat top and a tight arris.
      ...parapetCourses, ruinTop: m.ruin, crown: !m.ruin, mossTop: 0.22, relief: 0.015, flatBottom: true, footTuck: [0.005, 0.014],
    });
  }
  // Subtle weathered coping capstones seated cleanly above the 2 intact back merlon crowns (zero top-face overlap!)
  addCopingCap('merlonCopingCap', keepX + pX,   keepH + 0.378, keepZ - pZ, 0.29, 0.036, 0.26, -0.02, 0.02);
  addCopingCap('merlonCopingCap', keepX + 0.04, keepH + 0.258, keepZ - pZ, 0.26, 0.034, 0.23,  0.02, -0.02);

  // Subtle weathered keep rooftop details (aged dark stairwell hatch, subtle corner rubble & parapet moss -> authentic ruined look!)
  const roofY = keepH - 0.06;
  const hatchX = keepX - 0.16, hatchZ = keepZ - 0.14;
  const curbH = 0.056;
  const curbMesh = new THREE.Mesh(stoneBlockB, copingStoneMat);
  curbMesh.name = 'roofHatchCurb';
  curbMesh.position.set(hatchX, roofY + curbH * 0.5 - 0.012, hatchZ);
  curbMesh.scale.set(0.28, curbH, 0.24);
  curbMesh.castShadow = true;
  curbMesh.receiveShadow = true;
  castle.add(curbMesh);
  const curbTopY = roofY + curbH - 0.012;
  // The hatch: four weathered planks (bleached on top, damp at the edges, one split end), rusted straps
  // nailed through each plank, moss in the gaps and round the curb, a few dead leaves blown against it.
  // Its own rng, so nothing else on the castle draws different numbers.
  const hRng = mulberry32(6203);
  const hatchWoodMat = track(standardMaterial('castle.hatchWood', { map: textures.beamWoodColor, bumpMap: textures.beamWoodBump }));
  const hatchIronMat = track(lambertMaterial('castle.hatchIron'));
  const strapXs = [-0.082, 0.082];
  // Quantised jitter: each plank sits a step high or low and leans a step, never a smooth random.
  const q = (steps: number) => Math.floor(hRng() * (steps * 2 + 1)) - steps;
  const plankTops: number[] = [];
  for (let p = 0; p < 4; p++) {
    const geo = track(createWornPlankGeo(0.245, 0.022, 0.044, {
      seed: 31 + p * 17,
      splitAt: p === 3 ? 0.4 : undefined,
      rustAt: strapXs,
    }));
    const plank = new THREE.Mesh(geo, hatchWoodMat);
    plank.name = 'roofHatchPlank';
    const lift = q(1) * 0.0012;
    plank.position.set(hatchX, curbTopY + 0.007 + lift, hatchZ + (p - 1.5) * 0.050 + q(1) * 0.0008);
    plank.rotation.set(q(1) * 0.022, q(1) * 0.008, q(1) * 0.006);
    plank.castShadow = true;
    plank.receiveShadow = true;
    castle.add(plank);
    plankTops.push(curbTopY + 0.018 + lift);
  }
  strapXs.forEach((bx, k) => {
    const strap = new THREE.Mesh(track(createRustedStrapGeo(0.016, 0.010, 0.20, 71 + k)), hatchIronMat);
    strap.name = 'roofHatchStrap';
    strap.position.set(hatchX + bx, curbTopY + 0.019, hatchZ);
    strap.castShadow = true;
    strap.receiveShadow = true;
    castle.add(strap);
    // A nail through the strap into each plank.
    for (let p = 0; p < 4; p++) {
      const nail = new THREE.Mesh(track(createNailHeadGeo(0.0042, 90 + k * 4 + p)), hatchIronMat);
      nail.name = 'roofHatchNail';
      nail.position.set(hatchX + bx + (hRng() - 0.5) * 0.002, curbTopY + 0.0235, hatchZ + (p - 1.5) * 0.050);
      // Same shadow flags as the straps: the castle merge then draws all the hatch iron in one call.
      nail.castShadow = true;
      nail.receiveShadow = true;
      castle.add(nail);
    }
  });
  const hatchRing = new THREE.Mesh(track(createRustedRingGeo(0.018, 0.004, 77)), hatchIronMat);
  hatchRing.name = 'roofHatchRing';
  hatchRing.position.set(hatchX, Math.max(plankTops[3], plankTops[2]) + 0.003, hatchZ + 0.065);
  hatchRing.rotation.set(0.05, 0.4, 0.03);
  hatchRing.castShadow = true;
  hatchRing.receiveShadow = true;
  castle.add(hatchRing);

  // Moss in the plank gaps and round the curb foot (thicker on the side against the back parapet),
  // and dead leaves caught in the corner by the curb: one instanced draw.
  const hatchFlock: Array<{ m: THREE.Matrix4; c: THREE.Color }> = [];
  const addFlock = (x: number, y: number, z: number, sc: number, flat: number, c: THREE.Color) => {
    dummy.position.set(x, y, z);
    dummy.rotation.set((hRng() - 0.5) * 0.3, hRng() * Math.PI * 2, (hRng() - 0.5) * 0.3);
    dummy.scale.set(sc, sc * flat, sc);
    dummy.updateMatrix();
    hatchFlock.push({ m: dummy.matrix.clone(), c });
  };
  const mossCol = () => new THREE.Color().setHSL(0.21 + hRng() * 0.05, 0.42 + hRng() * 0.12, 0.13 + hRng() * 0.08);
  for (let g = 0; g < 3; g++) {
    const gz = hatchZ + (g - 1) * 0.050;
    // Moss holds in stretches of a gap, not all along it.
    const n = 3 + Math.floor(hRng() * 3);
    for (let i = 0; i < n; i++) {
      addFlock(hatchX + (hRng() - 0.5) * 0.22, curbTopY + 0.012, gz + (hRng() - 0.5) * 0.003, 0.26 + hRng() * 0.16, 0.5, mossCol());
    }
  }
  const curbHalfX = 0.14, curbHalfZ = 0.12;
  // Round the curb foot: a band along the back (-z) and left (-x) sides, where the parapet keeps the
  // stone damp, and a few tufts on the open sides.
  for (let i = 0; i < 44; i++) {
    const side = i < 18 ? 0 : i < 32 ? 2 : i < 38 ? 1 : 3;
    const u = hRng() * 2 - 1;
    const [ox, oz] = side === 0 ? [u * curbHalfX, -curbHalfZ] : side === 1 ? [u * curbHalfX, curbHalfZ] : side === 2 ? [-curbHalfX, u * curbHalfZ] : [curbHalfX, u * curbHalfZ];
    const out = -0.004 + hRng() * 0.014;
    const nx = side === 2 ? -1 : side === 3 ? 1 : 0, nz = side === 0 ? -1 : side === 1 ? 1 : 0;
    addFlock(hatchX + ox + nx * out, roofY + 0.008, hatchZ + oz + nz * out, 0.36 + hRng() * 0.32, 0.38, mossCol());
  }
  // Dead leaves caught against the curb's front-left corner: browns and dull ochre, lying flat.
  for (let i = 0; i < 10; i++) {
    const a = hRng() * Math.PI * 0.5;
    const r = 0.008 + hRng() * 0.045;
    const leaf = new THREE.Color().setHSL(0.07 + hRng() * 0.04, 0.36 + hRng() * 0.16, 0.24 + hRng() * 0.12);
    addFlock(hatchX - curbHalfX - Math.cos(a) * r + 0.012, roofY + 0.009, hatchZ + curbHalfZ + Math.sin(a) * r - 0.012, 0.28 + hRng() * 0.16, 0.14, leaf);
  }
  const hatchFlockInst = new THREE.InstancedMesh(roofFlockGeo, roofFlockMat, hatchFlock.length);
  hatchFlockInst.name = 'castleHatchMoss';
  hatchFlockInst.receiveShadow = true;
  hatchFlock.forEach((f, i) => {
    hatchFlockInst.setMatrixAt(i, f.m);
    hatchFlockInst.setColorAt(i, f.c);
  });
  hatchFlockInst.instanceMatrix.needsUpdate = true;
  if (hatchFlockInst.instanceColor) hatchFlockInst.instanceColor.needsUpdate = true;
  castle.add(hatchFlockInst);

  // The signal brazier: a used iron fire basket on three forged legs, charred logs and coals in a bed
  // of ash, soot and blown ash on the flagstones round it. Its own rng; nothing glows by day.
  const brazX = keepX + 0.18, brazZ = keepZ + 0.12;
  const bRng = mulberry32(7411);
  keepRoof.updateMatrix();
  const roofSurface = topSurfaceSampler(keepRoof.geometry, keepRoof.matrix);
  const floorY = (x: number, z: number) => {
    const y = roofSurface(x, z);
    return Number.isNaN(y) ? roofY : y;
  };
  const brazIronMat = track(lambertMaterial('castle.brazierIron'));
  const brazAshMat = track(lambertMaterial('castle.brazierAsh'));
  const addBrazierPart = (name: string, geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number) => {
    const mesh = new THREE.Mesh(track(geo), mat);
    mesh.name = name;
    mesh.position.set(brazX + x, roofY + y, brazZ + z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    castle.add(mesh);
    return mesh;
  };
  addBrazierPart('brazierBowl', createFireBasketGeo(), brazIronMat, 0, 0, 0);
  for (let leg = 0; leg < 3; leg++) {
    const a = (leg / 3) * Math.PI * 2 + 0.4;
    const footY = floorY(brazX + Math.sin(a) * 0.08, brazZ + Math.cos(a) * 0.08) - roofY;
    addBrazierPart('brazierLeg', createForgedLegGeo(a, footY, 300 + leg), brazIronMat, 0, 0, 0);
  }
  // Logs: one long one across the ash, one burnt through into two pieces beside it, a short piece
  // resting across both. [len, radius, yaw, x, z, y, pitch]
  const logs: Array<[number, number, number, number, number, number, number]> = [
    [0.106, 0.0105, 0.25, -0.0059, 0.0233, 0.146, 0.0],
    [0.05, 0.0095, 0.70, -0.006, -0.0364, 0.1455, 0.04],
    [0.04, 0.009, 0.70, 0.0383, 0.0016, 0.145, -0.05],
    [0.068, 0.0085, 1.65, -0.006, -0.0065, 0.163, 0.03],
  ];
  const darkSpots: DarkSpot[] = [];
  logs.forEach(([len, rad, yaw, lx, lz, ly, pitch], k) => {
    const log = addBrazierPart('brazierLog', createCharredLogGeo(len, rad, 401 + k * 11), brazAshMat, lx, ly, lz);
    log.rotation.set(bRng() * Math.PI * 2, -yaw, pitch, 'YZX');
    for (let t = -0.5; t <= 0.5; t += 0.25) darkSpots.push([lx + Math.cos(yaw) * len * t, lz + Math.sin(yaw) * len * t, rad * 1.2]);
  });
  // Coals: a few in the gap the middle log burnt through, the rest scattered on the ash.
  const coals: Array<[number, number, number]> = [[0.017, -0.019, 0.0075], [0.022, -0.012, 0.006]];
  for (let i = 0; i < 7; i++) {
    const a = bRng() * Math.PI * 2, r = 0.02 + bRng() * 0.035;
    coals.push([Math.sin(a) * r, Math.cos(a) * r, 0.004 + bRng() * 0.004]);
  }
  for (const [cx, cz, sz] of coals) darkSpots.push([cx, cz, sz * 1.4]);
  addBrazierPart('brazierAshBed', createAshBedGeo(darkSpots), brazAshMat, 0, 0, 0);
  coals.forEach(([cx, cz, sz], i) => {
    const y = ASH_Y + 0.004 * (1 - Math.min(1, Math.hypot(cx, cz) / 0.07) ** 2) + sz * 0.25;
    const coal = addBrazierPart('brazierCoal', createCharcoalGeo(sz, 431 + i), brazAshMat, cx, y, cz);
    coal.rotation.set(bRng() * 0.6, bRng() * 6.3, bRng() * 0.6);
  });
  // Soot under the bowl and ash blown out toward the middle of the roof, with three coals that fell.
  const spillA = -2.2;
  const soot = new THREE.Mesh(track(createSootDecalGeo(floorY, brazX, brazZ, spillA)), (() => {
    const m = track(lambertMaterial('castle.brazierSoot'));
    // Laid on the flagstones and blended over them. It writes depth (1 mm above the stone): the water
    // pass takes every transparent material without depth writes for a water overlay.
    m.transparent = true;
    m.polygonOffset = true;
    m.polygonOffsetFactor = -2;
    m.polygonOffsetUnits = -2;
    return m;
  })());
  soot.name = 'brazierSoot';
  soot.position.set(brazX, 0, brazZ);
  soot.receiveShadow = true;
  castle.add(soot);
  for (let i = 0; i < 3; i++) {
    const a = spillA + (bRng() - 0.5) * 1.2, r = 0.085 + bRng() * 0.035;
    const x = Math.sin(a) * r, z = Math.cos(a) * r, sz = 0.0035 + bRng() * 0.0025;
    const coal = addBrazierPart('brazierSpilledCoal', createCharcoalGeo(sz, 451 + i), brazAshMat, x, floorY(brazX + x, brazZ + z) - roofY + sz * 0.2, z);
    coal.rotation.set(bRng() * 0.4, bRng() * 6.3, bRng() * 0.4);
  }

  // Carved limestone rainwater drainage spouts projecting under the overhanging parapet cornice!
  const scuppers: Array<[number, number, number, number]> = [
    [keepX - 0.24, keepH - 0.13, keepZ + keepD * 0.5 + ov + 0.03, 0],
    [keepX + 0.24, keepH - 0.13, keepZ + keepD * 0.5 + ov + 0.03, 0],
    [keepX + keepW * 0.5 + ov + 0.03, keepH - 0.13, keepZ - 0.18, Math.PI / 2],
    [keepX - keepW * 0.5 - ov - 0.03, keepH - 0.13, keepZ + 0.16, -Math.PI / 2],
  ];
  scuppers.forEach(([sx, sy, sz, sRot], si) => {
    const spout = new THREE.Mesh(stoneBlockPool[si % 3], copingStoneMat);
    spout.name = 'drainSpout';
    spout.position.set(sx, sy, sz);
    spout.scale.set(0.058, 0.044, 0.11);
    spout.rotation.y = sRot;
    spout.castShadow = true;
    spout.receiveShadow = true;
    castle.add(spout);
  });

  // Broken stone off the parapet lying in the roof corners: angular fragments of the castle stone, each
  // leaning on one edge sunk into the flagstones, grit and a tuft of moss round its foot.
  const roofRubbleSpots: Array<[number, number, number]> = [
    [keepX + 0.24, keepZ - 0.24, 1.05],
    [keepX + 0.16, keepZ - 0.28, 0.78],
    [keepX - 0.04, keepZ + 0.25, 0.86],
    [keepX - 0.26, keepZ - 0.25, 0.92],
  ];
  const gRng = mulberry32(5521);
  const gritGeos = [0, 1].map((k) => track(createStoneFragmentGeo(0.011, 0.007, 0.009, 991 + k)));
  const rubbleMoss: Array<{ m: THREE.Matrix4; c: THREE.Color }> = [];
  const lowest = new THREE.Vector3();
  roofRubbleSpots.forEach(([rx, rz, sc], k) => {
    // The pebbles these replace drew three numbers each from the castle stream: draw them still, so
    // everything after keeps its numbers.
    const [r1, r2, r3] = [cRng(), cRng(), cRng()];
    const geo = track(createStoneFragmentGeo(0.095 * sc, 0.052 * sc, 0.076 * sc, 977 + k * 13));
    const chunk = new THREE.Mesh(geo, copingStoneMat);
    chunk.name = 'roofRubble';
    chunk.rotation.set((r1 - 0.5) * 0.4, r2 * 6, 0.22 + r3 * 0.18);
    chunk.updateMatrix();
    // Sink the lowest point 4 mm below the floor under it.
    const p = geo.attributes.position;
    let minY = Infinity;
    for (let i = 0; i < p.count; i++) minY = Math.min(minY, lowest.fromBufferAttribute(p, i).applyMatrix4(chunk.matrix).y);
    chunk.position.set(rx, floorY(rx, rz) - minY - 0.004 * sc, rz);
    chunk.castShadow = true;
    chunk.receiveShadow = true;
    castle.add(chunk);
    for (let i = 0; i < 4; i++) {
      const a = gRng() * Math.PI * 2, r = 0.042 * sc + gRng() * 0.014;
      const gx = rx + Math.sin(a) * r, gz = rz + Math.cos(a) * r;
      const grit = new THREE.Mesh(gritGeos[i % 2], copingStoneMat);
      grit.name = 'roofRubbleGrit';
      const s = 0.5 + gRng() * 0.6;
      grit.scale.setScalar(s);
      grit.rotation.set(gRng() * 0.5, gRng() * 6.3, gRng() * 0.5);
      grit.position.set(gx, floorY(gx, gz) + 0.0015 * s, gz);
      grit.receiveShadow = true;
      castle.add(grit);
    }
    for (let i = 0; i < 2; i++) {
      const a = gRng() * Math.PI * 2, r = 0.038 * sc;
      const mx = rx + Math.sin(a) * r, mz = rz + Math.cos(a) * r;
      dummy.position.set(mx, floorY(mx, mz) + 0.004, mz);
      dummy.rotation.set((gRng() - 0.5) * 0.2, gRng() * Math.PI * 2, (gRng() - 0.5) * 0.2);
      const ms = 0.45 + gRng() * 0.25;
      dummy.scale.set(ms, ms * 0.5, ms);
      dummy.updateMatrix();
      rubbleMoss.push({ m: dummy.matrix.clone(), c: new THREE.Color().setHSL(0.22 + gRng() * 0.04, 0.42, 0.13 + gRng() * 0.07) });
    }
  });

  // Velvety parapet-corner moss clusters rooted organically along damp inner stone crevices!
  const roofMossPts: Array<[number, number, number, number]> = [
    [keepX + 0.28, roofY + 0.012, keepZ - 0.28, 1.05],
    [keepX + 0.22, roofY + 0.012, keepZ - 0.30, 0.85],
    [keepX - 0.30, roofY + 0.012, keepZ - 0.26, 1.00],
    [keepX - 0.28, roofY + 0.012, keepZ + 0.26, 0.92],
    [keepX - 0.06, roofY + 0.012, keepZ + 0.27, 0.78],
  ];
  const roofMossInst = new THREE.InstancedMesh(roofFlockGeo, roofFlockMat, roofMossPts.length + rubbleMoss.length);
  roofMossInst.name = 'castleRoofMoss';
  roofMossInst.receiveShadow = true;
  roofMossPts.forEach(([mx, my, mz, sc], i) => {
    dummy.position.set(mx, my, mz);
    dummy.rotation.set((cRng() - 0.5) * 0.2, cRng() * Math.PI * 2, (cRng() - 0.5) * 0.2);
    dummy.scale.set(sc * 1.1, sc * 0.55, sc * 1.1);
    dummy.updateMatrix();
    roofMossInst.setMatrixAt(i, dummy.matrix);
    roofMossInst.setColorAt(i, new THREE.Color().setHSL(0.215 + cRng() * 0.04, 0.46, 0.14 + cRng() * 0.08));
  });
  rubbleMoss.forEach(({ m, c }, i) => {
    roofMossInst.setMatrixAt(roofMossPts.length + i, m);
    roofMossInst.setColorAt(roofMossPts.length + i, c);
  });
  roofMossInst.instanceMatrix.needsUpdate = true;
  if (roofMossInst.instanceColor) roofMossInst.instanceColor.needsUpdate = true;
  castle.add(roofMossInst);

  // === 2. OUTER RUINED CURTAIN WALLS & VISIBLE INNER STONE STAIRCASE ===
  addSculptedWall('leftCurtainWall', -0.96, 0.62, 0.06, 0.28, 1.28, 1.48, { courseH: 0.072, mossTop: 0.52, relief: 0.014 });
  addSculptedWall('leftCurtainParapet', -0.96, 1.38, -0.48, 0.28, 0.34, 0.36, { courseH: 0.068, ruinTop: false, mossTop: 0.50, relief: 0.012 });
  addCopingCap('curtainCopingCap', -0.96, 1.56, -0.48, 0.31, 0.042, 0.39, 0.015, -0.02);
  addSculptedWall('leftCurtainParapet', -0.96, 1.32, -0.06, 0.26, 0.20, 0.26, { courseH: 0.068, ruinTop: true, mossTop: 0.55, relief: 0.012 });
  addSculptedWall('leftCurtainParapet', -0.96, 1.18, 0.46, 0.28, 0.24, 0.30, { courseH: 0.068, ruinTop: false, mossTop: 0.50, relief: 0.012 });
  addCopingCap('curtainCopingCap', -0.96, 1.31, 0.46, 0.31, 0.040, 0.33, -0.02, 0.015);
  yield;

  // Upper stone wall-walk landing behind left curtain parapet
  addSculptedWall('wallWalkLanding', -0.68, 0.58, -0.42, 0.34, 0.96, 0.44, { courseH: 0.072, mossTop: 0.46, relief: 0.012 });

  // Visible flight of 7 stone courtyard stairs climbing up along the left curtain wall toward the keep! (Exact reference feature!)
  const innerStairGeo = track(createSculptedMasonryBox(0.36, 0.11, 0.18, { courseH: 0.07, stoneW: 0.12, relief: 0.010, mossTop: 0.36, seed: 941 }));
  for (let st = 0; st < 7; st++) {
    const stair = new THREE.Mesh(innerStairGeo, sculptedMasonryMat);
    stair.name = 'courtyardStair';
    stair.position.set(-0.66, 0.14 + st * 0.125, 0.42 - st * 0.125);
    stair.castShadow = true;
    stair.receiveShadow = true;
    castle.add(stair);
  }

  // Front curtain wall with REAL HOLLOW ARCHED STONE GATEWAY & JAGGED STEPPED MEDIEVAL RUIN BREACH!
  // Crumbles organically from tall corner bastions down into a jagged stepped V-breach right above the arched gateway!
  const frontRuinProfile: ReadonlyArray<[number, number]> = [
    [ 0.89, 1.38],
    [ 0.72, 1.38],
    [ 0.69, 1.24],
    [ 0.54, 1.21],
    [ 0.50, 1.06],
    [ 0.36, 1.04],
    [ 0.31, 0.89],
    [ 0.17, 0.85],
    [ 0.12, 0.78],
    [-0.10, 0.77], // lowest crumbled breach notch directly above the gateway keystone!
    [-0.16, 0.86],
    [-0.30, 0.89],
    [-0.36, 1.01],
    [-0.54, 1.03],
    [-0.60, 1.14],
    [-0.76, 1.16],
    [-0.81, 1.25],
    [-0.89, 1.25],
  ];
  const frontGateGeo = track(createSculptedArchWall(1.78, 1.38, 0.30, 0.22, 0.42, 881, frontRuinProfile));
  const frontGateMesh = new THREE.Mesh(frontGateGeo, sculptedMasonryMat);
  frontGateMesh.name = 'castleArchedGatewayWall';
  frontGateMesh.position.set(-0.08, 0.0, 0.78);
  frontGateMesh.castShadow = true;
  frontGateMesh.receiveShadow = true;
  castle.add(frontGateMesh);

  // Partial broken limestone coping caps clinging to the two high ruined front bastion shoulders
  addCopingCap('bastionCopingCap', -0.88, 1.26, 0.78, 0.20, 0.038, 0.32, 0.03, 0.04);
  addCopingCap('bastionCopingCap', 0.72, 1.39, 0.78, 0.22, 0.040, 0.32, -0.02, -0.05);

  // Radial chiseled, beveled & cracked 3D limestone arch voussoirs + proud chipped central keystone!
  const archCX = -0.08, archCY = 0.42, archCZ = 0.78;
  const voussoirCount = 9;
  for (let vi = 0; vi < voussoirCount; vi++) {
    const t = vi / (voussoirCount - 1);
    const ang = Math.PI * (0.06 + t * 0.88);
    const isKeystone = vi === 4;
    const rad = 0.258 + (isKeystone ? 0.014 : 0);
    const vW = isKeystone ? 0.076 : 0.062;
    const vH = isKeystone ? 0.106 : 0.082;
    const vD = isKeystone ? 0.352 : 0.336;
    const voussoir = new THREE.Mesh(stoneBlockPool[vi % 3], copingStoneMat);
    voussoir.name = isKeystone ? 'gateKeystone' : 'gateVoussoir';
    voussoir.position.set(
      archCX + Math.cos(ang) * rad,
      archCY + Math.sin(ang) * rad,
      archCZ
    );
    voussoir.scale.set(vW, vH, vD);
    voussoir.rotation.set((cRng() - 0.5) * 0.05, 0, ang - Math.PI * 0.5);
    voussoir.castShadow = true;
    voussoir.receiveShadow = true;
    castle.add(voussoir);
  }
  // Stacked 5-course interlocking 3D beveled stone jamb quoins flanking both sides of the arched gateway!
  for (const sSide of [-1, 1]) {
    for (let jb = 0; jb < 5; jb++) {
      const longB = jb % 2 === 0;
      const bw = longB ? 0.095 : 0.068;
      const bh = 0.082;
      const bd = 0.338 + (longB ? 0.014 : 0.0);
      const jStone = new THREE.Mesh(stoneBlockPool[(jb + (sSide > 0 ? 1 : 0)) % 3], copingStoneMat);
      jStone.name = 'gateJambStone';
      jStone.position.set(archCX + sSide * (0.215 + bw * 0.45), 0.042 + jb * 0.081, archCZ);
      jStone.scale.set(bw, bh, bd);
      jStone.rotation.set(0, (cRng() - 0.5) * 0.05, (cRng() - 0.5) * 0.04);
      jStone.castShadow = true;
      jStone.receiveShadow = true;
      castle.add(jStone);
    }
  }

  // === 2B. TRUE 3D STACKED ARCHITECTURAL STONEWORK: CORNER QUOINS, CORBEL BRACKETS & RUINED BREACH TEETH! ===
  // Breaks EVERY sharp vertical 90° castle corner & flat breach edge with real protruding beveled/cracked 3D stones!
  const addCastleCornerQuoins = (
    name: string,
    cx: number, cz: number, yStart: number, yEnd: number,
    signX: number, signZ: number, skipProb = 0.14
  ) => {
    const stepH = 0.112;
    const rows = Math.floor((yEnd - yStart) / stepH);
    for (let r = 0; r < rows; r++) {
      if (cRng() < skipProb) continue; // occasional missing/crumbled corner stone tooth!
      const longX = r % 2 === 0;
      const qw = longX ? 0.155 : 0.095;
      const qd = longX ? 0.095 : 0.155;
      const qh = stepH * (0.90 + cRng() * 0.14);
      const outPush = 0.014 + cRng() * 0.010;
      const qMesh = new THREE.Mesh(stoneBlockPool[(r + Math.abs(Math.round(cx * 7))) % 3], copingStoneMat);
      qMesh.name = name;
      qMesh.position.set(
        cx - signX * (qw * 0.5 - outPush),
        yStart + (r + 0.5) * stepH,
        cz - signZ * (qd * 0.5 - outPush)
      );
      qMesh.scale.set(qw, qh, qd);
      qMesh.rotation.set((cRng() - 0.5) * 0.04, (cRng() - 0.5) * 0.05, (cRng() - 0.5) * 0.04);
      qMesh.castShadow = true;
      qMesh.receiveShadow = true;
      castle.add(qMesh);
    }
  };
  // Wrap all 4 corners of the central keep tower in interlocking beveled 3D stone quoins!
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addCastleCornerQuoins(
        'keepCornerQuoin',
        keepX + sx * keepW * 0.5,
        keepZ + sz * keepD * 0.5,
        0.55, keepH - 0.10, sx, sz, 0.12
      );
    }
  }
  // Wrap outer ruined curtain corners (front-left, front-right, back-left, back-right) with weathered 3D quoins!
  addCastleCornerQuoins('curtainCornerQuoin', -1.10,  0.93, 0.04, 1.20, -1,  1, 0.18);
  addCastleCornerQuoins('curtainCornerQuoin', 1.06,  0.93, 0.04, 1.34,  1,  1, 0.16);
  addCastleCornerQuoins('curtainCornerQuoin', -1.10, -0.68, 0.08, 1.24, -1, -1, 0.18);
  addCastleCornerQuoins('curtainCornerQuoin', 1.06, -0.53, 0.08, 1.18,  1, -1, 0.18);

  // Medieval 3D corbelled stone parapet brackets stepping out directly underneath the overhanging keep cornice!
  const addCorbelRow = (x0: number, z0: number, alongX: boolean, spanLen: number, count: number, outSign: number) => {
    for (let i = 0; i < count; i++) {
      const f = count > 1 ? (i / (count - 1) - 0.5) : 0;
      const corbel = new THREE.Mesh(stoneBlockPool[i % 3], copingStoneMat);
      corbel.name = 'parapetCorbel';
      corbel.position.set(
        alongX ? x0 + f * spanLen : x0 + outSign * 0.036,
        keepH - beltH - 0.015,
        alongX ? z0 + outSign * 0.036 : z0 + f * spanLen
      );
      corbel.scale.set(alongX ? 0.078 : 0.092, 0.072, alongX ? 0.092 : 0.078);
      corbel.castShadow = true;
      corbel.receiveShadow = true;
      castle.add(corbel);
    }
  };
  addCorbelRow(keepX, keepZ + keepD * 0.5, true,  0.76, 5,  1);
  addCorbelRow(keepX, keepZ - keepD * 0.5, true,  0.76, 5, -1);
  addCorbelRow(keepX + keepW * 0.5, keepZ, false, 0.72, 5,  1);
  addCorbelRow(keepX - keepW * 0.5, keepZ, false, 0.72, 5, -1);

  // Stacked 3D irregular beveled & cracked broken masonry teeth crowning the entire front ruined V-breach!
  // Replaces the sharp flat zigzag edge with real overlapping 3D ruined stones casting shadow crevices!
  const breachTeeth: Array<[number, number, number, number, number, number, number, number]> = [
    // [x, y, z, w, h, d, rotX, rotZ]
    [-0.70, 1.18, 0.78, 0.17, 0.082, 0.31,  0.04,  0.06],
    [-0.54, 1.07, 0.79, 0.18, 0.086, 0.30, -0.05, -0.09],
    [-0.44, 1.03, 0.77, 0.14, 0.072, 0.28,  0.06,  0.14],
    [-0.31, 0.92, 0.78, 0.16, 0.078, 0.31, -0.04, -0.11],
    [-0.19, 0.87, 0.79, 0.14, 0.068, 0.27,  0.07,  0.09],
    [-0.08, 0.80, 0.78, 0.15, 0.066, 0.29, -0.05, -0.08],
    [ 0.05, 0.82, 0.77, 0.14, 0.068, 0.26,  0.06,  0.12],
    [ 0.18, 0.89, 0.78, 0.17, 0.078, 0.31, -0.06,  0.11],
    [ 0.32, 0.99, 0.79, 0.16, 0.082, 0.29,  0.05, -0.10],
    [ 0.44, 1.09, 0.77, 0.18, 0.084, 0.31, -0.04,  0.08],
    [ 0.58, 1.24, 0.78, 0.17, 0.086, 0.32,  0.05, -0.07],
    // Secondary upper perched loose ruined blocks stacked asymmetrically on breach ledges
    [-0.64, 1.25, 0.76, 0.12, 0.064, 0.20,  0.08, -0.14],
    [ 0.50, 1.17, 0.80, 0.13, 0.066, 0.21, -0.09,  0.16],
    [ 0.23, 0.95, 0.76, 0.11, 0.058, 0.19,  0.06, -0.15],
  ];
  breachTeeth.forEach(([bx, by, bz, bw, bh, bd, rx, rz], bi) => {
    const tooth = new THREE.Mesh(stoneBlockPool[bi % 3], copingStoneMat);
    tooth.name = 'breachStone';
    tooth.position.set(bx, by, bz);
    tooth.scale.set(bw, bh, bd);
    tooth.rotation.set(rx, (cRng() - 0.5) * 0.12, rz);
    tooth.castShadow = true;
    tooth.receiveShadow = true;
    castle.add(tooth);
  });

  // Rusted wrought-iron portcullis grate jammed crooked/half-raised in the upper ruined gateway arch!
  const portGroup = new THREE.Group();
  portGroup.position.set(archCX, 0.48, archCZ + 0.02);
  portGroup.rotation.z = -0.055; // slightly jammed/tilted from centuries of ruin!
  for (const px of [-0.15, -0.075, 0.0, 0.075, 0.15]) {
    const barH = 0.22 - Math.abs(px) * 0.25;
    const vSpike = new THREE.Mesh(track(new THREE.CylinderGeometry(0.006, 0.004, barH, 5)), ironMat);
    vSpike.name = 'portcullisBar';
    vSpike.position.set(px, 0.03, 0);
    portGroup.add(vSpike);
  }
  for (const py of [0.00, 0.085]) {
    const hRail = new THREE.Mesh(track(new THREE.BoxGeometry(0.38, 0.014, 0.014)), ironMat);
    hRail.name = 'portcullisRail';
    hRail.position.set(0, py, 0);
    portGroup.add(hRail);
  }
  castle.add(portGroup);

  // Organic asymmetric tumbled front ruins flanking the gateway approach (beveled & cracked 3D blocks, ZERO sharp cubes!)
  const frontRubbleGeo = track(createFracturedRockGeo(0.085, 983, 2, 0.68));
  const frontFallenSlabs: Array<[number, number, number, number, number, number, number, number, number]> = [
    // Crumbled asymmetric left buttress ruin & spilled wall stones
    [-0.64, 0.14, 1.02, 0.25, 0.24, 0.20,  0.04,  0.14,  0.12], // leaning broken buttress base
    [-0.61, 0.28, 1.00, 0.18, 0.11, 0.16, -0.08, -0.18,  0.16], // upper stacked fractured buttress stone
    [-0.50, 0.04, 1.12, 0.21, 0.090, 0.15, 0.22,  0.48, -0.28], // cracked fallen lintel block left of gate
    [-0.76, 0.02, 1.18, 0.18, 0.095, 0.15, 0.28,  0.82,  0.18], // tumbled corner merlon stone
    // Asymmetric lower tumbled masonry rubble on right flank of gate
    [ 0.50, 0.06, 1.04, 0.23, 0.125, 0.17, -0.18, -0.34, 0.22], // weathered collapsed stone block
    [ 0.66, 0.03, 1.12, 0.19, 0.085, 0.15,  0.16,  0.52, -0.24], // tilted broken coping slab
    [ 0.42, 0.02, 1.16, 0.15, 0.070, 0.12, -0.24, -0.62, 0.15], // half-buried fallen stone
    // Fallen keystone rubble inside front courtyard
    [ 0.18, 0.04, 0.56, 0.21, 0.072, 0.14,  0.12, -0.35, 0.16],
  ];
  frontFallenSlabs.forEach(([fx, fy, fz, fw, fh, fd, rx, ry, rz], si) => {
    const slab = new THREE.Mesh(stoneBlockPool[(si + 1) % 3], copingStoneMat);
    slab.name = 'fallenWallBlock';
    slab.position.set(fx, fy, fz);
    slab.scale.set(fw, fh, fd);
    slab.rotation.set(rx, ry, rz);
    slab.castShadow = true;
    slab.receiveShadow = true;
    castle.add(slab);
  });
  const frontRubblePiles: Array<[number, number, number, number]> = [
    [-0.58, 0.05, 1.16, 1.15],
    [-0.72, 0.04, 1.06, 0.92],
    [-0.42, 0.03, 1.02, 0.75],
    [ 0.58, 0.04, 1.14, 1.08],
    [ 0.44, 0.03, 1.04, 0.82],
    [ 0.72, 0.03, 1.02, 0.95],
  ];
  for (const [rx, ry, rz, sc] of frontRubblePiles) {
    const chunk = new THREE.Mesh(frontRubbleGeo, copingStoneMat);
    chunk.name = 'gateRubble';
    chunk.position.set(rx, ry, rz);
    chunk.rotation.set(cRng() * 2, cRng() * 6, cRng() * 2);
    chunk.scale.set(sc * 1.15, sc * 0.72, sc);
    chunk.castShadow = true;
    chunk.receiveShadow = true;
    castle.add(chunk);
  }

  // Mossy tufts rooted naturally along the jagged ruined front-wall breach ledges & fallen front ruins!
  const breachMossPts: Array<[number, number, number, number]> = [
    [-0.08, 0.82, 0.78, 1.15],
    [ 0.18, 0.90, 0.79, 1.05],
    [-0.31, 0.94, 0.77, 1.10],
    [ 0.42, 1.10, 0.78, 1.00],
    [-0.56, 1.06, 0.79, 0.95],
    [-0.64, 0.28, 1.02, 1.20],
    [ 0.50, 0.13, 1.05, 1.15],
  ];
  const breachMossInst = new THREE.InstancedMesh(roofFlockGeo, roofFlockMat, breachMossPts.length);
  breachMossInst.name = 'castleFrontBreachMoss';
  breachMossInst.receiveShadow = true;
  breachMossPts.forEach(([mx, my, mz, sc], i) => {
    dummy.position.set(mx, my, mz);
    dummy.rotation.set((cRng() - 0.5) * 0.25, cRng() * Math.PI * 2, (cRng() - 0.5) * 0.25);
    dummy.scale.set(sc * 1.2, sc * 0.62, sc * 1.2);
    dummy.updateMatrix();
    breachMossInst.setMatrixAt(i, dummy.matrix);
    breachMossInst.setColorAt(i, new THREE.Color().setHSL(0.21 + cRng() * 0.04, 0.48, 0.13 + cRng() * 0.09));
  });
  breachMossInst.instanceMatrix.needsUpdate = true;
  if (breachMossInst.instanceColor) breachMossInst.instanceColor.needsUpdate = true;
  castle.add(breachMossInst);

  yield;

  // Right ruined curtain wall with REAL HOLLOW ARCHED WINDOW cut through the 28cm thick stone wall!
  const rightCurtainGeo = track(createSculptedArchWall(
    1.38, 1.16, 0.28, 0, 0, 887, undefined,
    [{ x: -0.08, y: 0.72, w: 0.13, h: 0.25 }]
  ));
  rightCurtainGeo.rotateY(Math.PI / 2);
  const rightCurtainMesh = new THREE.Mesh(rightCurtainGeo, sculptedMasonryMat);
  rightCurtainMesh.name = 'rightCurtainWall';
  rightCurtainMesh.position.set(0.92, -0.02, 0.16);
  rightCurtainMesh.castShadow = true;
  rightCurtainMesh.receiveShadow = true;
  castle.add(rightCurtainMesh);
  addSculptedWall('rightCurtainParapet', 0.92, 1.28, -0.34, 0.28, 0.34, 0.38, { courseH: 0.068, ruinTop: false, mossTop: 0.42, relief: 0.014 });
  addCopingCap('curtainCopingCap', 0.92, 1.46, -0.34, 0.31, 0.042, 0.41, 0.01, -0.018);
  addSculptedWall('rightCurtainParapet', 0.92, 1.22, 0.12, 0.26, 0.22, 0.28, { courseH: 0.068, ruinTop: true, mossTop: 0.48, relief: 0.014 });
  addSculptedWall('rightCurtainParapet', 0.92, 1.28, 0.58, 0.28, 0.36, 0.34, { courseH: 0.068, ruinTop: false, mossTop: 0.42, relief: 0.014 });
  addCopingCap('curtainCopingCap', 0.92, 1.47, 0.58, 0.31, 0.042, 0.37, -0.015, 0.015);

  // Sculpted fallen stone rubble blocks scattered inside the open ruined courtyard!
  const rubbleGeo = track(createFracturedRockGeo(0.10, 955, 2, 0.68));
  const rubbleSpots: Array<[number, number, number, number]> = [
    [-0.36, 0.06, 0.36, 0.85],
    [0.40, 0.06, 0.38, 0.78],
    [0.14, 0.05, 0.44, 0.65],
    [-0.14, 0.05, 0.28, 0.72],
    [0.52, 0.06, 0.18, 0.82],
  ];
  const rubbleInst = new THREE.InstancedMesh(rubbleGeo, trimStoneMat, rubbleSpots.length);
  rubbleInst.name = 'castleRubble';
  rubbleInst.castShadow = false;
  rubbleInst.receiveShadow = true;
  rubbleSpots.forEach(([rx, ry, rz, sc], i) => {
    dummy.position.set(rx, ry, rz);
    dummy.rotation.set(cRng() * 2, cRng() * 6, cRng() * 2);
    dummy.scale.set(sc * 1.1, sc * 0.75, sc);
    dummy.updateMatrix();
    rubbleInst.setMatrixAt(i, dummy.matrix);
  });
  rubbleInst.instanceMatrix.needsUpdate = true;
  castle.add(rubbleInst);

  // Sunlit stone sills & subtle deep-reveal framing for the 3 REAL HOLLOW ARCHED LANCET WINDOWS (ZERO flat black stickers!)
  const addHollowWindowSill = (sx: number, sy: number, sz: number, facingX: boolean, w = 0.14, h = 0.28, wallThick = 0.22) => {
    // Deep sunlit stone windowsill spanning the full wall thickness + projecting subtly outside!
    const sill = new THREE.Mesh(stoneBlockA, copingStoneMat);
    sill.name = 'windowSill';
    sill.position.set(
      sx - (facingX ? wallThick * 0.44 : 0),
      sy - h * 0.5 - 0.016,
      sz - (facingX ? 0 : wallThick * 0.44)
    );
    sill.scale.set(
      facingX ? (wallThick + 0.045) : (w + 0.065),
      0.042,
      facingX ? (w + 0.065) : (wallThick + 0.045)
    );
    sill.castShadow = true;
    sill.receiveShadow = true;
    castle.add(sill);
  };
  addHollowWindowSill(keepX - 0.16, 1.54, keepZ + keepD * 0.5 + 0.004, false, 0.145, 0.29, kt);
  addHollowWindowSill(keepX + keepW * 0.5 + 0.004, 1.54, keepZ + 0.06, true, 0.14, 0.28, kt);
  addHollowWindowSill(0.92 + 0.144, 0.70, 0.24, true, 0.13, 0.25, 0.28);

  // === 3. TRUE 3D BOTANICAL ENGLISH IVY (gnarled woody stems + sculpted 3-lobed glossy leaves, 2 draw calls!) ===
  const rng = mulberry32(8831);
  const castleIvy = buildCastleBotanicalIvy(
    [
      // 1. Thick ivy blanket cascading over back-left corner & left flank of Keep Tower (front arched window clear!)
      { x0: keepX - keepW * 0.50, yTop: keepH + 0.24, yBot: 0.78, z0: keepZ - 0.14, nx: -1, nz: 0, spreadX: 0.04, spreadZ: 0.62, stems: 14, spillTop: true },
      { x0: keepX - keepW * 0.44, yTop: keepH + 0.16, yBot: 1.38, z0: keepZ + keepD * 0.50, nx: 0, nz: 1, spreadX: 0.20, spreadZ: 0.02, stems: 6, spillTop: true },
      // 2. Diagonal bright-olive vine cascade tumbling across front-right corner of Keep Tower!
      { x0: keepX + keepW * 0.42, yTop: keepH + 0.08, yBot: 0.96, z0: keepZ + keepD * 0.50, nx: 0, nz: 1, spreadX: 0.32, spreadZ: 0.02, stems: 11, diagX: -0.16, spillTop: true },
      { x0: keepX + keepW * 0.50, yTop: keepH + 0.06, yBot: 0.85, z0: keepZ + 0.14, nx: 1, nz: 0, spreadX: 0.02, spreadZ: 0.54, stems: 12, spillTop: true },
      // 3. Lush ivy cloak draping down front-left curtain wall beside the open arched gateway!
      { x0: -0.72, yTop: 1.08, yBot: 0.02, z0: 0.93, nx: 0, nz: 1, spreadX: 0.48, spreadZ: 0.02, stems: 15, spillTop: true },
      { x0: -1.10, yTop: 1.36, yBot: 0.04, z0: 0.10, nx: -1, nz: 0, spreadX: 0.02, spreadZ: 1.24, stems: 20, spillTop: true },
      // 4. Dense glossy emerald ivy carpeting the front-right bastion & entire right curtain wall corner!
      { x0: 0.52, yTop: 1.16, yBot: 0.02, z0: 0.93, nx: 0, nz: 1, spreadX: 0.58, spreadZ: 0.02, stems: 18, spillTop: true },
      { x0: 1.06, yTop: 1.32, yBot: 0.02, z0: 0.16, nx: 1, nz: 0, spreadX: 0.02, spreadZ: 1.30, stems: 22, spillTop: true },
      // 5. Inner courtyard climbing ivy creeping up the keep base next to the stone stairs!
      { x0: -0.34, yTop: 1.08, yBot: 0.18, z0: 0.17, nx: 0, nz: 1, spreadX: 0.28, spreadZ: 0.02, stems: 8 },
      // 6. Subtle trailing mossy ivy sprigs spilling over rear-right keep parapet & right crag edge!
      { x0: keepX + 0.04, yTop: keepH + 0.18, yBot: 1.45, z0: keepZ - keepD * 0.50, nx: 0, nz: -1, spreadX: 0.72, spreadZ: 0.02, stems: 10, spillTop: true },
    ],
    track,
    8831
  );
  castle.add(castleIvy);

  // === 4. SHARP ANGULAR COOL-GREY GRANITE CLIFF OUTCROPS FLANKING THE GATEWAY TRAIL (detail=3 welded -> crisp & fast!) ===
  const cragGeo = track(createFracturedRockGeo(0.50, 404, 3, 0.86));
  const cragMat = track(triplanarMaterial('castle.crag', textures));
  // Flanking angular grey granite cliff shoulders on LEFT & RIGHT of the castle gateway path (center path cleft stays 100% open!)
  const cragSpecs: Array<[number, number, number, number, number, number, number]> = [
    // Right granite cliff shoulder (prominent faceted grey crags under right curtain wall!)
    [0.98, -0.06, 1.22, 1.16, 0.92, 1.02, 0.94],
    [1.38, -0.22, 0.92, 1.08, 0.88, 0.98, 0.88],
    [0.82, -0.34, 1.72, 1.06, 0.78, 0.92, 0.86],
    [1.32, -0.44, 1.62, 1.10, 0.76, 0.96, 0.82],
    [1.58, -0.20, 0.16, 1.08, 0.88, 1.02, 0.78],
    [1.46, -0.38, -0.68, 1.02, 0.82, 0.98, 0.74],
    [1.04, -0.58, 2.15, 0.96, 0.62, 0.86, 0.80],
    // Left granite cliff shoulder (overlooking river & bridge, flanking left of stone steps!)
    [-1.02, -0.08, 1.18, 1.14, 0.90, 0.98, 0.84],
    [-1.44, -0.10, 0.76, 1.22, 0.92, 1.04, 0.78],
    [-1.68, -0.24, 0.12, 1.14, 0.86, 1.02, 0.74],
    [-1.62, -0.42, 1.08, 1.08, 0.78, 0.94, 0.72],
    [-1.18, -0.44, 1.74, 1.02, 0.68, 0.88, 0.76],
    [-0.84, -0.54, 1.98, 0.86, 0.56, 0.80, 0.78],
    [-1.92, -0.48, -0.38, 0.96, 0.76, 0.90, 0.66],
    [-1.52, -0.32, -0.94, 1.02, 0.80, 0.96, 0.68],
    // Deep lower granite plinth boulders anchoring back & sides
    [0.08, -0.36, -1.24, 1.15, 0.82, 0.92, 0.70],
    [0.88, -0.34, -1.08, 1.05, 0.78, 0.92, 0.72],
    [-0.82, -0.34, -1.16, 1.08, 0.80, 0.94, 0.70],
  ];
  const cragInst = new THREE.InstancedMesh(cragGeo, cragMat, cragSpecs.length);
  cragInst.castShadow = true;
  cragInst.receiveShadow = true;
  cragSpecs.forEach(([x, y, z, sx, sy, sz, lum], i) => {
    dummy.position.set(x, y, z);
    dummy.rotation.set(rng() * 0.5, rng() * 6, rng() * 0.5);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    cragInst.setMatrixAt(i, dummy.matrix);
    cragInst.setColorAt(i, new THREE.Color(lum, lum * 0.99, lum * 0.94));
  });
  cragInst.instanceMatrix.needsUpdate = true;
  if (cragInst.instanceColor) cragInst.instanceColor.needsUpdate = true;
  castle.add(cragInst);

  // === 5. NATURAL HALF-BURIED GRANITE STEPPING ROCKS ALONG THE DIRT GATEWAY TRAIL ===
  // Distinct flat-topped fractured field rocks embedded snugly in the dirt slope with dirt showing cleanly between them!
  const stepRockGeo = track(createFracturedRockGeo(0.21, 913, 3, 0.36));
  const stepRockMat = track(triplanarMaterial('castle.stepRock', textures));
  castle.updateMatrixWorld(true);
  const invCastleMat = castle.matrixWorld.clone().invert();
  const stepRng = mulberry32(9137);
  // [worldX, worldZ, sx, sy, sz, sinkY, lum] — distinct organically staggered trail rocks with dirt between steps!
  const trailRockSpecs: Array<[number, number, number, number, number, number, number]> = [
    // Threshold rocks right at the arched doorway
    [5.88, -0.10, 0.94, 0.72, 0.76, 0.022, 0.90],
    [5.60, -0.02, 0.48, 0.58, 0.46, 0.026, 0.80],
    // Step 2 (slight left-right offset, dirt gap below threshold)
    [5.72,  0.26, 0.88, 0.68, 0.70, 0.024, 0.85],
    [6.02,  0.34, 0.54, 0.56, 0.48, 0.026, 0.88],
    // Step 3 (mid-slope, clear dirt between stones)
    [5.54,  0.60, 0.92, 0.68, 0.72, 0.024, 0.92],
    [5.28,  0.68, 0.50, 0.56, 0.46, 0.028, 0.78],
    [5.84,  0.72, 0.44, 0.52, 0.42, 0.026, 0.84],
    // Step 4 (lower-mid slope)
    [5.44,  0.96, 0.86, 0.66, 0.68, 0.025, 0.84],
    [5.72,  1.04, 0.48, 0.54, 0.44, 0.028, 0.80],
    // Step 5 (lower trail stones peeking lightly from the sandy footpath)
    [5.28,  1.30, 0.84, 0.62, 0.66, 0.026, 0.88],
    [5.04,  1.38, 0.44, 0.50, 0.42, 0.028, 0.76],
    [5.18,  1.62, 0.72, 0.56, 0.58, 0.028, 0.84],
  ];
  const stepRockInst = new THREE.InstancedMesh(stepRockGeo, stepRockMat, trailRockSpecs.length);
  stepRockInst.name = 'castlePathSteppingRocks';
  stepRockInst.castShadow = false;
  stepRockInst.receiveShadow = true;
  const worldPt = new THREE.Vector3();
  trailRockSpecs.forEach(([wx, wz, sx, sy, sz, sinkY, lum], i) => {
    // Sample local slope so each flat rock sits naturally flush with the hillside dirt!
    const hC = getTerrainHeight(wx, wz);
    const hAhead = getTerrainHeight(wx - 0.06, wz + 0.14);
    const hRight = getTerrainHeight(wx + 0.14, wz + 0.06);
    const pitchX = Math.atan2(hC - hAhead, 0.15) * 0.65;
    const rollZ = Math.atan2(hRight - hC, 0.15) * 0.55;
    // Sink rock center slightly below ground so only a low natural rock face protrudes ~4-6cm!
    worldPt.set(wx, hC - sinkY, wz).applyMatrix4(invCastleMat);
    dummy.position.copy(worldPt);
    dummy.rotation.set(pitchX + (stepRng() - 0.5) * 0.10, stepRng() * Math.PI * 2, rollZ + (stepRng() - 0.5) * 0.10);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    stepRockInst.setMatrixAt(i, dummy.matrix);
    stepRockInst.setColorAt(i, new THREE.Color(lum, lum * 0.99, lum * 0.95));
  });
  stepRockInst.instanceMatrix.needsUpdate = true;
  if (stepRockInst.instanceColor) stepRockInst.instanceColor.needsUpdate = true;
  castle.add(stepRockInst);

  root.add(castle);

  return castleRef!;
}
