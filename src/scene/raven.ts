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
  // CALM, SILKY-SMOOTH STATE MACHINE WITH UNIFIED DAMPED POSE INTEGRATOR
  //   - Sits calmly ~14–18s per perch (with 1 relaxed ledge stroll in between)
  //   - Soars gracefully across the whole island (~13–17s) with slow deep wingbeats & long glides
  //   - ZERO instant angle/fold/scale snaps across ANY state transition!
  // =========================================================================
  type Mode = 'perched' | 'walking' | 'flying';
  let mode: Mode = 'perched';
  let currIdx = 0;
  let targetIdx = 1 % perches.length;
  let lastIdx = -1;

  let walkT = perches[0].initT ?? 0.44;
  let walkTargetT = 0.78;
  let walkPhase = 0;
  let walksRemainingOnPerch = 1;
  let nextFlightPrepared = false;
  let takeoffYaw = perches[0].yaw;

  let stateTimer = 0;
  let stateDuration = 5.5; // sit peacefully 5.5s -> calm ~3.5s stroll -> sit ~6s -> fly (~15s total on house!)
  let flightDuration = 14.5;
  let flightT = 0;
  let wingPhase = 0;
  let landingSettle = 0;

  // Calm watchful head gaze targets
  let gazeYawTarget = 0.22;
  let gazePitchTarget = -0.05;
  let gazeRollTarget = 0;
  let nextHeadTimer = 2.6;
  let restYaw = perches[0].yaw;

  let flightCurve = new THREE.CatmullRomCurve3([new THREE.Vector3(), new THREE.Vector3(0, 1, 1)]);
  const posTmp = new THREE.Vector3();
  const tanTmp = new THREE.Vector3();
  const tanAhead = new THREE.Vector3();
  const latTmp = new THREE.Vector3();
  const upVec = new THREE.Vector3(0, 1, 0);

  // Continuously-damped pose state (single source of truth -> ZERO transition snaps!)
  const pose = {
    rootPitch: 0,
    rootYaw: perches[0].yaw,
    rootRoll: 0,
    bodyY: BODY_REST_Y,
    bodyZ: 0,
    bodyPitch: -0.42,
    bodyRoll: 0,
    headZ: HEAD_REST_Z,
    headPitch: 0.36,
    headYaw: 0,
    headRoll: 0,
    wingFold: 1.0,
    flapAngle: 0,
    tipBend: 0,
    shrug: 0,
    tailPitch: 0.24,
    tailRoll: 0,
    tailScaleX: 1.0,
    legLPitch: 0,
    legRPitch: 0,
    legLY: HIP_Y,
    legRY: HIP_Y,
  };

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

  const damp = (curr: number, target: number, rate: number, dt: number) =>
    curr + (target - curr) * (1.0 - Math.exp(-dt * rate));

  const dampAngle = (curr: number, target: number, rate: number, dt: number) =>
    curr + wrapAngle(target - curr) * (1.0 - Math.exp(-dt * rate));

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

    // Gentle upward spring outward into open sky cleanly clear of roof parapets & ivy
    const liftA = start.clone().addScaledVector(outA, 1.25).add(new THREE.Vector3(0, 0.90, 0));
    const approachB = end.clone().addScaledVector(outB, 1.35).add(new THREE.Vector3(0, 0.72, 0));

    parent.updateMatrixWorld(true);
    const toLocal = (wx: number, wy: number, wz: number) =>
      parent.worldToLocal(new THREE.Vector3(wx, wy, wz));

    const yJitter = (rng() - 0.5) * 0.60;
    const routes: Array<Array<[number, number, number]>> = [
      // Route A: River & stone bridge valley sweep -> rocket meadow -> northern pine canopy
      [
        [1.4, 4.6 + yJitter, 3.5],
        [4.1, 5.6 + yJitter, 2.2],
        [2.8, 6.4 + yJitter, -3.5],
        [-2.2, 6.1 + yJitter, -4.4],
      ],
      // Route B: Full island perimeter thermal loop
      [
        [-2.0, 4.9 + yJitter, 5.0],
        [2.7, 5.4 + yJitter, 4.4],
        [4.2, 6.5 + yJitter, -1.6],
        [0.1, 6.3 + yJitter, -4.6],
        [-5.4, 5.5 + yJitter, -0.8],
      ],
      // Route C: Courtyard & bridge figure-8 patrol -> upper river -> western wildflowers
      [
        [0.8, 4.8 + yJitter, 2.5],
        [3.8, 5.9 + yJitter, -0.7],
        [-0.2, 6.5 + yJitter, -2.8],
        [-5.0, 5.2 + yJitter, 3.0],
      ],
    ];

    const route = routes[Math.floor(rng() * routes.length)].slice();
    if (rng() < 0.45) route.reverse();

    const pts: THREE.Vector3[] = [start, liftA];
    for (const [wx, wy, wz] of route) {
      pts.push(toLocal(wx + (rng() - 0.5) * 0.5, wy, wz + (rng() - 0.5) * 0.5));
    }
    pts.push(approachB, end);

    flightCurve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
    const arcLen = flightCurve.getLength();
    // Stately, unhurried raven soaring speed (~1.90 m/s -> ~12–18 seconds touring the island!)
    flightDuration = Math.max(12.0, Math.min(18.0, arcLen / 1.90));
    flightCurve.getTangentAt(0.01, tanTmp);
    takeoffYaw = Math.atan2(tanTmp.x, tanTmp.z);
  };

  /**
   * Applies the continuously-smoothed wing parameters to left & right wings.
   */
  const applyWings = (fold: number, flapAngle: number, bend: number, shrug: number) => {
    const f = Math.max(0, Math.min(1, fold));
    const open = 1.0 - f;

    const spanScale = 1.0 - f * 0.40;
    const chordScale = 1.0 - f * 0.42;
    uWingBend.value = open * bend;

    const setOne = (w: THREE.Group, side: 1 | -1) => {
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

  // Initialize cleanly perched on Perch 0 with permanent 'YXZ' Euler order (never flipped!)
  root.rotation.order = 'YXZ';
  getPerchPoint(0, walkT, root.position);
  root.rotation.set(0, pose.rootYaw, 0);
  bodyPivot.rotation.set(pose.bodyPitch, 0, 0);
  headPivot.position.set(0, HEAD_REST_Y, pose.headZ);
  headPivot.rotation.set(pose.headPitch, 0, 0);
  applyWings(1.0, 0, 0, 0);
  tailPivot.rotation.set(pose.tailPitch, 0, 0);

  const update = (time: number, dtRaw: number) => {
    const dt = Math.min(0.05, Math.max(0.0, dtRaw));
    stateTimer += dt;

    // Target pose computed by the active mode, then smoothly integrated into `pose` below
    let tRootPitch = 0;
    let tRootYaw = restYaw;
    let tRootRoll = 0;
    let tBodyY = BODY_REST_Y;
    let tBodyZ = 0;
    let tBodyPitch = -0.42;
    let tBodyRoll = 0;
    let tHeadZ = HEAD_REST_Z;
    let tHeadPitch = 0.36;
    let tHeadYaw = 0;
    let tHeadRoll = 0;
    let tWingFold = 1.0;
    let tFlapAngle = 0;
    let tTipBend = 0;
    let tShrug = 0;
    let tTailPitch = 0.24;
    let tTailRoll = 0;
    let tTailScaleX = 1.0;
    let tLegLPitch = 0;
    let tLegRPitch = 0;
    let tLegLY = HIP_Y;
    let tLegRY = HIP_Y;

    let yawRate = 3.8;
    let wingRate = 6.0;
    let bodyRate = 6.5;
    let headRate = 4.2;

    if (mode === 'perched') {
      getPerchPoint(currIdx, walkT, root.position);

      if (landingSettle > 0) {
        landingSettle = Math.max(0, landingSettle - dt * 1.45);
      }
      const settle = landingSettle * landingSettle;

      const willFlyNext = walksRemainingOnPerch <= 0 && perches.length > 1;
      const timeLeft = stateDuration - stateTimer;

      // Pre-compute the upcoming island flight curve 1.3s early so the raven calmly turns toward takeoff!
      if (willFlyNext && timeLeft < 1.35 && !nextFlightPrepared) {
        nextFlightPrepared = true;
        lastIdx = currIdx;
        targetIdx = pickNextPerch(currIdx);
        walkTargetT = 0.22 + rng() * 0.56;
        buildFlightArc(currIdx, walkT, targetIdx, walkTargetT);
      }

      const prep = willFlyNext && timeLeft < 1.15 ? smoothstep(1.15, 0.0, timeLeft) : 0;

      // Calm breathing & poised silhouette
      const breathe = Math.sin(time * 2.1 + currIdx) * 0.0022;
      tRootYaw = prep > 0.01 ? takeoffYaw : restYaw;
      yawRate = prep > 0.01 ? 4.5 : 3.2;

      tBodyY = BODY_REST_Y + breathe - settle * 0.014 - prep * 0.018;
      tBodyZ = prep * 0.014;
      tBodyPitch = -0.42 + settle * 0.16 + prep * 0.30;

      tLegLPitch = settle * 0.16 + prep * 0.20;
      tLegRPitch = settle * 0.16 + prep * 0.20;

      // Calm, unhurried raven sentinel gazes (holds 2.4–5.6 seconds between gentle turns!)
      nextHeadTimer -= dt;
      if (nextHeadTimer <= 0) {
        nextHeadTimer = 2.4 + rng() * 3.2;
        gazeYawTarget = (rng() - 0.5) * 1.05;
        gazePitchTarget = -0.10 + rng() * 0.28;
        gazeRollTarget = rng() < 0.35 ? (rng() - 0.5) * 0.34 : 0;
      }
      tHeadYaw = prep > 0.05 ? 0 : gazeYawTarget;
      tHeadPitch = 0.36 + (prep > 0.05 ? -0.10 : gazePitchTarget) - prep * 0.24;
      tHeadRoll = prep > 0.05 ? 0 : gazeRollTarget;

      // Smooth wing fold after landing; smooth wing spread on takeoff anticipation!
      tShrug = Math.pow(Math.max(0, Math.sin(time * 0.45 + currIdx * 2.1)), 22) * 0.08;
      tWingFold = Math.max(0.08, 1.0 - prep * 0.88 - settle * 0.12);
      tFlapAngle = prep * 0.48 + settle * 0.08;
      tTipBend = prep * -0.25;
      wingRate = prep > 0.05 ? 7.0 : 4.2;

      tTailScaleX = 1.0 + settle * 0.20 + prep * 0.24;
      tTailPitch = 0.24 - Math.sin(time * 1.4) * 0.020 - settle * 0.14;

      if (stateTimer >= stateDuration) {
        if (walksRemainingOnPerch > 0 && getPerchLength(currIdx) > 0.28) {
          walkTargetT = walkT > 0.5 ? 0.14 + rng() * 0.24 : 0.62 + rng() * 0.24;
          walksRemainingOnPerch--;
          mode = 'walking';
          stateTimer = 0;
        } else if (perches.length > 1) {
          if (!nextFlightPrepared) {
            lastIdx = currIdx;
            targetIdx = pickNextPerch(currIdx);
            walkTargetT = 0.22 + rng() * 0.56;
            buildFlightArc(currIdx, walkT, targetIdx, walkTargetT);
          }
          nextFlightPrepared = false;
          mode = 'flying';
          stateTimer = 0;
          flightT = 0;
          // Start right near the peak of the opening downstroke so wings continue smoothly without reversal!
          wingPhase = Math.PI * 0.35;
        } else {
          stateTimer = 0;
        }
      }
    } else if (mode === 'walking') {
      // =====================================================================
      // CALM, DELIBERATE LEDGE WALK: zero sliding, gentle swagger & head-bob!
      // =====================================================================
      const p = perches[currIdx];
      const ledgeLen = Math.max(0.1, getPerchLength(currIdx));
      const dirSign = walkTargetT >= walkT ? 1 : -1;
      const dx = (p.end[0] - p.start[0]) * dirSign;
      const dz = (p.end[2] - p.start[2]) * dirSign;
      const moveYaw = Math.atan2(dx, dz);

      tRootYaw = moveYaw;
      yawRate = 4.8;

      const yawErr = Math.abs(wrapAngle(moveYaw - pose.rootYaw));
      const walkSpeed = p.isRail ? 0.14 : 0.17;
      const turnGate = smoothstep(0.85, 0.18, yawErr);
      const remainDist = Math.abs(walkTargetT - walkT) * ledgeLen;
      const easeStop = smoothstep(0.0, 0.08, remainDist);
      const stepDist = walkSpeed * turnGate * (0.35 + 0.65 * easeStop) * dt;
      const moveDist = Math.min(remainDist, stepDist);
      walkT += (dirSign * moveDist) / ledgeLen;
      getPerchPoint(currIdx, walkT, root.position);

      const strideLen = p.isRail ? 0.068 : 0.084;
      walkPhase += (moveDist / strideLen) * Math.PI;

      const gait = easeStop * turnGate;
      const sPhase = Math.sin(walkPhase);
      const cPhase = Math.cos(walkPhase);

      if (p.isRail) {
        const hop = Math.abs(sPhase) * gait;
        root.position.y += hop * 0.018;
        tBodyY = BODY_REST_Y + hop * 0.005;
        tBodyPitch = -0.40 + hop * 0.12;
        tBodyRoll = cPhase * 0.035 * gait;
        tLegLPitch = -hop * 0.24;
        tLegRPitch = -hop * 0.24;
        tHeadZ = HEAD_REST_Z + hop * 0.006;
        tHeadPitch = 0.35 - hop * 0.07;
        tHeadYaw = cPhase * 0.06 * gait;
        tWingFold = 1.0 - hop * 0.10;
        tFlapAngle = hop * 0.14;
      } else {
        tLegLPitch = sPhase * 0.38 * gait;
        tLegRPitch = -sPhase * 0.38 * gait;
        tLegLY = HIP_Y + Math.max(0, cPhase) * 0.012 * gait;
        tLegRY = HIP_Y + Math.max(0, -cPhase) * 0.012 * gait;

        const bounce = Math.abs(sPhase) * gait;
        tBodyY = BODY_REST_Y + bounce * 0.006;
        tBodyPitch = -0.36 + bounce * 0.04;
        tBodyRoll = sPhase * 0.055 * gait;

        const headBob = Math.sin(walkPhase * 2.0 - 0.55) * gait;
        tHeadZ = HEAD_REST_Z + headBob * 0.010;
        tHeadPitch = 0.32 + headBob * 0.075;
        tHeadYaw = Math.sin(walkPhase * 0.5) * 0.12 * gait;
        tHeadRoll = -sPhase * 0.035 * gait;
        tShrug = bounce * 0.03;
      }

      tTailPitch = 0.22 - Math.abs(sPhase) * 0.05 * gait;
      tTailRoll = -sPhase * 0.04 * gait;
      bodyRate = 8.5;
      headRate = 7.5;

      if (remainDist <= 0.006) {
        walkT = walkTargetT;
        mode = 'perched';
        stateTimer = 0;
        // Rest calmly for another 6–9 seconds before launching on the next island flight!
        stateDuration = walksRemainingOnPerch > 0 ? 4.5 + rng() * 2.5 : 6.5 + rng() * 3.0;
        restYaw = p.yaw + (rng() - 0.5) * 0.50;
      }
    } else {
      // =====================================================================
      // STATELY ISLAND FLIGHT: Smooth C∞ speed curve, slow deep wingbeats, long glides!
      // =====================================================================
      flightT = Math.min(1.0, stateTimer / flightDuration);

      // C∞ smooth ease-in-out progress along spline (ZERO speed kinks!)
      const u = flightT * 0.62 + (0.5 - 0.5 * Math.cos(Math.PI * flightT)) * 0.38;

      flightCurve.getPointAt(Math.min(0.9999, Math.max(0.0001, u)), posTmp);
      flightCurve.getTangentAt(Math.min(0.9999, Math.max(0.0001, u)), tanTmp);
      flightCurve.getTangentAt(Math.min(0.9999, u + 0.03), tanAhead);

      root.position.copy(posTmp);

      const horizLen = Math.hypot(tanTmp.x, tanTmp.z) || 1e-4;
      const flightYaw = Math.atan2(tanTmp.x, tanTmp.z);
      const flightPitch = -Math.atan2(tanTmp.y, horizLen);

      latTmp.crossVectors(upVec, tanTmp).normalize();
      const lateralTurn = tanAhead.dot(latTmp);
      const bankRoll = Math.max(-0.58, Math.min(0.58, -lateralTurn * 3.4));

      const flare = smoothstep(0.80, 0.99, flightT);
      const targetPerch = perches[targetIdx];

      tRootPitch = flightPitch * (1.0 - flare) + -0.30 * flare;
      tRootYaw =
        flightT > 0.87
          ? flightYaw + wrapAngle(targetPerch.yaw - flightYaw) * smoothstep(0.87, 1.0, flightT)
          : flightYaw;
      tRootRoll = bankRoll * (1.0 - flare);
      yawRate = 7.0;

      // Calm, stately raven wingbeat rhythm (~2.2–2.8 Hz) with long graceful glides across the island!
      const cruiseMask = smoothstep(0.14, 0.24, flightT) * (1.0 - smoothstep(0.80, 0.88, flightT));
      const glideWave = smoothstep(-0.08, 0.42, Math.sin(flightT * Math.PI * 5.0 - 0.8));
      const isGlide = cruiseMask * glideWave;
      const flapFreq = 2.25 + (1.0 - isGlide) * 0.55 + flare * 0.95;
      wingPhase += dt * flapFreq * Math.PI * 2;

      const flapAmp = (1.0 - isGlide) * (0.60 + flare * 0.14);
      const dihedral = 0.15 * isGlide;
      tWingFold = 0.0;
      tFlapAngle = Math.sin(wingPhase) * flapAmp + dihedral;
      tTipBend = Math.sin(wingPhase - 0.72) * flapAmp * 1.25 + 0.22 * isGlide;
      wingRate = 12.0; // crisp wingstroke responsiveness while still smooth on takeoff!

      const liftBob = -Math.sin(wingPhase) * 0.012 * (1.0 - isGlide);
      tBodyY = BODY_REST_Y + liftBob;
      tBodyPitch = -0.08 - flare * 0.30;
      bodyRate = 7.5;

      tHeadPitch = 0.08 + flare * 0.26;
      tHeadYaw = -pose.rootRoll * 0.22;
      tHeadRoll = -pose.rootRoll * 0.30;
      headRate = 6.0;

      tTailScaleX = 1.18 + isGlide * 0.18 + flare * 0.38;
      tTailPitch = 0.06 + flare * 0.28;

      const tuck = smoothstep(0.06, 0.18, flightT) * (1.0 - smoothstep(0.82, 0.96, flightT));
      const legAng = tuck * -1.42 + flare * 0.28;
      tLegLPitch = legAng;
      tLegRPitch = legAng;
      tLegLY = HIP_Y + tuck * 0.014;
      tLegRY = HIP_Y + tuck * 0.014;

      if (flightT >= 1.0) {
        currIdx = targetIdx;
        walkT = walkTargetT;
        mode = 'perched';
        stateTimer = 0;
        // Rest calmly ~5.5–8s -> stroll ~3.5s -> rest ~6.5–9s (~15–19s total between flights!)
        stateDuration = 5.5 + rng() * 2.5;
        walksRemainingOnPerch = 1;
        restYaw = targetPerch.yaw;
        landingSettle = 1.0;
      }
    }

    // =======================================================================
    // UNIFIED SMOOTH POSE INTEGRATION (GUARANTEES ZERO JITTER & ZERO SNAPS!)
    // =======================================================================
    pose.rootPitch = damp(pose.rootPitch, tRootPitch, 5.5, dt);
    pose.rootYaw = dampAngle(pose.rootYaw, tRootYaw, yawRate, dt);
    pose.rootRoll = damp(pose.rootRoll, tRootRoll, 5.2, dt);

    pose.bodyY = damp(pose.bodyY, tBodyY, bodyRate, dt);
    pose.bodyZ = damp(pose.bodyZ, tBodyZ, bodyRate, dt);
    pose.bodyPitch = damp(pose.bodyPitch, tBodyPitch, bodyRate, dt);
    pose.bodyRoll = damp(pose.bodyRoll, tBodyRoll, bodyRate, dt);

    pose.headZ = damp(pose.headZ, tHeadZ, headRate, dt);
    pose.headPitch = damp(pose.headPitch, tHeadPitch, headRate, dt);
    pose.headYaw = damp(pose.headYaw, tHeadYaw, headRate, dt);
    pose.headRoll = damp(pose.headRoll, tHeadRoll, headRate, dt);

    pose.wingFold = damp(pose.wingFold, tWingFold, wingRate, dt);
    pose.flapAngle = damp(pose.flapAngle, tFlapAngle, wingRate + 3.0, dt);
    pose.tipBend = damp(pose.tipBend, tTipBend, wingRate + 2.0, dt);
    pose.shrug = damp(pose.shrug, tShrug, 6.0, dt);

    pose.tailPitch = damp(pose.tailPitch, tTailPitch, 6.5, dt);
    pose.tailRoll = damp(pose.tailRoll, tTailRoll, 6.5, dt);
    pose.tailScaleX = damp(pose.tailScaleX, tTailScaleX, 5.5, dt);

    pose.legLPitch = damp(pose.legLPitch, tLegLPitch, 11.0, dt);
    pose.legRPitch = damp(pose.legRPitch, tLegRPitch, 11.0, dt);
    pose.legLY = damp(pose.legLY, tLegLY, 11.0, dt);
    pose.legRY = damp(pose.legRY, tLegRY, 11.0, dt);

    // Commit smoothed pose to hierarchy
    root.rotation.set(pose.rootPitch, pose.rootYaw, pose.rootRoll);
    bodyPivot.position.set(0, pose.bodyY, pose.bodyZ);
    bodyPivot.rotation.set(pose.bodyPitch, 0, pose.bodyRoll);
    headPivot.position.set(0, HEAD_REST_Y, pose.headZ);
    headPivot.rotation.set(pose.headPitch, pose.headYaw, pose.headRoll);
    applyWings(pose.wingFold, pose.flapAngle, pose.tipBend, pose.shrug);
    tailPivot.scale.set(pose.tailScaleX, 1, 1);
    tailPivot.rotation.set(pose.tailPitch, 0, pose.tailRoll);
    legL.rotation.x = pose.legLPitch;
    legR.rotation.x = pose.legRPitch;
    legL.position.y = pose.legLY;
    legR.position.y = pose.legRY;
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
