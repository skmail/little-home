import * as THREE from 'three';
import { mulberry32, smoothstep } from './noise';

export interface RavenPerch {
  /** Start of walkable straight ledge/rail segment in parent local space (feet contact y). */
  start: [number, number, number];
  /** End of walkable straight ledge/rail segment in parent local space. */
  end: [number, number, number];
  /** Initial normalized position along [start..end] (0..1). */
  initT?: number;
  /** Resting yaw looking outward from the ledge (radians, +Z = 0). */
  yaw: number;
  /** Outward unit vector in XZ pointing away from the building into open air. */
  outward: [number, number];
  /** Whether the perch is a narrow handrail (uses subtle side-step/short hops) vs wide concrete coping (full walking strut). */
  isRail?: boolean;
  name: string;
}

export interface RavenHandle {
  group: THREE.Group;
  update: (time: number, dt: number) => void;
  getState: () => {
    mode: 'perched' | 'walking' | 'flying';
    perchIndex: number;
    targetIndex: number;
    walkT: number;
    flightT: number;
  };
}

/**
 * Lofted smooth tubular silhouette along Z with smooth vertex normals (zero sharp seams or blocky collars).
 */
function buildSmoothLoft(
  stations: Array<[number, number, number, number, number]>,
  radialSegs = 16
): THREE.BufferGeometry {
  const pos: number[] = [];
  const indices: number[] = [];
  const nS = stations.length;
  const stride = radialSegs + 1;

  for (let s = 0; s < nS; s++) {
    const [z, cy, rx, ryTop, ryBot] = stations[s];
    for (let r = 0; r <= radialSegs; r++) {
      const a = (r / radialSegs) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      pos.push(ca * rx, cy + sa * (sa >= 0 ? ryTop : ryBot), z);
    }
  }

  for (let s = 0; s < nS - 1; s++) {
    for (let r = 0; r < radialSegs; r++) {
      const a = s * stride + r;
      const b = a + 1;
      const c = (s + 1) * stride + r;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  // Smooth tip caps
  const rearIdx = pos.length / 3;
  pos.push(0, stations[0][1], stations[0][0] - 0.002);
  for (let r = 0; r < radialSegs; r++) indices.push(rearIdx, r, r + 1);

  const frontIdx = pos.length / 3;
  const last = stations[nS - 1];
  pos.push(0, last[1], last[0] + 0.002);
  const lastRing = (nS - 1) * stride;
  for (let r = 0; r < radialSegs; r++) indices.push(frontIdx, lastRing + r + 1, lastRing + r);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Clean, unified, organic teardrop raven body + graceful neck curve (no separate collar cone!).
 */
function createSimpleBodyGeo(): THREE.BufferGeometry {
  const stations: Array<[number, number, number, number, number]> = [
    [-0.095, -0.006, 0.004, 0.004, 0.004],
    [-0.076, -0.002, 0.017, 0.014, 0.012],
    [-0.044, 0.004, 0.030, 0.023, 0.023],
    [-0.006, 0.009, 0.037, 0.027, 0.031],
    [0.030, 0.013, 0.036, 0.027, 0.033],
    [0.060, 0.021, 0.029, 0.023, 0.026],
    [0.082, 0.032, 0.021, 0.019, 0.019],
    [0.094, 0.040, 0.014, 0.014, 0.014],
  ];
  return buildSmoothLoft(stations, 16);
}

/**
 * Clean sleek raven head flowing smoothly out of the upper neck.
 */
function createSimpleHeadGeo(): THREE.BufferGeometry {
  const stations: Array<[number, number, number, number, number]> = [
    [-0.022, 0.004, 0.011, 0.011, 0.011],
    [-0.010, 0.012, 0.020, 0.019, 0.020],
    [0.006, 0.019, 0.022, 0.021, 0.020],
    [0.024, 0.022, 0.019, 0.018, 0.016],
    [0.039, 0.020, 0.013, 0.012, 0.011],
    [0.047, 0.018, 0.006, 0.006, 0.005],
  ];
  return buildSmoothLoft(stations, 14);
}

/**
 * Clean curved raven beak (single smooth tapered culmen).
 */
function createSimpleBeakGeo(): THREE.BufferGeometry {
  const stations: Array<[number, number, number, number, number]> = [
    [0.036, 0.018, 0.0095, 0.0095, 0.0075],
    [0.056, 0.0175, 0.0075, 0.0078, 0.0055],
    [0.076, 0.0155, 0.0048, 0.0052, 0.0032],
    [0.094, 0.0115, 0.0014, 0.0018, 0.0010],
  ];
  return buildSmoothLoft(stations, 10);
}

/**
 * Single seamless beveled diamond/wedge raven tail silhouette (1 crisp mesh, zero overlapping feather cards).
 */
function createSimpleTailGeo(): THREE.BufferGeometry {
  // Extends toward -Z from rump pivot
  const shape = new THREE.Shape();
  shape.moveTo(-0.014, 0.0);
  shape.lineTo(-0.034, -0.092);
  shape.quadraticCurveTo(0.0, -0.138, 0.034, -0.092);
  shape.lineTo(0.014, 0.0);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.004,
    bevelEnabled: true,
    bevelThickness: 0.002,
    bevelSize: 0.002,
    bevelSegments: 2,
    curveSegments: 10,
  });
  // Extrude is in XY (+Z depth); rotate so shape lies flat in XZ pointing toward -Z
  geo.rotateX(Math.PI * 0.5);
  geo.translate(0, 0.002, 0);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Single seamless sculpted swept crow/raven wing (NO wrist seam!), with smooth cambered airfoil,
 * natural curved leading edge, gently swept trailing edge, and an `aSpan` attribute (0..1)
 * for silky organic GPU wingtip curvature during flight!
 */
function createSimpleWingGeo(side: 1 | -1): THREE.BufferGeometry {
  // [spanX, archY, leadZ, trailZ, thickness]
  const stations: Array<[number, number, number, number, number]> = [
    [0.000, 0.003, 0.044, -0.052, 0.013],
    [0.038, 0.010, 0.047, -0.064, 0.011],
    [0.082, 0.013, 0.042, -0.068, 0.0085],
    [0.128, 0.011, 0.030, -0.062, 0.0065],
    [0.172, 0.006, 0.012, -0.048, 0.0046],
    [0.212, 0.002, -0.008, -0.032, 0.0030],
    [0.238, 0.004, -0.022, -0.024, 0.0014],
  ];

  const profile: Array<[number, number]> = [
    [0.0, 0.0],
    [0.26, 0.62],
    [0.68, 0.34],
    [1.0, -0.04],
    [0.62, -0.24],
    [0.24, -0.20],
  ];
  const stride = profile.length;
  const pos: number[] = [];
  const spanAttr: number[] = [];
  const indices: number[] = [];

  for (let s = 0; s < stations.length; s++) {
    const [sx, ay, leadZ, trailZ, thick] = stations[s];
    const spanT = s / (stations.length - 1);
    for (let p = 0; p < stride; p++) {
      const [tc, yf] = profile[p];
      pos.push(side * sx, ay + yf * thick, leadZ + (trailZ - leadZ) * tc);
      spanAttr.push(spanT);
    }
  }

  for (let s = 0; s < stations.length - 1; s++) {
    for (let p = 0; p < stride; p++) {
      const pNext = (p + 1) % stride;
      const a = s * stride + p;
      const b = s * stride + pNext;
      const c = (s + 1) * stride + p;
      const d = (s + 1) * stride + pNext;
      if (side === 1) indices.push(a, b, c, b, d, c);
      else indices.push(a, c, b, b, c, d);
    }
  }

  // Smooth rounded wingtip cap
  const tipRing = (stations.length - 1) * stride;
  const tipC = pos.length / 3;
  const last = stations[stations.length - 1];
  pos.push(side * (last[0] + 0.006), last[1] + 0.002, (last[2] + last[3]) * 0.5);
  spanAttr.push(1.0);
  for (let p = 0; p < stride; p++) {
    const pNext = (p + 1) % stride;
    if (side === 1) indices.push(tipC, tipRing + p, tipRing + pNext);
    else indices.push(tipC, tipRing + pNext, tipRing + p);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aSpan', new THREE.Float32BufferAttribute(spanAttr, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Simple folded-wing fairing shell hugging each flank when perched or walking
 * (cross-fades cleanly with flight wings? Even cleaner: the single wing mesh folds smoothly back along the flank!).
 */
function createSimpleLegGeo(): THREE.BufferGeometry {
  // Single clean slender leg + simple 3-toe foot resting flat at y = -0.068 (hip sits at y = 0.068!)
  const leg = new THREE.CylinderGeometry(0.0036, 0.0028, 0.066, 6);
  leg.translate(0, -0.034, 0);
  return leg;
}

/**
 * Builds a clean, minimalist sculpted 3D Raven that perches on the house,
 * struts & walks naturally along concrete ledges/railings with head-bob & alternating legs,
 * then launches into a graceful curving flight around the courtyard and lands on a different perch!
 */
export function buildHouseRaven(
  parent: THREE.Object3D,
  perches: RavenPerch[],
  track: <T extends { dispose: () => void }>(obj: T) => T,
  seed = 7331
): RavenHandle {
  const rng = mulberry32(seed);

  // Sleek obsidian-indigo raven plumage (simple, clean, subtle iridescent sheen — zero visual noise!)
  const plumageMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x161922,
      roughness: 0.44,
      metalness: 0.14,
      envMapIntensity: 0.80,
    })
  );

  // Wing material shares identical look + smooth GPU spanwise feather-tip flex in flight!
  const uWingBend = { value: 0.0 };
  const wingMat = track(plumageMat.clone());
  wingMat.onBeforeCompile = (shader) => {
    shader.uniforms.uWingBend = uWingBend;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aSpan;\nuniform float uWingBend;')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\ntransformed.y += aSpan * aSpan * uWingBend * 0.075;'
      );
  };

  const beakLegMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x1d1f24,
      roughness: 0.38,
      metalness: 0.08,
      envMapIntensity: 0.50,
    })
  );

  const eyeMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x050608,
      roughness: 0.06,
      metalness: 0.12,
      envMapIntensity: 1.8,
    })
  );

  // Root sits at exact ground/ledge contact point (y = 0 = top of parapet / rail)
  const root = new THREE.Group();
  root.name = 'houseRaven';

  const BODY_REST_Y = 0.074;
  const HEAD_REST_Z = 0.072;
  const HEAD_REST_Y = 0.029;
  const HIP_Y = 0.068;

  const bodyPivot = new THREE.Group();
  bodyPivot.position.set(0, BODY_REST_Y, 0);
  root.add(bodyPivot);

  const bodyMesh = new THREE.Mesh(track(createSimpleBodyGeo()), plumageMat);
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  bodyPivot.add(bodyMesh);

  // Smooth sleek head + curved beak + subtle dark glossy eyes
  const headPivot = new THREE.Group();
  headPivot.position.set(0, HEAD_REST_Y, HEAD_REST_Z);
  bodyPivot.add(headPivot);

  const headMesh = new THREE.Mesh(track(createSimpleHeadGeo()), plumageMat);
  headMesh.castShadow = true;
  headMesh.receiveShadow = true;
  headPivot.add(headMesh);

  const beakMesh = new THREE.Mesh(track(createSimpleBeakGeo()), beakLegMat);
  beakMesh.castShadow = true;
  headPivot.add(beakMesh);

  const eyeGeo = track(new THREE.SphereGeometry(0.0044, 8, 8));
  for (const sx of [-1, 1]) {
    const eye = new THREE.Mesh(eyeGeo, eyeMat);
    eye.position.set(sx * 0.017, 0.022, 0.023);
    headPivot.add(eye);
  }

  // Single sleek wedge tail
  const tailPivot = new THREE.Group();
  tailPivot.position.set(0, -0.003, -0.086);
  bodyPivot.add(tailPivot);

  const tailMesh = new THREE.Mesh(track(createSimpleTailGeo()), plumageMat);
  tailMesh.castShadow = true;
  tailPivot.add(tailMesh);

  // Single seamless wing per side (folds neatly along body when perched/walking, opens wide in flight!)
  const makeWing = (side: 1 | -1) => {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.028, 0.015, 0.020);
    pivot.rotation.order = 'YXZ';
    bodyPivot.add(pivot);

    const mesh = new THREE.Mesh(track(createSimpleWingGeo(side)), wingMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    pivot.add(mesh);
    return pivot;
  };
  const wingR = makeWing(1);
  const wingL = makeWing(-1);

  // Simple slender legs with flat 3-toe footpad at y = 0
  const legGeo = track(createSimpleLegGeo());
  const footGeo = track(new THREE.CylinderGeometry(0.0020, 0.0016, 0.024, 5));
  footGeo.rotateX(Math.PI * 0.5);

  const makeLeg = (side: 1 | -1) => {
    const hip = new THREE.Group();
    hip.position.set(side * 0.018, HIP_Y, -0.004);
    root.add(hip);

    const shin = new THREE.Mesh(legGeo, beakLegMat);
    shin.castShadow = true;
    hip.add(shin);

    // Simple subtle toes resting cleanly on the ledge surface
    for (const [ang, zOff, scZ] of [
      [-0.40, 0.009, 0.9],
      [0.0, 0.011, 1.0],
      [0.40, 0.009, 0.9],
      [0.0, -0.008, 0.65],
    ]) {
      const toe = new THREE.Mesh(footGeo, beakLegMat);
      toe.position.set(Math.sin(ang) * 0.006, -HIP_Y + 0.002, zOff);
      toe.rotation.y = ang;
      toe.scale.set(1, 1, scZ);
      hip.add(toe);
    }
    return hip;
  };
  const legL = makeLeg(-1);
  const legR = makeLeg(1);

  parent.add(root);

  // =========================================================================
  // NATURAL BEHAVIOR STATE MACHINE: PERCHED <-> WALKING -> FLYING -> NEW PERCH
  // =========================================================================
  type Mode = 'perched' | 'walking' | 'flying';
  let mode: Mode = 'perched';
  let currIdx = 0;
  let targetIdx = 1 % perches.length;
  let lastIdx = -1;

  let walkT = perches[0].initT ?? 0.45;
  let walkTargetT = 0.8;
  let walkPhase = 0;
  let walksRemainingOnPerch = 1; // walk at least once on the starting ledge before first flight!
  let currYaw = perches[0].yaw;
  let targetYaw = perches[0].yaw;

  let stateTimer = 0;
  let stateDuration = 2.6; // quick 2.6s sit -> starts walking along the roof ledge right away!
  let flightDuration = 5.4;
  let flightT = 0;
  let wingPhase = 0;
  let landingSettle = 0;

  // Idle head look & curiosity peck state
  let headYawCurr = 0;
  let headYawTarget = 0.28;
  let headPitchCurr = 0;
  let headPitchTarget = -0.06;
  let headRollCurr = 0;
  let headRollTarget = 0;
  let nextHeadTimer = 0.8;

  let flightCurve = new THREE.CatmullRomCurve3([new THREE.Vector3(), new THREE.Vector3(0, 1, 1)]);
  const posTmp = new THREE.Vector3();
  const tanTmp = new THREE.Vector3();
  const tanAhead = new THREE.Vector3();
  const latTmp = new THREE.Vector3();
  const upVec = new THREE.Vector3(0, 1, 0);

  const getPerchPoint = (idx: number, t: number, out: THREE.Vector3) => {
    const p = perches[idx];
    out.set(
      p.start[0] + (p.end[0] - p.start[0]) * t,
      p.start[1] + (p.end[1] - p.start[1]) * t,
      p.start[2] + (p.end[2] - p.start[2]) * t
    );
    return out;
  };

  const getPerchLength = (idx: number) => {
    const p = perches[idx];
    return Math.hypot(p.end[0] - p.start[0], p.end[1] - p.start[1], p.end[2] - p.start[2]);
  };

  const wrapAngle = (a: number) => {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  };

  const lerpAngle = (a: number, b: number, t: number) => a + wrapAngle(b - a) * t;

  const pickNextPerch = (fromIdx: number): number => {
    if (perches.length <= 1) return 0;
    const candidates: number[] = [];
    for (let i = 0; i < perches.length; i++) {
      if (i !== fromIdx && i !== lastIdx) candidates.push(i);
    }
    if (candidates.length === 0) {
      for (let i = 0; i < perches.length; i++) if (i !== fromIdx) candidates.push(i);
    }
    return candidates[Math.floor(rng() * candidates.length)];
  };

  const buildFlightArc = (fromIdx: number, fromT: number, toIdx: number, toT: number) => {
    const pA = perches[fromIdx];
    const pB = perches[toIdx];
    const start = getPerchPoint(fromIdx, fromT, new THREE.Vector3());
    const end = getPerchPoint(toIdx, toT, new THREE.Vector3());
    const outA = new THREE.Vector3(pA.outward[0], 0, pA.outward[1]).normalize();
    const outB = new THREE.Vector3(pB.outward[0], 0, pB.outward[1]).normalize();

    // Spring up & outward into open sky cleanly clear of roof parapets & ivy
    const liftA = start.clone().addScaledVector(outA, 1.15).add(new THREE.Vector3(0, 0.85, 0));
    const approachB = end.clone().addScaledVector(outB, 1.25).add(new THREE.Vector3(0, 0.68, 0));

    // Scenic island-wide world-space soaring waypoints (river, stone bridge, meadows, forest ridge, near rocket tower!)
    // Converted into parent (modernBuilding) local space so the raven explores the entire island naturally!
    parent.updateMatrixWorld(true);
    const toLocal = (wx: number, wy: number, wz: number) =>
      parent.worldToLocal(new THREE.Vector3(wx, wy, wz));

    const yJitter = (rng() - 0.5) * 0.65;
    const routes: Array<Array<[number, number, number]>> = [
      // Route A: River & stone bridge valley sweep -> rocket meadow -> northern pine canopy
      [
        [1.4, 4.5 + yJitter, 3.4],
        [4.1, 5.5 + yJitter, 2.2],
        [2.8, 6.3 + yJitter, -3.5],
        [-2.2, 6.0 + yJitter, -4.4],
      ],
      // Route B: Full island perimeter thermal loop (south wildflowers -> lower river -> east flank -> north pines -> west woods)
      [
        [-2.0, 4.8 + yJitter, 5.0],
        [2.7, 5.3 + yJitter, 4.4],
        [4.2, 6.4 + yJitter, -1.6],
        [0.1, 6.2 + yJitter, -4.6],
        [-5.4, 5.4 + yJitter, -0.8],
      ],
      // Route C: Courtyard & bridge figure-8 patrol -> upper river -> western wildflowers
      [
        [0.8, 4.7 + yJitter, 2.5],
        [3.8, 5.8 + yJitter, -0.7],
        [-0.2, 6.4 + yJitter, -2.8],
        [-5.0, 5.1 + yJitter, 3.0],
      ],
    ];

    const route = routes[Math.floor(rng() * routes.length)].slice();
    // Occasionally reverse the island loop direction for natural variety
    if (rng() < 0.45) route.reverse();

    const pts: THREE.Vector3[] = [start, liftA];
    for (const [wx, wy, wz] of route) {
      pts.push(toLocal(wx + (rng() - 0.5) * 0.6, wy, wz + (rng() - 0.5) * 0.6));
    }
    pts.push(approachB, end);

    flightCurve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
    const arcLen = flightCurve.getLength();
    // Unhurried, realistic raven cruising speed (~2.45 m/s -> ~10–15 seconds touring the island!)
    flightDuration = Math.max(9.5, Math.min(15.5, arcLen / 2.45));
  };

  /**
   * Poses the single seamless wing smoothly from tucked sleekly along flanks (`fold = 1`)
   * to full graceful soaring/flapping span (`fold = 0`).
   */
  const poseWings = (fold: number, flapAngle: number, bend: number, shrug = 0) => {
    const f = Math.max(0, Math.min(1, fold));
    const open = 1.0 - f;

    // Smoothly scale span & chord slightly more compact when folded so wing hugs the teardrop torso flush!
    const spanScale = 1.0 - f * 0.40;
    const chordScale = 1.0 - f * 0.42;
    uWingBend.value = open * bend;

    const setOne = (w: THREE.Group, side: 1 | -1) => {
      // With YXZ order: Z flaps up/down in flight, X rolls the wing blade gently vertical (-1.05 rad)
      // so the leading edge nests flush along the dorsal flank (zero dorsal hump!), and Y sweeps it back!
      const sweepY = side * (f * 1.50 + open * 0.10);
      const bankZ = side * (open * flapAngle + f * (-0.12 + shrug * 0.5));
      const rollX = f * -1.05 + open * (0.06 - flapAngle * 0.16);
      w.position.set(side * (0.028 - f * 0.008), 0.015 - f * 0.006, 0.020 - f * 0.008);
      w.rotation.set(rollX, sweepY, bankZ);
      w.scale.set(spanScale, 1.0, chordScale);
    };
    setOne(wingR, 1);
    setOne(wingL, -1);
  };

  // Initialize cleanly perched on Perch 0
  getPerchPoint(0, walkT, root.position);
  root.rotation.set(0, currYaw, 0);
  bodyPivot.rotation.set(-0.42, 0, 0);
  poseWings(1.0, 0, 0, 0);
  tailPivot.rotation.set(0.24, 0, 0);

  const update = (time: number, dtRaw: number) => {
    const dt = Math.min(0.05, Math.max(0.0, dtRaw));
    stateTimer += dt;

    if (mode === 'perched') {
      getPerchPoint(currIdx, walkT, root.position);

      if (landingSettle > 0) {
        landingSettle = Math.max(0, landingSettle - dt * 2.4);
      }
      const settle = landingSettle * landingSettle;

      const willFlyNext = walksRemainingOnPerch <= 0 && perches.length > 1;
      const timeLeft = stateDuration - stateTimer;
      const prep = willFlyNext && timeLeft < 0.55 ? smoothstep(0.55, 0.0, timeLeft) : 0;

      // Smoothly settle yaw toward resting lookout angle
      currYaw = lerpAngle(currYaw, targetYaw, 1.0 - Math.exp(-dt * 6.5));
      root.rotation.set(0, currYaw, 0);

      // Proud poised raven stance + gentle breathing + landing cushion + takeoff crouch
      const breathe = Math.sin(time * 2.5 + currIdx) * 0.0024;
      bodyPivot.position.set(0, BODY_REST_Y + breathe - settle * 0.015 - prep * 0.018, prep * 0.014);
      bodyPivot.rotation.set(-0.42 + settle * 0.18 + prep * 0.34, 0, 0);

      // Smoothly straighten legs on perch
      const legRate = 1.0 - Math.exp(-dt * 12.0);
      legL.rotation.x += (settle * 0.18 + prep * 0.22 - legL.rotation.x) * legRate;
      legR.rotation.x += (settle * 0.18 + prep * 0.22 - legR.rotation.x) * legRate;
      legL.position.y += (HIP_Y - legL.position.y) * legRate;
      legR.position.y += (HIP_Y - legR.position.y) * legRate;

      // Curious corvid head turns & subtle head tilt
      nextHeadTimer -= dt;
      if (nextHeadTimer <= 0) {
        nextHeadTimer = 0.75 + rng() * 1.5;
        headYawTarget = (rng() - 0.5) * 1.35;
        headPitchTarget = -0.14 + rng() * 0.38;
        headRollTarget = rng() < 0.42 ? (rng() - 0.5) * 0.42 : 0;
      }
      const headRate = 1.0 - Math.exp(-dt * 10.5);
      headYawCurr += ((prep > 0.05 ? 0 : headYawTarget) - headYawCurr) * headRate;
      headPitchCurr += ((prep > 0.05 ? -0.10 : headPitchTarget) - headPitchCurr) * headRate;
      headRollCurr += ((prep > 0.05 ? 0 : headRollTarget) - headRollCurr) * headRate;
      headPivot.position.set(0, HEAD_REST_Y, HEAD_REST_Z);
      headPivot.rotation.set(0.38 + headPitchCurr - prep * 0.28, headYawCurr, headRollCurr);

      // Occasional tiny wing shrug; open smoothly on takeoff crouch
      const shrug = Math.pow(Math.max(0, Math.sin(time * 0.75 + currIdx * 2.1)), 18) * 0.10;
      const wingFold = Math.max(0, 1.0 - prep * 0.65 - settle * 0.30);
      poseWings(wingFold, prep * 0.44 + settle * 0.14, prep * -0.35, shrug);

      const tailScaleX = 1.0 + settle * 0.25 + prep * 0.28;
      tailPivot.scale.set(tailScaleX, 1, 1);
      tailPivot.rotation.set(0.24 - Math.sin(time * 1.9) * 0.025 - settle * 0.18, 0, 0);

      // Decide next action: strut/walk along the ledge OR fly to a new perch!
      if (stateTimer >= stateDuration) {
        if (walksRemainingOnPerch > 0 && getPerchLength(currIdx) > 0.28) {
          // Pick a different point along this ledge at least 0.28 normalized distance away
          walkTargetT = walkT > 0.5 ? 0.12 + rng() * 0.26 : 0.62 + rng() * 0.26;
          walksRemainingOnPerch--;
          mode = 'walking';
          stateTimer = 0;
        } else if (perches.length > 1) {
          lastIdx = currIdx;
          targetIdx = pickNextPerch(currIdx);
          const nextT = 0.22 + rng() * 0.56;
          buildFlightArc(currIdx, walkT, targetIdx, nextT);
          walkTargetT = nextT;
          mode = 'flying';
          stateTimer = 0;
          flightT = 0;
          wingPhase = 0;
        } else {
          stateTimer = 0;
        }
      }
    } else if (mode === 'walking') {
      // =====================================================================
      // WALKING / STRUTTING ALONG LEDGE: alternating legs + swagger + head-bob!
      // =====================================================================
      const p = perches[currIdx];
      const ledgeLen = Math.max(0.1, getPerchLength(currIdx));
      const dirSign = walkTargetT >= walkT ? 1 : -1;
      const dx = (p.end[0] - p.start[0]) * dirSign;
      const dz = (p.end[2] - p.start[2]) * dirSign;
      const moveYaw = Math.atan2(dx, dz);

      // Smoothly turn along the ledge before striding at full speed
      const yawErr = Math.abs(wrapAngle(moveYaw - currYaw));
      currYaw = lerpAngle(currYaw, moveYaw, 1.0 - Math.exp(-dt * 9.5));
      root.rotation.set(0, currYaw, 0);

      const walkSpeed = p.isRail ? 0.18 : 0.24; // meters/sec along ledge
      const turnGate = smoothstep(0.95, 0.20, yawErr);
      const stepDist = walkSpeed * turnGate * dt;
      const remainDist = Math.abs(walkTargetT - walkT) * ledgeLen;
      const moveDist = Math.min(remainDist, stepDist);
      walkT += (dirSign * moveDist) / ledgeLen;
      getPerchPoint(currIdx, walkT, root.position);

      // Distance-locked stride phase -> ZERO foot sliding!
      const strideLen = p.isRail ? 0.068 : 0.082;
      walkPhase += (moveDist / strideLen) * Math.PI;

      const gait = smoothstep(0.0, 0.04, remainDist) * turnGate;
      const sPhase = Math.sin(walkPhase);
      const cPhase = Math.cos(walkPhase);

      if (p.isRail) {
        // Playful little double-foot hops along a narrow steel handrail!
        const hop = Math.abs(sPhase) * gait;
        root.position.y += hop * 0.022;
        bodyPivot.position.set(0, BODY_REST_Y + hop * 0.006, 0);
        bodyPivot.rotation.set(-0.40 + hop * 0.14, 0, cPhase * 0.04 * gait);
        legL.rotation.x = -hop * 0.28;
        legR.rotation.x = -hop * 0.28;
        legL.position.y = HIP_Y;
        legR.position.y = HIP_Y;
        headPivot.position.set(0, HEAD_REST_Y, HEAD_REST_Z + hop * 0.008);
        headPivot.rotation.set(0.36 - hop * 0.08, cPhase * 0.08 * gait, 0);
        poseWings(1.0 - hop * 0.14, hop * 0.18, 0, 0);
      } else {
        // Confident corvid strutting walk along the concrete roof coping!
        legL.rotation.x = sPhase * 0.44 * gait;
        legR.rotation.x = -sPhase * 0.44 * gait;
        // Lift the swinging foot slightly off the concrete while the stance foot stays planted
        legL.position.y = HIP_Y + Math.max(0, cPhase) * 0.013 * gait;
        legR.position.y = HIP_Y + Math.max(0, -cPhase) * 0.013 * gait;

        // Subtle side-to-side swagger roll + step bounce + iconic forward-back raven head-bob!
        const bounce = Math.abs(sPhase) * gait;
        bodyPivot.position.set(0, BODY_REST_Y + bounce * 0.007, 0);
        bodyPivot.rotation.set(-0.34 + bounce * 0.05, 0, sPhase * 0.065 * gait);

        const headBob = Math.sin(walkPhase * 2.0 - 0.55) * gait;
        headPivot.position.set(0, HEAD_REST_Y, HEAD_REST_Z + headBob * 0.012);
        headPivot.rotation.set(0.30 + headBob * 0.09, Math.sin(walkPhase * 0.5) * 0.16 * gait, -sPhase * 0.04 * gait);

        poseWings(1.0, 0, 0, bounce * 0.04);
      }

      tailPivot.scale.set(1.0, 1, 1);
      tailPivot.rotation.set(0.22 - Math.abs(sPhase) * 0.06 * gait, 0, -sPhase * 0.05 * gait);

      // Reached target spot on ledge -> pause, look out over the valley!
      if (remainDist <= 0.006) {
        walkT = walkTargetT;
        mode = 'perched';
        stateTimer = 0;
        stateDuration = walksRemainingOnPerch > 0 ? 1.8 + rng() * 1.8 : 2.6 + rng() * 2.4;
        targetYaw = p.yaw + (rng() - 0.5) * 0.65;
      }
    } else {
      // =====================================================================
      // FLIGHT MODE: Takeoff -> Rhythmic wingbeats & glides -> Braking flare -> Land on NEW perch!
      // =====================================================================
      flightT = Math.min(1.0, stateTimer / flightDuration);

      const u =
        flightT < 0.15
          ? (flightT / 0.15) * (flightT / 0.15) * 0.11
          : flightT > 0.82
            ? 0.86 + (1.0 - Math.pow(1.0 - (flightT - 0.82) / 0.18, 2.0)) * 0.14
            : 0.11 + ((flightT - 0.15) / 0.67) * 0.75;

      flightCurve.getPointAt(Math.min(0.9999, Math.max(0.0001, u)), posTmp);
      flightCurve.getTangentAt(Math.min(0.9999, Math.max(0.0001, u)), tanTmp);
      flightCurve.getTangentAt(Math.min(0.9999, u + 0.025), tanAhead);

      root.position.copy(posTmp);

      const horizLen = Math.hypot(tanTmp.x, tanTmp.z) || 1e-4;
      const flightYaw = Math.atan2(tanTmp.x, tanTmp.z);
      const flightPitch = -Math.atan2(tanTmp.y, horizLen);

      latTmp.crossVectors(upVec, tanTmp).normalize();
      const lateralTurn = tanAhead.dot(latTmp);
      const bankRoll = Math.max(-0.65, Math.min(0.65, -lateralTurn * 4.0));

      const flare = smoothstep(0.78, 0.98, flightT);
      const targetPerch = perches[targetIdx];
      const blendedYaw = lerpAngle(flightYaw, targetPerch.yaw, smoothstep(0.86, 1.0, flightT));

      root.rotation.order = 'YXZ';
      root.rotation.set(
        flightPitch * (1.0 - flare) + -0.32 * flare,
        blendedYaw,
        bankRoll * (1.0 - flare)
      );

      // Natural raven flap-then-glide rhythm across the island: vigorous takeoff climb, alternating
      // rhythmic deep wingbeats and graceful soaring glides over the valley, then strong braking strokes on flare!
      const cruiseMask = smoothstep(0.14, 0.24, flightT) * (1.0 - smoothstep(0.80, 0.88, flightT));
      const glideWave = smoothstep(0.05, 0.45, Math.sin(flightT * Math.PI * 6.0 - 0.7));
      const isGlide = cruiseMask * glideWave;
      const flapFreq = 3.2 + (1.0 - isGlide) * 1.1 + flare * 1.5;
      wingPhase += dt * flapFreq * Math.PI * 2;

      const flapAmp = (1.0 - isGlide) * (0.64 + flare * 0.14);
      const dihedral = 0.14 * isGlide;
      const flapAngle = Math.sin(wingPhase) * flapAmp + dihedral;
      // Smooth elastic tip-bend lagging the downstroke/upstroke (zero hard joint crease!)
      const tipBend = Math.sin(wingPhase - 0.75) * flapAmp * 1.35 + 0.22 * isGlide;

      const unfold = smoothstep(0.0, 0.08, flightT);
      poseWings(1.0 - unfold, flapAngle, tipBend, 0);

      // Subtle lift bob opposite to downstroke
      const liftBob = -Math.sin(wingPhase) * 0.014 * (1.0 - isGlide);
      bodyPivot.position.set(0, BODY_REST_Y + liftBob, 0);
      bodyPivot.rotation.set(-0.08 - flare * 0.30, 0, 0);

      headPivot.position.set(0, HEAD_REST_Y, HEAD_REST_Z);
      headPivot.rotation.set(0.08 + flare * 0.26, -bankRoll * 0.25, -bankRoll * 0.32);

      // Tail fans smoothly wider during glides & landing brake
      tailPivot.scale.set(1.18 + isGlide * 0.20 + flare * 0.42, 1, 1);
      tailPivot.rotation.set(0.06 + flare * 0.30, 0, 0);

      // Legs tuck cleanly back under the belly during flight, then reach down to grab the new ledge during flare!
      const tuck = smoothstep(0.05, 0.16, flightT) * (1.0 - smoothstep(0.80, 0.96, flightT));
      const legAng = tuck * -1.45 + flare * 0.30;
      legL.rotation.x = legAng;
      legR.rotation.x = legAng;
      legL.position.y = HIP_Y + tuck * 0.014;
      legR.position.y = HIP_Y + tuck * 0.014;

      // Touchdown on new perch!
      if (flightT >= 1.0) {
        currIdx = targetIdx;
        walkT = walkTargetT;
        mode = 'perched';
        stateTimer = 0;
        stateDuration = 2.2 + rng() * 2.2;
        walksRemainingOnPerch = 1 + (rng() < 0.55 ? 1 : 0); // walk 1-2 stretches on every new perch!
        currYaw = targetPerch.yaw;
        targetYaw = targetPerch.yaw;
        landingSettle = 1.0;
        root.rotation.order = 'XYZ';
        getPerchPoint(currIdx, walkT, root.position);
        root.rotation.set(0, currYaw, 0);
      }
    }
  };

  return {
    group: root,
    update,
    getState: () => ({
      mode,
      perchIndex: currIdx,
      targetIndex: targetIdx,
      walkT,
      flightT,
    }),
  };
}
