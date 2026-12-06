// Procedural train roof, windowed side walls, railway tires, spoked driving wheels, and bogie trucks.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { RAIL_TOP_OFFSET, TRACK_GAUGE } from '../trainTrack';
import { mergeIndexed, mergePart } from '../mergeParts';
import { MaterialBatcher } from './brushedPbr';

// =========================================================================
// SMOOTH BEVELED ARCHITECTURAL GEOMETRY GENERATORS (ZERO SHARP CG EDGES!)
// =========================================================================

/** Builds a smooth parabolic arched railway roof with soft multi-segment rounded eaves! */
export function createArchedRoofGeo(width: number, length: number, archRise: number, thickness: number): THREE.BufferGeometry {
  const hw = width * 0.5;
  const segs = 16;
  const shape = new THREE.Shape();
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const x = -hw + t * width;
    const u = (t - 0.5) * 2;
    const y = archRise * (1 - u * u) + thickness;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  for (let i = segs; i >= 0; i--) {
    const t = i / segs;
    const x = -hw + t * width;
    const u = (t - 0.5) * 2;
    const y = archRise * (1 - u * u);
    shape.lineTo(x, y);
  }
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: length,
    bevelEnabled: true,
    bevelThickness: 0.014,
    bevelSize: 0.011,
    bevelSegments: 3,
  });
  geo.translate(0, 0, -length * 0.5);
  // World-scale roof UVs so brushed canvas & standing-seam ribs read cleanly on top!
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, pos.getX(i) * 1.45 + 0.5, pos.getZ(i) * 0.95 + 0.5);
  }
  return geo;
}

/** Builds a softly beveled pitched gable boxcar roof extrusion with clean world-scale UVs! */
export function createGableRoofGeo(width: number, length: number, ridgeRise: number, thickness: number): THREE.BufferGeometry {
  const hw = width * 0.5;
  const shape = new THREE.Shape();
  shape.moveTo(-hw, 0);
  shape.lineTo(0, ridgeRise);
  shape.lineTo(hw, 0);
  shape.lineTo(hw, thickness);
  shape.lineTo(0, ridgeRise + thickness);
  shape.lineTo(-hw, thickness);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: length,
    bevelEnabled: true,
    bevelThickness: 0.013,
    bevelSize: 0.010,
    bevelSegments: 3,
  });
  geo.translate(0, 0, -length * 0.5);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, pos.getX(i) * 1.55 + 0.5, pos.getZ(i) * 0.95 + 0.5);
  }
  return geo;
}

/**
 * Builds a genuine hollow wall panel with smoothly beveled arched-top window cutouts!
 * Multi-segment bevel catches warm realistic wood highlights along every window jamb & arch!
 */
export function createWindowedSideWallGeo(
  length: number,
  height: number,
  thickness: number,
  windowCenters: readonly number[],
  winW: number,
  winY0: number,
  winStraightH: number,
  archR: number
): THREE.BufferGeometry {
  const hl = length * 0.5;
  const wall = new THREE.Shape();
  wall.moveTo(-hl, 0);
  wall.lineTo(hl, 0);
  wall.lineTo(hl, height);
  wall.lineTo(-hl, height);
  wall.closePath();

  const hw = winW * 0.5;
  for (const cx of windowCenters) {
    const hole = new THREE.Path();
    hole.moveTo(cx - hw, winY0);
    hole.lineTo(cx + hw, winY0);
    hole.lineTo(cx + hw, winY0 + winStraightH);
    if (archR > 0.001) {
      const arcSteps = 10;
      for (let i = 1; i < arcSteps; i++) {
        const a = (i / arcSteps) * Math.PI;
        hole.lineTo(cx + Math.cos(a) * hw, winY0 + winStraightH + Math.sin(a) * archR);
      }
    }
    hole.lineTo(cx - hw, winY0 + winStraightH);
    hole.closePath();
    wall.holes.push(hole);
  }

  const geo = new THREE.ExtrudeGeometry(wall, {
    depth: thickness,
    bevelEnabled: true,
    bevelThickness: 0.007,
    bevelSize: 0.006,
    bevelSegments: 2,
    curveSegments: 10,
  });
  geo.translate(0, 0, -thickness * 0.5);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, pos.getX(i) * 1.45, pos.getY(i) * 1.45);
  }
  return geo;
}

/** Builds a curved eyebrow wooden drip-molding arch hood that crowns each Victorian arched window! */
export function createWindowArchHoodGeo(winW: number, archR: number): THREE.BufferGeometry {
  const rOut = winW * 0.5 + 0.015;
  const rIn = winW * 0.5 - 0.002;
  const shape = new THREE.Shape();
  const steps = 10;
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI;
    const x = Math.cos(a) * rOut;
    const y = Math.sin(a) * (archR + 0.014);
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  for (let i = steps; i >= 0; i--) {
    const a = (i / steps) * Math.PI;
    shape.lineTo(Math.cos(a) * rIn, Math.sin(a) * (archR - 0.002));
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.016,
    bevelEnabled: true,
    bevelThickness: 0.004,
    bevelSize: 0.003,
    bevelSegments: 2,
  });
  geo.translate(0, 0, -0.008);
  return geo;
}

/**
 * Builds an authentic machined steel railway tire + inner guiding flange via LatheGeometry.
 * Oriented around the local X axis: outer beveled rim faces `+side`, inner rail flange faces `-side`.
 */
export function createRailwayTireGeo(
  radius: number,
  width: number,
  flangeH: number,
  rimThick: number,
  side: 1 | -1,
  radialSegs = 28
): THREE.BufferGeometry {
  const hw = width * 0.5;
  const rIn = radius - rimThick;
  // LatheGeometry revolves (x = radius, y = axial position) around local Y; after rotateZ(-PI/2), +Y maps to +X!
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(rIn, -hw),                        // inner rim back
    new THREE.Vector2(radius + flangeH * 0.72, -hw),    // flange back face
    new THREE.Vector2(radius + flangeH, -hw + 0.004),   // flange crest
    new THREE.Vector2(radius + flangeH * 0.78, -hw + 0.0085), // flange throat fillet
    new THREE.Vector2(radius + 0.001, -hw + 0.011),     // inner tread edge (coned slightly)
    new THREE.Vector2(radius - 0.001, hw - 0.003),      // outer tread edge
    new THREE.Vector2(radius - 0.004, hw),              // outer tire bevel
    new THREE.Vector2(rIn, hw),                         // outer inner-rim edge
    new THREE.Vector2(rIn, -hw),                        // close profile
  ];
  const geo = new THREE.LatheGeometry(pts, radialSegs);
  // Rotate so lathe Y-axis becomes X-axis: side=+1 puts flange at -X (inside gauge), side=-1 puts flange at +X (inside gauge)!
  geo.rotateZ(side > 0 ? -Math.PI * 0.5 : Math.PI * 0.5);
  return geo;
}

export interface WheelAssetTriple {
  steelGeo: THREE.BufferGeometry;
  centerGeo: THREE.BufferGeometry;
  brassGeo: THREE.BufferGeometry;
}

/**
 * Builds shared museum-grade 12-spoke Baldwin-style locomotive driving wheel geometries
 * (LatheGeometry flanged steel tire + solid beveled crescent counterweight + teardrop crankpin boss + 12 tapered cast spokes!).
 */
export function createDrivingWheelAssets(
  radius: number,
  side: 1 | -1,
  crankR: number,
  track: <T extends { dispose: () => void }>(obj: T) => T
): WheelAssetTriple {
  const steelList: THREE.BufferGeometry[] = [];
  const centerList: THREE.BufferGeometry[] = [];
  const brassList: THREE.BufferGeometry[] = [];

  const pushTo = (
    list: THREE.BufferGeometry[],
    src: THREE.BufferGeometry,
    pos: [number, number, number] = [0, 0, 0],
    rot: [number, number, number] = [0, 0, 0],
    scale: [number, number, number] = [1, 1, 1]
  ) => {
    const g = mergePart(src);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    for (const k of Object.keys(g.attributes)) {
      if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
    }
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(...pos),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)),
      new THREE.Vector3(...scale)
    );
    g.applyMatrix4(m);
    list.push(g);
  };

  // 1. Machined steel tire + inner guiding flange
  const tire = createRailwayTireGeo(radius, 0.032, 0.015, 0.016, side, 20);
  pushTo(steelList, tire);
  tire.dispose();

  // Steel crankpin projecting outward at bottom dead center (0, -crankR, 0)
  const pin = new THREE.CylinderGeometry(0.011, 0.012, 0.044, 8);
  pushTo(steelList, pin, [side * 0.018, -crankR, 0], [0, 0, Math.PI * 0.5]);
  pin.dispose();

  // 2. Cast-iron inner wheel rim ring (beveled annular ring seated cleanly inside the steel tire)
  const rimOuter = radius - 0.014;
  const rimInner = radius - 0.026;
  const rimShape = new THREE.Shape();
  rimShape.absarc(0, 0, rimOuter, 0, Math.PI * 2, false);
  const rimHole = new THREE.Path();
  rimHole.absarc(0, 0, rimInner, 0, Math.PI * 2, true);
  rimShape.holes.push(rimHole);
  const rimGeo = new THREE.ExtrudeGeometry(rimShape, {
    depth: 0.022,
    bevelEnabled: true,
    bevelThickness: 0.0025,
    bevelSize: 0.002,
    bevelSegments: 1,
    curveSegments: 16,
  });
  rimGeo.translate(0, 0, -0.011);
  rimGeo.rotateY(Math.PI * 0.5);
  pushTo(centerList, rimGeo);
  rimGeo.dispose();

  // Solid beveled crescent counterweight wedged cleanly opposite the crankpin (+Y top half)!
  const cwInner = radius * 0.56;
  const cwOuter = rimInner + 0.003;
  const cwHalfAng = Math.PI * 0.34;
  const cwShape = new THREE.Shape();
  const cwSteps = 8;
  for (let i = 0; i <= cwSteps; i++) {
    const a = Math.PI * 0.5 - cwHalfAng + (i / cwSteps) * cwHalfAng * 2;
    const px = Math.cos(a) * cwOuter;
    const py = Math.sin(a) * cwOuter;
    if (i === 0) cwShape.moveTo(px, py);
    else cwShape.lineTo(px, py);
  }
  for (let i = cwSteps; i >= 0; i--) {
    const a = Math.PI * 0.5 - cwHalfAng + (i / cwSteps) * cwHalfAng * 2;
    cwShape.lineTo(Math.cos(a) * cwInner, Math.sin(a) * cwInner);
  }
  cwShape.closePath();
  const cwGeo = new THREE.ExtrudeGeometry(cwShape, {
    depth: 0.020,
    bevelEnabled: true,
    bevelThickness: 0.003,
    bevelSize: 0.0025,
    bevelSegments: 1,
  });
  cwGeo.translate(0, 0, -0.010);
  cwGeo.rotateY(Math.PI * 0.5);
  pushTo(centerList, cwGeo);
  cwGeo.dispose();

  // Sculpted cast-iron hub + teardrop crankpin boss (connecting center axle to -crankR!)
  const hubCyl = new THREE.CylinderGeometry(0.030, 0.033, 0.030, 10);
  pushTo(centerList, hubCyl, [0, 0, 0], [0, 0, Math.PI * 0.5]);
  hubCyl.dispose();
  const bossCyl = new THREE.CylinderGeometry(0.019, 0.022, 0.028, 10);
  pushTo(centerList, bossCyl, [side * 0.002, -crankR, 0], [0, 0, Math.PI * 0.5]);
  bossCyl.dispose();
  const webBox = new RoundedBoxGeometry(0.022, crankR, 0.034, 1, 0.005);
  pushTo(centerList, webBox, [side * 0.001, -crankR * 0.5, 0]);
  webBox.dispose();

  // 12 tapered oval-section cast spokes radiating cleanly from hub to inner rim!
  const spokeLen = rimInner - 0.022;
  const spokeGeo = new THREE.CylinderGeometry(0.0046, 0.0072, spokeLen, 6);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 + Math.PI / 12;
    const midR = 0.024 + spokeLen * 0.5;
    pushTo(centerList, spokeGeo, [0, Math.cos(a) * midR, Math.sin(a) * midR], [a, 0, 0], [1.35, 1, 0.85]);
  }
  spokeGeo.dispose();

  // 3. Turned brass axle hub end-cap + hexagonal center nut!
  const capCyl = new THREE.CylinderGeometry(0.017, 0.021, 0.012, 12);
  pushTo(brassList, capCyl, [side * 0.018, 0, 0], [0, 0, Math.PI * 0.5]);
  capCyl.dispose();
  const hexNut = new THREE.CylinderGeometry(0.009, 0.009, 0.010, 6);
  pushTo(brassList, hexNut, [side * 0.025, 0, 0], [0, 0, Math.PI * 0.5]);
  hexNut.dispose();

  const mergeAll = (list: THREE.BufferGeometry[]) => {
    const m = mergeIndexed(list, false)!;
    for (const g of list) g.dispose();
    return track(m);
  };

  return {
    steelGeo: mergeAll(steelList),
    centerGeo: mergeAll(centerList),
    brassGeo: mergeAll(brassList),
  };
}

/**
 * Builds shared museum-grade dished cast-iron ribbed/spoked bogie & pilot wheels
 * (Machined LatheGeometry steel tire + inner flange + dished cast center with 8 radial ribs + proud axle boss!).
 */
export function createRibbedBogieWheelAssets(
  radius: number,
  side: 1 | -1,
  spoked: boolean,
  track: <T extends { dispose: () => void }>(obj: T) => T
): { steelGeo: THREE.BufferGeometry; centerGeo: THREE.BufferGeometry } {
  const steelGeo = track(createRailwayTireGeo(radius, 0.025, 0.011, 0.012, side, 14));
  const centerList: THREE.BufferGeometry[] = [];
  const pushTo = (
    src: THREE.BufferGeometry,
    pos: [number, number, number] = [0, 0, 0],
    rot: [number, number, number] = [0, 0, 0],
    scale: [number, number, number] = [1, 1, 1]
  ) => {
    const g = mergePart(src);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    for (const k of Object.keys(g.attributes)) {
      if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
    }
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(...pos),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)),
      new THREE.Vector3(...scale)
    );
    g.applyMatrix4(m);
    centerList.push(g);
  };

  // Recessed cast-iron wheel center disc (skip full disc for spoked pilot wheels!)
  if (!spoked) {
    const webCyl = new THREE.CylinderGeometry(radius - 0.010, radius - 0.010, 0.012, 12);
    pushTo(webCyl, [-side * 0.001, 0, 0], [0, 0, Math.PI * 0.5]);
    webCyl.dispose();
  }
  // Proud cast center hub boss + machined outer ring step
  const hub = new THREE.CylinderGeometry(radius * 0.30, radius * 0.35, 0.024, 10);
  pushTo(hub, [side * 0.002, 0, 0], [0, 0, Math.PI * 0.5]);
  hub.dispose();
  const axleTip = new THREE.CylinderGeometry(radius * 0.16, radius * 0.16, 0.030, 6);
  pushTo(axleTip, [side * 0.004, 0, 0], [0, 0, Math.PI * 0.5]);
  axleTip.dispose();

  // 8 radial cast stiffening ribs (or open spokes on locomotive pilot wheel!)
  const ribLen = radius - 0.015;
  const rib = new THREE.CylinderGeometry(0.004, 0.0055, ribLen, 4);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const midR = 0.010 + ribLen * 0.45;
    pushTo(rib, [side * (spoked ? 0 : 0.005), Math.cos(a) * midR, Math.sin(a) * midR], [a, 0, 0], [1.2, 1, 0.85]);
  }
  rib.dispose();

  const mergedCenter = mergeIndexed(centerList, false)!;
  for (const g of centerList) g.dispose();
  return { steelGeo, centerGeo: track(mergedCenter) };
}

/** Places a railcar cleanly on the closed track spline using front & rear bogie contact points. */
export function placeCarOnTrack(
  curve: THREE.CatmullRomCurve3,
  curveLen: number,
  centerU: number,
  halfWheelbase: number,
  outRoot: THREE.Group,
  pFront: THREE.Vector3,
  pRear: THREE.Vector3,
  dir: THREE.Vector3,
  right: THREE.Vector3,
  up: THREE.Vector3,
  mat: THREE.Matrix4
): void {
  const du = halfWheelbase / curveLen;
  const uF = (((centerU + du) % 1) + 1) % 1;
  const uR = (((centerU - du) % 1) + 1) % 1;
  curve.getPointAt(uF, pFront);
  curve.getPointAt(uR, pRear);

  outRoot.position.addVectors(pFront, pRear).multiplyScalar(0.5);
  outRoot.position.y += RAIL_TOP_OFFSET;

  dir.subVectors(pFront, pRear).normalize();
  right.set(dir.z, 0, -dir.x);
  if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
  else right.normalize();
  up.crossVectors(dir, right).normalize();

  mat.makeBasis(right, up, dir);
  outRoot.quaternion.setFromRotationMatrix(mat);
}

/** Merges left+right wheel geometries onto a single axle so each spinning wheelset uses 2 draw calls instead of 5–7! */
export function mergeWheelPairGeo(
  leftGeo: THREE.BufferGeometry,
  rightGeo: THREE.BufferGeometry,
  halfG: number,
  extraCentered?: THREE.BufferGeometry
): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const prep = (src: THREE.BufferGeometry, tx: number, rotZ = 0) => {
    const g = mergePart(src);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
    if (rotZ !== 0) g.rotateZ(rotZ);
    if (tx !== 0) g.translate(tx, 0, 0);
    parts.push(g);
  };
  prep(leftGeo, -halfG);
  prep(rightGeo, halfG);
  if (extraCentered) prep(extraCentered, 0, Math.PI * 0.5);
  const merged = mergeIndexed(parts, false)!;
  for (const g of parts) g.dispose();
  return merged;
}

/** Adds bogie truck frame/springs/brakes to `batcher` and registers its 2 spinning axle offsets for unified GPU instancing! */
export function addDetailedBogieTruck(
  carIndex: number,
  batcher: MaterialBatcher,
  zPos: number,
  coilRingGeo: THREE.BufferGeometry,
  softBox: THREE.BufferGeometry,
  wheelCenterMat: THREE.Material,
  steelMat: THREE.Material,
  darkIronMat: THREE.Material,
  bogieAxleBindingsOut: Array<{ carIndex: number; zLocal: number }>
): void {
  const halfG = TRACK_GAUGE * 0.5;
  for (const dz of [-0.118, 0.118]) {
    bogieAxleBindingsOut.push({ carIndex, zLocal: zPos + dz });
  }
  // Arch-bar equalizer side-frames, hinged journal oil-boxes, stacked helical bolster coils & brake shoes!
  for (const side of [-1, 1]) {
    const sx = side * (halfG + 0.032);
    // Upper arched bar, lower tie bar & center bolster column struts
    batcher.add(softBox, darkIronMat, [sx, 0.098, zPos], [0, 0, 0], [0.022, 0.016, 0.31]);
    batcher.add(softBox, darkIronMat, [sx, 0.044, zPos], [0, 0, 0], [0.020, 0.014, 0.25]);
    for (const cz of [-0.044, 0.044]) {
      batcher.add(softBox, darkIronMat, [sx, 0.071, zPos + cz], [0, 0, 0], [0.022, 0.056, 0.015]);
    }
    // Cast-iron axle journal boxes with slightly slanted hinged oil-lid caps!
    for (const dz of [-0.118, 0.118]) {
      batcher.add(softBox, darkIronMat, [sx + side * 0.005, 0.068, zPos + dz], [0, 0, 0], [0.034, 0.046, 0.048]);
      batcher.add(softBox, wheelCenterMat, [sx + side * 0.019, 0.070, zPos + dz], [0, 0, -side * 0.16], [0.010, 0.034, 0.034]);
    }
    // True stacked helical coil bolster springs (2 columns x 4 coils!)
    for (const spZ of [-0.019, 0.019]) {
      for (let c = 0; c < 4; c++) {
        batcher.add(coilRingGeo, steelMat, [sx, 0.056 + c * 0.0095, zPos + spZ], [Math.PI * 0.5, 0, 0]);
      }
    }
    // Cast-iron curved brake shoes tucked cleanly against the inner face of both wheels!
    batcher.add(softBox, darkIronMat, [side * halfG, 0.064, zPos - 0.046], [0.22, 0, 0], [0.028, 0.044, 0.016]);
    batcher.add(softBox, darkIronMat, [side * halfG, 0.064, zPos + 0.046], [-0.22, 0, 0], [0.028, 0.044, 0.016]);
  }
  // Cross bolster transom & transverse brake hanger beams
  batcher.add(softBox, darkIronMat, [0, 0.102, zPos], [0, 0, 0], [TRACK_GAUGE + 0.072, 0.026, 0.064]);
  batcher.add(softBox, darkIronMat, [0, 0.064, zPos - 0.046], [0, 0, 0], [TRACK_GAUGE + 0.02, 0.014, 0.014]);
  batcher.add(softBox, darkIronMat, [0, 0.064, zPos + 0.046], [0, 0, 0], [TRACK_GAUGE + 0.02, 0.014, 0.014]);
}

