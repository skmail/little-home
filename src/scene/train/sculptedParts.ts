// Sculpted locomotive & coach fittings: smokestack, domes, bell, cylinders, headlamps, couplers, coal.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeIndexed, mergePart } from '../mergeParts';
import { MaterialBatcher } from './brushedPbr';

// =========================================================================
// SCULPTED HISTORICAL RAILWAY HARDWARE GEOMETRY SUITE
// (Lathe-turned castings, extruded housings, bent TubeGeometry pipes & organic coal!)
// =========================================================================

/** Helper: LatheGeometry from [radius, y] profile points (axis = +Y). */
export function latheProfile(pts: ReadonlyArray<[number, number]>, segs = 24): THREE.LatheGeometry {
  return new THREE.LatheGeometry(
    pts.map(([r, y]) => new THREE.Vector2(Math.max(0.0005, r), y)),
    segs
  );
}

/** Smooth bent pipe/handrail TubeGeometry along 3D control points. */
export function makeBentTubeGeo(pts: ReadonlyArray<[number, number, number]>, radius: number, segs = 16, radialSegs = 8): THREE.TubeGeometry {
  const curve = new THREE.CatmullRomCurve3(pts.map(([x, y, z]) => new THREE.Vector3(x, y, z)), false, 'centripetal', 0.5);
  return new THREE.TubeGeometry(curve, segs, radius, radialSegs, false);
}

/** 1. Continuous Lathe-Turned Cast-Iron Baldwin Cap-Stack Smokestack (with recessed hollow soot bore!). */
export function createSculptedSmokestackGeo(): THREE.LatheGeometry {
  return latheProfile([
    [0.098, -0.020], // curved boiler saddle flange
    [0.088,  0.012],
    [0.070,  0.045], // waist base
    [0.056,  0.140], // slender concave neck
    [0.058,  0.205],
    [0.074,  0.268], // bold Victorian crown flare
    [0.092,  0.305],
    [0.098,  0.318], // outer rolled lip
    [0.088,  0.328], // top rim crest
    [0.074,  0.324], // inner rim edge
    [0.052,  0.255], // hollow interior throat
    [0.048,  0.080], // deep recessed dark flue!
  ], 26);
}

/** 2. Lathe-Turned Cast-Iron Smokebox Front Plate (stepped ring + dished convex door + central boss!). */
export function createSculptedSmokeboxDoorGeo(): THREE.LatheGeometry {
  const g = latheProfile([
    [0.194, 0.000], // outer riveted smokebox flange
    [0.194, 0.016],
    [0.180, 0.022], // door seat step
    [0.174, 0.036],
    [0.152, 0.062], // dished cast-iron door curve
    [0.118, 0.080],
    [0.076, 0.092],
    [0.048, 0.096], // central medallion boss seat
    [0.001, 0.098],
  ], 28);
  g.rotateX(Math.PI * 0.5); // orient axis along +Z (forward)
  return g;
}

/** 3. Lathe-Turned Fluted Brass Victorian Sand Dome (saddle skirt -> waist -> ogee cap -> finial!). */
export function createSculptedSandDomeGeo(): THREE.LatheGeometry {
  return latheProfile([
    [0.098, -0.018], // curved saddle base hugging boiler
    [0.092,  0.010],
    [0.080,  0.024], // lower ogee collar
    [0.072,  0.042],
    [0.068,  0.112], // slender waist barrel
    [0.078,  0.128], // stepped cornice bead
    [0.074,  0.140],
    [0.060,  0.165], // domed cap curve
    [0.034,  0.184],
    [0.014,  0.196], // finial neck
    [0.018,  0.206], // acorn finial tip
    [0.001,  0.218],
  ], 24);
}

/** 4. Lathe-Turned Tall Molded Brass Steam Dome (classic Baldwin stepped silhouette!). */
export function createSculptedSteamDomeGeo(): THREE.LatheGeometry {
  return latheProfile([
    [0.096, -0.018],
    [0.088,  0.012],
    [0.076,  0.026],
    [0.070,  0.044],
    [0.068,  0.138],
    [0.074,  0.150],
    [0.066,  0.168],
    [0.050,  0.196],
    [0.024,  0.212],
    [0.001,  0.218],
  ], 24);
}

/** 5. Lathe-Turned Cast-Brass Locomotive Bell (flared sound-bow lip + crown!). */
export function createSculptedBellGeo(): THREE.LatheGeometry {
  return latheProfile([
    [0.048, 0.000], // flared rim lip
    [0.042, 0.010],
    [0.032, 0.030], // waist curve
    [0.027, 0.055],
    [0.020, 0.072], // crown shoulder
    [0.008, 0.080],
    [0.001, 0.084],
  ], 22);
}

/** 6. Lathe-Turned Ribbed Cast-Iron Steam Cylinder Lagging (with stepped bolted end flanges!). */
export function createSculptedSteamCylGeo(): THREE.LatheGeometry {
  const g = latheProfile([
    [0.074, -0.128], // rear head recess
    [0.086, -0.122], // rear flange ring
    [0.088, -0.106],
    [0.082, -0.098], // main lagging barrel
    [0.084,  0.000],
    [0.082,  0.098],
    [0.088,  0.106], // front flange ring
    [0.086,  0.122],
    [0.074,  0.128], // front head seat
    [0.001,  0.128],
  ], 22);
  g.rotateX(Math.PI * 0.5);
  return g;
}

/** 7. Sculpted Victorian Oil Headlamp Housing + Parabolic Brass Reflector + Scalloped Chimney + Curved Lens! */
export function addSculptedHeadlamp(
  batch: MaterialBatcher,
  ironMat: THREE.Material,
  brassMat: THREE.Material,
  lensMat: THREE.Material,
  glassMat: THREE.Material,
  cx: number,
  cy: number,
  cz: number
): void {
  // Arched Victorian lantern case body (ExtrudeGeometry — zero boxy cube!)
  const hw = 0.062, hBot = -0.062, hSpring = 0.022;
  const s = new THREE.Shape();
  s.moveTo(-hw, hBot);
  s.lineTo(hw, hBot);
  s.lineTo(hw, hSpring);
  s.absarc(0, hSpring, hw, 0, Math.PI, false);
  s.closePath();
  const caseGeo = new THREE.ExtrudeGeometry(s, {
    depth: 0.122,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.006,
    bevelSegments: 2,
    curveSegments: 14,
  });
  caseGeo.translate(0, 0, -0.061);
  batch.add(caseGeo, ironMat, [cx, cy, cz]);
  caseGeo.dispose();

  // Arched overhanging brass visor brow above the lens!
  const browShape = new THREE.Shape();
  browShape.absarc(0, hSpring, hw + 0.011, 0, Math.PI, false);
  browShape.absarc(0, hSpring, hw - 0.002, Math.PI, 0, true);
  browShape.closePath();
  const browGeo = new THREE.ExtrudeGeometry(browShape, {
    depth: 0.036,
    bevelEnabled: true,
    bevelThickness: 0.004,
    bevelSize: 0.003,
    bevelSegments: 2,
    curveSegments: 14,
  });
  batch.add(browGeo, brassMat, [cx, cy, cz + 0.048]);
  browGeo.dispose();

  // Ornate Lathe-turned scalloped oil-lamp chimney ventilator atop the arched hood!
  const chimGeo = latheProfile([
    [0.034, 0.000],
    [0.022, 0.014],
    [0.018, 0.036],
    [0.036, 0.046], // flared rain cap skirt
    [0.028, 0.056],
    [0.012, 0.066],
    [0.001, 0.072],
  ], 16);
  batch.add(chimGeo, brassMat, [cx, cy + hSpring + hw - 0.004, cz - 0.004]);
  chimGeo.dispose();

  // Deep parabolic turned brass reflector bezel ring + recessed inner parabolic dish!
  const bezelGeo = latheProfile([
    [0.042, -0.026], // inner parabolic throat
    [0.052,  0.002],
    [0.058,  0.014], // outer brass bezel rim
    [0.062,  0.010],
    [0.060, -0.006],
  ], 24);
  bezelGeo.rotateX(Math.PI * 0.5);
  batch.add(bezelGeo, brassMat, [cx, cy - 0.004, cz + 0.066]);
  bezelGeo.dispose();

  // Warm glowing parabolic oil-wick core recessed inside reflector + curved convex specular glass lens!
  // (LatheGeometry profiles MUST ascend in y so outward normals face +Z after rotateX(+PI/2)!)
  const coreGeo = latheProfile([
    [0.045, -0.014],
    [0.044,  0.002],
    [0.028,  0.011],
    [0.001,  0.015],
  ], 20);
  coreGeo.rotateX(Math.PI * 0.5);
  batch.add(coreGeo, lensMat, [cx, cy - 0.004, cz + 0.062]);
  coreGeo.dispose();

  const convexGlassGeo = latheProfile([
    [0.054, 0.000],
    [0.048, 0.008],
    [0.028, 0.018],
    [0.001, 0.022],
  ], 20);
  convexGlassGeo.rotateX(Math.PI * 0.5);
  batch.add(convexGlassGeo, glassMat, [cx, cy - 0.004, cz + 0.066]);
  convexGlassGeo.dispose();

  // Twin curved wrought-iron scrolled support brackets anchoring headlamp shelf cleanly onto smokebox!
  for (const side of [-1, 1]) {
    const brGeo = makeBentTubeGeo([
      [side * 0.052, cy - 0.068, cz + 0.042],
      [side * 0.068, cy - 0.095, cz + 0.018],
      [side * 0.088, cy - 0.118, cz - 0.025],
    ], 0.007, 10, 6);
    batch.add(brGeo, ironMat);
    brGeo.dispose();
  }
}

/** 8. Sculpted AAR Janney Cast-Iron Knuckle Coupler + Draped Rubber Air-Brake Hose (ZERO plain boxes!). */
export function addSculptedCoupler(
  batch: MaterialBatcher,
  ironMat: THREE.Material,
  brassMat: THREE.Material,
  zEnd: number,
  dir: 1 | -1, // +1 faces forward (+Z), -1 faces aft (-Z)
  y = 0.148
): void {
  // Cast-iron drawbar shank + beveled draft pocket collar
  const pocket = new RoundedBoxGeometry(0.064, 0.048, 0.052, 2, 0.010);
  batch.add(pocket, ironMat, [0, y, zEnd]);
  pocket.dispose();

  // Extruded asymmetric Janney knuckle coupler head (authentic hooked jaw silhouette!)
  const ks = new THREE.Shape();
  ks.moveTo(-0.018, 0.0);
  ks.lineTo(0.018, 0.0);
  ks.lineTo(0.028, 0.036);
  ks.lineTo(0.034, 0.056);
  ks.lineTo(0.016, 0.072);
  ks.lineTo(0.002, 0.064);
  ks.lineTo(0.012, 0.048);
  ks.lineTo(-0.008, 0.044);
  ks.lineTo(-0.026, 0.058);
  ks.lineTo(-0.032, 0.042);
  ks.lineTo(-0.022, 0.022);
  ks.closePath();
  const kGeo = new THREE.ExtrudeGeometry(ks, {
    depth: 0.032,
    bevelEnabled: true,
    bevelThickness: 0.004,
    bevelSize: 0.003,
    bevelSegments: 2,
  });
  kGeo.rotateX(Math.PI * 0.5);
  kGeo.translate(0, 0.016, 0);
  batch.add(kGeo, ironMat, [0, y, zEnd + dir * 0.018], [0, dir > 0 ? 0 : Math.PI, 0]);
  kGeo.dispose();

  // Draped catenary rubber Westinghouse air-brake hose with brass glad-hand tip!
  const hoseGeo = makeBentTubeGeo([
    [dir * 0.058, y - 0.008, zEnd + dir * 0.010],
    [dir * 0.048, y - 0.056, zEnd + dir * 0.048],
    [dir * 0.018, y - 0.068, zEnd + dir * 0.078],
  ], 0.0065, 10, 6);
  batch.add(hoseGeo, ironMat);
  hoseGeo.dispose();

  const gladGeo = latheProfile([[0.010, 0], [0.011, 0.014], [0.007, 0.020]], 8);
  batch.add(gladGeo, brassMat, [dir * 0.018, y - 0.074, zEnd + dir * 0.078], [dir * 0.45, 0, 0]);
  gladGeo.dispose();
}

/** 9. Sculpted 4-Spoked Cast-Iron Hand-Brake Wheel with Hub & Ratchet Pawl! */
export function createSpokedBrakeWheelGeo(radius = 0.046): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const rim = new THREE.TorusGeometry(radius, 0.0072, 8, 20);
  rim.rotateX(Math.PI * 0.5);
  parts.push(rim);
  const hub = latheProfile([[0.013, -0.008], [0.014, 0.008], [0.008, 0.014], [0.001, 0.016]], 12);
  parts.push(hub);
  for (let i = 0; i < 4; i++) {
    const sp = new THREE.CylinderGeometry(0.0042, 0.0052, radius * 1.9, 6);
    sp.rotateZ(Math.PI * 0.5);
    sp.rotateY((i * Math.PI) / 4);
    parts.push(sp);
  }
  const norm = parts.map((p) => {
    const g = mergePart(p);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
    return g;
  });
  const merged = mergeIndexed(norm, false)!;
  for (const p of parts) p.dispose();
  for (const g of norm) g.dispose();
  return merged;
}

/** 10. Lathe-Turned Victorian Clerestory Torpedo/Globe Brass Roof Ventilator! */
export function createSculptedRoofVentGeo(): THREE.LatheGeometry {
  return latheProfile([
    [0.022, 0.000], // roof mounting flange
    [0.015, 0.008],
    [0.014, 0.032], // flue pipe stalk
    [0.028, 0.038], // flared storm skirt
    [0.032, 0.046], // globe louver rim
    [0.024, 0.058], // domed weather cap
    [0.010, 0.064],
    [0.005, 0.072], // finial spire
    [0.001, 0.078],
  ], 18);
}

/** 11. Miniature Cast-Iron & Brass Victorian Rear Marker Lantern (REPLACES giant floating red balls!). */
export function addSculptedMarkerLantern(
  batch: MaterialBatcher,
  ironMat: THREE.Material,
  brassMat: THREE.Material,
  rubyLensMat: THREE.Material,
  x: number,
  y: number,
  z: number,
  side: 1 | -1
): void {
  // Curved wrought-iron scroll mounting bracket extending cleanly from balcony stanchion
  const brGeo = makeBentTubeGeo([
    [x - side * 0.004, y - 0.028, z + 0.020],
    [x + side * 0.006, y - 0.014, z + 0.004],
    [x + side * 0.008, y + 0.006, z - 0.008],
  ], 0.0045, 8, 6);
  batch.add(brGeo, ironMat);
  brGeo.dispose();

  const lx = x + side * 0.008;
  const lz = z - 0.010;

  // Lathe-turned stepped brass & blackened-iron lantern body (oil font + waist + stepped ventilator cap!)
  const bodyGeo = latheProfile([
    [0.015, -0.034], // base ring
    [0.022, -0.026], // oil fount bulge
    [0.018, -0.016],
    [0.019,  0.012], // lens housing drum
    [0.024,  0.018], // rain eave collar
    [0.016,  0.028], // stepped chimney vent
    [0.020,  0.036],
    [0.010,  0.044], // top cap
    [0.001,  0.048],
  ], 16);
  batch.add(bodyGeo, ironMat, [lx, y, lz]);
  bodyGeo.dispose();

  // Brass top bail ring + protective brass collar trim around lens housing
  const bailGeo = new THREE.TorusGeometry(0.011, 0.0022, 6, 12);
  batch.add(bailGeo, brassMat, [lx, y + 0.052, lz]);
  bailGeo.dispose();

  // Small beveled brass bullseye lens bezel + recessed glowing ruby-red Fresnel lens facing aft (-Z)!
  const lensBezel = latheProfile([
    [0.011, 0.000],
    [0.016, 0.008],
    [0.018, 0.005],
    [0.016, -0.004],
  ], 14);
  lensBezel.rotateX(-Math.PI * 0.5);
  batch.add(lensBezel, brassMat, [lx, y - 0.002, lz - 0.016]);
  lensBezel.dispose();

  const rubyGeo = latheProfile([
    [0.014, 0.000],
    [0.010, 0.006],
    [0.001, 0.009],
  ], 14);
  rubyGeo.rotateX(-Math.PI * 0.5);
  batch.add(rubyGeo, rubyLensMat, [lx, y - 0.002, lz - 0.018]);
  rubyGeo.dispose();
}

/** 12. Organic Fractured Anthracite Coal Heap + Irregular Sheared Coal Shards (ZERO regular Platonic dice!). */
export function createOrganicCoalMoundGeo(): THREE.BufferGeometry {
  const segX = 18, segZ = 24;
  const w = 0.39, l = 0.54;
  const g = new THREE.PlaneGeometry(w, l, segX, segZ);
  g.rotateX(-Math.PI * 0.5);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const nx = x / (w * 0.5);
    const nz = z / (l * 0.5);
    const r2 = nx * nx + nz * nz;
    const mound = Math.max(0, 1.0 - r2 * 0.92);
    // Sharp multi-frequency ridged fracture displacement (looks like real jagged crushed anthracite!)
    const h1 = Math.abs(Math.sin(x * 34.7 + z * 21.3) * Math.cos(z * 29.1 - x * 17.5));
    const h2 = Math.abs(Math.sin(x * 67.3 - z * 53.9 + 1.4));
    const ridge = (1.0 - h1) * 0.028 + (1.0 - h2) * 0.014;
    const y = Math.pow(mound, 0.78) * 0.145 + ridge * Math.min(1, mound * 2.2) - 0.02;
    pos.setY(i, y);
  }
  const nonIdx = g.toNonIndexed();
  g.dispose();
  nonIdx.computeVertexNormals(); // flat fractured crystalline coal facets!
  return nonIdx;
}

export function createIrregularCoalShardGeo(seed: number): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(0.034, 1);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const n1 = Math.sin(x * 61.3 + y * 43.1 + seed * 7.1) * Math.cos(z * 57.9 - seed * 3.7);
    const n2 = Math.sin(y * 83.7 - z * 49.2 + seed * 11.3);
    const s = 0.72 + Math.abs(n1) * 0.52 + n2 * 0.18;
    // Asymmetric flattening + angular shear so every lump looks uniquely fractured!
    x *= s * (1.0 + 0.25 * Math.sin(seed * 5.3));
    y *= s * 0.68;
    z *= s * (1.0 + 0.25 * Math.cos(seed * 4.1));
    pos.setXYZ(i, x, y, z);
  }
  // IcosahedronGeometry is already non-indexed (flat facets need no toNonIndexed()).
  g.computeVertexNormals();
  return g;
}

/** A generator: each `yield` lets the async build repaint. */
