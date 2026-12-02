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
 * Clean, unified, serious Corvus corax teardrop torso + thick powerful neck (sleek diagonal profile).
 */
function createSimpleBodyGeo(): THREE.BufferGeometry {
  const stations: Array<[number, number, number, number, number]> = [
    [-0.105, -0.008, 0.004, 0.004, 0.004],
    [-0.084, -0.003, 0.017, 0.014, 0.012],
    [-0.050, 0.003, 0.030, 0.023, 0.022],
    [-0.008, 0.008, 0.036, 0.026, 0.029],
    [0.032, 0.012, 0.035, 0.026, 0.030],
    [0.064, 0.018, 0.028, 0.022, 0.024],
    [0.088, 0.025, 0.020, 0.017, 0.018],
    [0.102, 0.029, 0.013, 0.012, 0.012],
  ];
  return buildSmoothLoft(stations, 16);
}

/**
 * Sleek, serious flatter-crowned raven skull flowing seamlessly from the neck (not a round cartoon ball!).
 */
function createSimpleHeadGeo(): THREE.BufferGeometry {
  const stations: Array<[number, number, number, number, number]> = [
    [-0.024, 0.002, 0.012, 0.011, 0.012],
    [-0.010, 0.009, 0.019, 0.017, 0.018],
    [0.008, 0.015, 0.020, 0.017, 0.017],
    [0.026, 0.016, 0.017, 0.015, 0.014],
    [0.042, 0.014, 0.012, 0.011, 0.010],
    [0.050, 0.012, 0.006, 0.006, 0.005],
  ];
  return buildSmoothLoft(stations, 14);
}

/**
 * Heavy, commanding, gently arched Corvus corax bill (deep base, subtle hooked tip).
 */
function createSimpleBeakGeo(): THREE.BufferGeometry {
  const stations: Array<[number, number, number, number, number]> = [
    [0.036, 0.012, 0.0105, 0.0108, 0.0080],
    [0.058, 0.0115, 0.0082, 0.0088, 0.0060],
    [0.080, 0.0095, 0.0054, 0.0058, 0.0035],
    [0.098, 0.0052, 0.0022, 0.0026, 0.0014],
    [0.106, 0.0020, 0.0008, 0.0010, 0.0006],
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
 * Compact, realistic angled raven leg (no tall cartoon stilts!).
 * Hip sits at y = 0.046; ankle bends slightly back and tarsus reaches cleanly down to y = 0.
 */
function createSimpleLegGeo(): THREE.BufferGeometry {
  const leg = new THREE.CylinderGeometry(0.0034, 0.0026, 0.046, 6);
  leg.rotateX(0.16); // slight natural avian forward tarsus angle!
  leg.translate(0, -0.023, 0.003);
  return leg;
}

/**
 * Builds a clean, serious sculpted 3D Raven that perches on the house,
 * struts & walks naturally along concrete ledges/railings with head-bob & alternating legs,
 * then launches into a wide, tangent-aligned island flight behind the rocket & camera before landing!
 */
export function buildHouseRaven(
  parent: THREE.Object3D,
  perches: RavenPerch[],
  track: <T extends { dispose: () => void }>(obj: T) => T,
  seed = 7331
): RavenHandle {
  const rng = mulberry32(seed);

  // Velvety matte-satin obsidian-charcoal raven plumage (serious natural feathers — ZERO shiny plastic glare!)
  const plumageMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x15181e,
      roughness: 0.68,
      metalness: 0.06,
      envMapIntensity: 0.42,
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
      color: 0x191b1f,
      roughness: 0.58,
      metalness: 0.04,
      envMapIntensity: 0.35,
    })
  );

  const eyeMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x050608,
      roughness: 0.14,
      metalness: 0.08,
      envMapIntensity: 1.2,
    })
  );

  // Root sits at exact ground/ledge contact point (y = 0 = top of parapet / rail)
  const root = new THREE.Group();
  root.name = 'houseRaven';

  // Low-slung, serious perched stance (compact legs, NOT tall cartoon stilts!)
  const BODY_REST_Y = 0.056;
  const HEAD_REST_Z = 0.082;
  const HEAD_REST_Y = 0.022;
  const HIP_Y = 0.046;

  const bodyPivot = new THREE.Group();
  bodyPivot.position.set(0, BODY_REST_Y, 0);
  root.add(bodyPivot);

  const bodyMesh = new THREE.Mesh(track(createSimpleBodyGeo()), plumageMat);
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  bodyPivot.add(bodyMesh);

  // Smooth sleek head + heavy arched raven bill + dark eyes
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

  const eyeGeo = track(new THREE.SphereGeometry(0.0038, 8, 8));
  for (const sx of [-1, 1]) {
    const eye = new THREE.Mesh(eyeGeo, eyeMat);
    eye.position.set(sx * 0.0155, 0.0165, 0.024);
    headPivot.add(eye);
  }

  // Single sleek wedge tail
  const tailPivot = new THREE.Group();
  tailPivot.position.set(0, -0.005, -0.096);
  bodyPivot.add(tailPivot);

  const tailMesh = new THREE.Mesh(track(createSimpleTailGeo()), plumageMat);
  tailMesh.castShadow = true;
  tailPivot.add(tailMesh);

  // Single seamless wing per side (folds neatly along body when perched/walking, opens wide in flight!)
  const makeWing = (side: 1 | -1) => {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.028, 0.014, 0.020);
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

  // Compact dark legs with feathered upper drumstick & flat 3-toe footpad at y = 0
  const legGeo = track(createSimpleLegGeo());
  const thighGeo = track(new THREE.SphereGeometry(0.011, 8, 8));
  thighGeo.scale(0.85, 1.15, 1.0);
  const footGeo = track(new THREE.CylinderGeometry(0.0019, 0.0015, 0.022, 5));
  footGeo.rotateX(Math.PI * 0.5);

  const makeLeg = (side: 1 | -1) => {
    const hip = new THREE.Group();
    hip.position.set(side * 0.017, HIP_Y, -0.006);
    root.add(hip);

    const thigh = new THREE.Mesh(thighGeo, plumageMat);
    thigh.position.set(0, -0.002, -0.002);
    hip.add(thigh);

    const shin = new THREE.Mesh(legGeo, beakLegMat);
    shin.castShadow = true;
    hip.add(shin);

    // Compact talons gripping the concrete/rail cleanly at y = 0
    for (const [ang, zOff, scZ] of [
      [-0.42, 0.014, 0.9],
      [0.0, 0.016, 1.0],
      [0.42, 0.014, 0.9],
      [0.0, -0.003, 0.62],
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
  // Precomputed C2 smooth-start / steady-cruise / smooth-stop LUT (v(0)=0, v(1)=0!)
  const LUT_N = 128;
  const uLut = new Float32Array(LUT_N + 1);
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
    bodyPitch: -0.32,
    bodyRoll: 0,
    headZ: HEAD_REST_Z,
    headPitch: 0.28,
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
    const ledgeDirB = new THREE.Vector3(pB.end[0] - pB.start[0], 0, pB.end[2] - pB.start[2]);
    if (ledgeDirB.lengthSq() > 1e-4) ledgeDirB.normalize();
    else ledgeDirB.set(-outB.z, 0, outB.x);

    parent.updateMatrixWorld(true);
    const toWorld = (v: THREE.Vector3) => parent.localToWorld(v.clone());
    const toLocal = (wx: number, wy: number, wz: number) =>
      parent.worldToLocal(new THREE.Vector3(wx, wy, wz));

    const startW = toWorld(start);
    const endW = toWorld(end);
    const outAW = toWorld(start.clone().add(outA)).sub(startW).setY(0).normalize();
    const outBW = toWorld(end.clone().add(outB)).sub(endW).setY(0).normalize();
    const ledgeDirBW = toWorld(end.clone().add(ledgeDirB)).sub(endW).setY(0).normalize();

    const cx = 0.5;
    const cz = 0.4;
    const ringPoint = (ang: number, y: number) => {
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const rx = ca > 0 ? 10.6 : 9.4;
      const rz = sa > 0 ? 11.4 : 8.8;
      return new THREE.Vector3(cx + ca * rx, y, cz + sa * rz);
    };
    const ringTangent = (ang: number, dir: number) =>
      new THREE.Vector3(-dir * Math.sin(ang), 0, dir * Math.cos(ang)).normalize();

    // 1) Shallow straight kickoff off the ledge (zero instant vertical jump!)
    const kickW = new THREE.Vector3(startW.x + outAW.x * 1.6, startW.y + 0.38, startW.z + outAW.z * 1.6);
    const angKick = Math.atan2(kickW.z - cz, kickW.x - cx);

    // Choose orbit direction (dir = +1 or -1) that aligns smoothly with `outAW` -> ZERO takeoff reversal!
    const tanPos = ringTangent(angKick, 1);
    const orbitDir = outAW.x * tanPos.x + outAW.z * tanPos.z >= 0 ? 1 : -1;

    // 2) Smooth Hermite highway on-ramp from `kickW` (dir `outAW`) onto the outer island ring `angMerge`!
    // Placing `angMerge` ~60° ahead along `orbitDir` guarantees a huge sweeping turn radius (>6m) with ZERO sharp corner!
    const angMerge = angKick + orbitDir * 1.05;
    const yBase = 5.9 + (rng() - 0.5) * 0.45;
    const mergeW = ringPoint(angMerge, yBase);
    const tanMerge = ringTangent(angMerge, orbitDir);
    const onRampDist = Math.min(9.5, kickW.distanceTo(mergeW) * 0.55);
    // Cubic Hermite midpoint at t = 0.5: leaves kickW along `outAW` and merges onto ring along `tanMerge`!
    const onRampW = kickW
      .clone()
      .add(mergeW)
      .multiplyScalar(0.5)
      .addScaledVector(outAW, onRampDist * 0.16)
      .addScaledVector(tanMerge, -onRampDist * 0.16);
    onRampW.y = Math.max(startW.y + 1.15, (kickW.y + mergeW.y) * 0.5 + 0.25);

    // 3) Smooth landing J-swoop aligned with `orbitDir` + Hermite off-ramp from `angLeave` -> `preAppW`!
    const arriveFromW = ringTangent(Math.atan2(endW.z - cz, endW.x - cx), -orbitDir);
    const appSide = arriveFromW.x * ledgeDirBW.x + arriveFromW.z * ledgeDirBW.z >= 0 ? 1 : -1;
    const appDirW = outBW.clone().multiplyScalar(0.70).addScaledVector(ledgeDirBW, appSide * 0.71).normalize();
    const preAppW = new THREE.Vector3(endW.x + appDirW.x * 3.8, endW.y + 1.05, endW.z + appDirW.z * 3.8);
    const swoopW = new THREE.Vector3(endW.x + appDirW.x * 1.15, endW.y - 0.05, endW.z + appDirW.z * 1.15);

    const angPreApp = Math.atan2(preAppW.z - cz, preAppW.x - cx);
    const angLeave = angPreApp - orbitDir * 1.05;
    const leaveW = ringPoint(angLeave, Math.max(endW.y + 1.6, 5.6));
    const tanLeave = ringTangent(angLeave, orbitDir);
    const inVelW = appDirW.clone().negate(); // velocity direction approaching the perch
    const offRampDist = Math.min(9.5, leaveW.distanceTo(preAppW) * 0.55);
    const offRampW = leaveW
      .clone()
      .add(preAppW)
      .multiplyScalar(0.5)
      .addScaledVector(tanLeave, offRampDist * 0.16)
      .addScaledVector(inVelW, -offRampDist * 0.16);
    offRampW.y = (leaveW.y + preAppW.y) * 0.5 + 0.20;

    // 4) Wide elliptical outer-island cruise from `angMerge` -> `angLeave` (sweeping behind rocket & camera side!)
    let deltaAng = wrapAngle(angLeave - angMerge);
    if (orbitDir > 0 && deltaAng <= 0.4) deltaAng += Math.PI * 2;
    if (orbitDir < 0 && deltaAng >= -0.4) deltaAng -= Math.PI * 2;
    if (Math.abs(deltaAng) < Math.PI * 1.15) {
      deltaAng += orbitDir * Math.PI * 2;
    }

    const worldPts: THREE.Vector3[] = [startW, kickW, onRampW, mergeW];
    const ringSteps = Math.max(5, Math.round(Math.abs(deltaAng) / 0.75));
    for (let i = 1; i < ringSteps; i++) {
      const frac = i / ringSteps;
      const ang = angMerge + deltaAng * frac;
      const sa = Math.sin(ang);
      const wy = Math.max(4.9, yBase + Math.sin(frac * Math.PI) * 0.95 - sa * 0.30);
      worldPts.push(ringPoint(ang, wy));
    }
    worldPts.push(leaveW, offRampW, preAppW, swoopW, endW);

    const pts = worldPts.map((wp) => toLocal(wp.x, wp.y, wp.z));
    flightCurve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
    const arcLen = flightCurve.getLength();
    flightDuration = Math.max(15.5, Math.min(22.0, arcLen / 2.85));

    // Exact C2 smooth-start (v(0)=0) -> steady cruise -> smooth J-swoop brake (v(1)=0) LUT!
    let acc = 0;
    uLut[0] = 0;
    for (let i = 1; i <= LUT_N; i++) {
      const tMid = (i - 0.5) / LUT_N;
      const vStart = smoothstep(0.0, 0.09, tMid);
      const vEnd = 1.0 - smoothstep(0.86, 1.0, tMid);
      const speed = 0.04 + 0.96 * vStart * vEnd;
      acc += speed;
      uLut[i] = acc;
    }
    for (let i = 0; i <= LUT_N; i++) uLut[i] /= acc;

    flightCurve.getTangentAt(0.008, tanTmp);
    takeoffYaw = Math.atan2(tanTmp.x, tanTmp.z);
  };

  const sampleFlightU = (t: number): number => {
    const f = Math.max(0, Math.min(1, t)) * LUT_N;
    const i0 = Math.min(LUT_N - 1, Math.floor(f));
    const frac = f - i0;
    return uLut[i0] + (uLut[i0 + 1] - uLut[i0]) * frac;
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
    let tBodyPitch = -0.32;
    let tBodyRoll = 0;
    let tHeadZ = HEAD_REST_Z;
    let tHeadPitch = 0.28;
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

      const prep = willFlyNext && timeLeft < 1.05 ? smoothstep(1.05, 0.0, timeLeft) : 0;

      // Calm breathing & poised silhouette; during takeoff prep crouch forward facing takeoffYaw (wings still sleek until push-off!)
      const breathe = Math.sin(time * 2.1 + currIdx) * 0.0022;
      tRootYaw = prep > 0.01 ? takeoffYaw : restYaw;
      yawRate = prep > 0.01 ? 4.2 : 3.0;

      tBodyY = BODY_REST_Y + breathe - settle * 0.012 - prep * 0.016;
      tBodyZ = prep * 0.016;
      tBodyPitch = -0.32 + settle * 0.12 + prep * 0.28; // serious sleek diagonal posture; lean forward to leap!

      tLegLPitch = settle * 0.12 + prep * 0.24;
      tLegRPitch = settle * 0.12 + prep * 0.24;

      // Calm, unhurried raven sentinel gazes (holds 2.4–5.6 seconds between gentle turns!)
      nextHeadTimer -= dt;
      if (nextHeadTimer <= 0) {
        nextHeadTimer = 2.4 + rng() * 3.2;
        gazeYawTarget = (rng() - 0.5) * 1.05;
        gazePitchTarget = -0.08 + rng() * 0.22;
        gazeRollTarget = rng() < 0.30 ? (rng() - 0.5) * 0.28 : 0;
      }
      tHeadYaw = prep > 0.05 ? 0 : gazeYawTarget;
      tHeadPitch = 0.28 + (prep > 0.05 ? -0.10 : gazePitchTarget) - prep * 0.24;
      tHeadRoll = prep > 0.05 ? 0 : gazeRollTarget;

      // After landing, fold wings calmly; during takeoff coil, only begin lifting wings in the last 0.45s!
      const wingLift = willFlyNext && timeLeft < 0.48 ? smoothstep(0.48, 0.0, timeLeft) : 0;
      tShrug = Math.pow(Math.max(0, Math.sin(time * 0.45 + currIdx * 2.1)), 22) * 0.08;
      tWingFold = Math.max(0.18, 1.0 - wingLift * 0.80);
      tFlapAngle = wingLift * 0.55;
      tTipBend = wingLift * -0.22;
      wingRate = wingLift > 0.02 ? 9.0 : 4.2;

      tTailScaleX = 1.0 + settle * 0.18 + wingLift * 0.22;
      tTailPitch = 0.24 - Math.sin(time * 1.4) * 0.020 - settle * 0.12;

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
      // STATELY ISLAND FLIGHT: Zero-velocity leap -> Wide island soaring -> Natural J-swoop landing!
      // =====================================================================
      flightT = Math.min(1.0, stateTimer / flightDuration);
      const u = sampleFlightU(flightT);

      flightCurve.getPointAt(Math.min(0.9999, Math.max(0.0001, u)), posTmp);
      flightCurve.getTangentAt(Math.min(0.9999, Math.max(0.0001, u)), tanTmp);
      flightCurve.getTangentAt(Math.min(0.9999, u + 0.025), tanAhead);

      root.position.copy(posTmp);

      const horizLen = Math.hypot(tanTmp.x, tanTmp.z) || 1e-4;
      const flightYaw = Math.atan2(tanTmp.x, tanTmp.z);
      const flightPitch = Math.max(-0.55, Math.min(0.45, -Math.atan2(tanTmp.y, horizLen)));

      latTmp.crossVectors(upVec, tanTmp).normalize();
      const lateralTurn = tanAhead.dot(latTmp);
      const bankRoll = Math.max(-0.52, Math.min(0.52, -lateralTurn * 3.0));

      const launchPhase = 1.0 - smoothstep(0.0, 0.09, flightT);
      const flare = smoothstep(0.86, 0.99, flightT);

      // CRITICAL: ALWAYS face the true forward flight velocity vector right up to touchdown!
      // NEVER spin backwards in mid-air before landing!
      tRootPitch = flightPitch * (1.0 - flare * 0.85) - 0.12 * flare;
      tRootYaw = flightYaw;
      tRootRoll = bankRoll * (1.0 - flare) * (1.0 - launchPhase);
      yawRate = 14.0;

      // Calm, stately raven wingbeat rhythm (~2.2–2.8 Hz) with long graceful glides across the island!
      const cruiseMask = smoothstep(0.12, 0.22, flightT) * (1.0 - smoothstep(0.82, 0.89, flightT));
      const glideWave = smoothstep(-0.10, 0.42, Math.sin(flightT * Math.PI * 6.0 - 0.8));
      const isGlide = cruiseMask * glideWave;
      const flapFreq = 2.2 + (1.0 - isGlide) * 0.55 + launchPhase * 0.85 + flare * 0.95;
      wingPhase += dt * flapFreq * Math.PI * 2;

      const flapAmp = (1.0 - isGlide) * (0.60 + launchPhase * 0.14 + flare * 0.16);
      const dihedral = 0.16 * isGlide;
      tWingFold = 0.0;
      tFlapAngle = Math.sin(wingPhase) * flapAmp + dihedral;
      tTipBend = Math.sin(wingPhase - 0.72) * flapAmp * 1.25 + 0.22 * isGlide;
      wingRate = 11.5;

      const liftBob = -Math.sin(wingPhase) * 0.011 * (1.0 - isGlide);
      tBodyY = BODY_REST_Y + liftBob;
      // Pitch torso smoothly upright into a true avian airbrake flare right before feet touch!
      tBodyPitch = -0.06 - flare * 0.42;
      bodyRate = 7.0;

      tHeadPitch = 0.06 + flare * 0.38;
      tHeadYaw = -pose.rootRoll * 0.20;
      tHeadRoll = -pose.rootRoll * 0.28;
      headRate = 6.0;

      // Fan wedge tail wide & downward as an airbrake during J-swoop landing!
      tTailScaleX = 1.18 + isGlide * 0.18 + flare * 0.48;
      tTailPitch = 0.05 + flare * 0.36;

      // Legs push backward on launch kick-off, tuck sleekly under belly in cruise, then reach forward/down to grab the ledge!
      const tuck = smoothstep(0.05, 0.16, flightT) * (1.0 - smoothstep(0.83, 0.95, flightT));
      const legAng = launchPhase * -0.55 + tuck * -1.42 + flare * 0.42;
      tLegLPitch = legAng;
      tLegRPitch = legAng;
      tLegLY = HIP_Y + tuck * 0.014;
      tLegRY = HIP_Y + tuck * 0.014;

      if (flightT >= 1.0) {
        currIdx = targetIdx;
        walkT = walkTargetT;
        mode = 'perched';
        stateTimer = 0;
        // Keep exact landing heading while settling & folding wings (ZERO sudden post-landing spin!),
        // then after a calm moment it strolls along the new ledge and looks out over the valley (~15–18s total!)
        restYaw = pose.rootYaw;
        stateDuration = 4.5 + rng() * 2.5;
        walksRemainingOnPerch = 1;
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
