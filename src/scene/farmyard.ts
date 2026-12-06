import * as THREE from 'three';
import { getTerrainHeight } from './terrain';
import { LAYOUT } from './layout';
import { HEN_RIG, HEN_SEED, RABBIT_RIG, RABBIT_SEED } from './farmyardSculpt';
import { keepSculpts, takeSculpt } from './sculptBake';
import type { WalkGrid } from './walkGrid';
import { hotSection } from '../dev/hotSection';

/**
 * Two hens and a wild rabbit in the mill yard.
 *
 * Intent: small, calm life that rewards a close look — a russet hen that walks with the real chicken
 * head-hold-then-thrust, a round cream hen that scratches and pecks, a rabbit that nibbles and twitches
 * and makes one short hop now and then. At night all three settle down and stay still.
 *
 * Decisions that carry it: (1) the two hens differ in kind — upright sleek russet with a tall tail fan
 * and big single comb vs. a low round cream hen with feathered legs and a small knobbly comb; (2) motion
 * is the real animal's signature verb, never generic bobbing; (3) they never pass through scenery or
 * each other: every target is a clear straight line on the shared WalkGrid and every step is checked.
 *
 * Each animal is one continuous SDF sculpt (no assembled primitives), matte, vertex-coloured plumage and
 * fur. Head, legs, ears and tail move in the vertex shader from per-animal uniforms (3 draws, 2 programs).
 */
export interface FarmyardSystem {
  update: (time: number, dt: number) => void;
  setNight: (nightE: number) => void;
  attachWalkGrid: (grid: WalkGrid) => void;
}

/** Name of the scene subtree; the shadow system renders it every frame and the walk grid ignores it. */
export const FARMYARD_GROUP_NAME = 'farmyardAnimals';

// ============================================================================
// Vertex-shader rigs. Deform in model space; normals rotate with the head so lighting stays right.
// ============================================================================

const GLSL_ROT = /* glsl */ `
  vec2 fyRot2(vec2 v, float a) { float c = cos(a), s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }
`;

const HEN_GLSL = /* glsl */ `
  uniform vec4 uPose;  // x peck (0 head up .. 1 beak on ground), y head bob (fwd), z leg phase, w walk amount
  uniform vec4 uPose2; // x settle (night roost), y head yaw, z scratch rake (-1..1), w tail flick
  uniform vec4 uRig;   // x neck pivot x, y neck pivot y, z top of legs
  ${GLSL_ROT}
  void henDeform(inout vec3 p, inout vec3 n) {
    vec3 p0 = p;
    vec2 pv = uRig.xy;
    float headW = smoothstep(pv.x - 0.012, pv.x + 0.022, p0.x) * smoothstep(pv.y - 0.020, pv.y + 0.006, p0.y);
    float pitch = -uPose.x * 1.25 * headW;
    p.xy = fyRot2(p.xy - pv, pitch) + pv;
    n.xy = fyRot2(n.xy, pitch);
    float yaw = uPose2.y * headW;
    vec2 xz = fyRot2(vec2(p.x - pv.x, p.z), yaw);
    p.x = xz.x + pv.x; p.z = xz.y;
    n.xz = fyRot2(n.xz, yaw);
    p.x += uPose.y * headW;

    float legTop = uRig.z;
    float legW = 1.0 - smoothstep(legTop * 0.7, legTop * 1.05, p0.y);
    float foot = clamp(1.0 - p0.y / legTop, 0.0, 1.0);
    float left = step(0.0, p0.z);
    float ph = uPose.z + left * 3.14159;
    float swing = sin(ph) * 0.012 * uPose.w;
    float lift = max(0.0, cos(ph)) * 0.007 * uPose.w;
    float rake = uPose2.z * (1.0 - left);
    p.x += (swing + rake * 0.012) * legW * foot;
    p.y += (lift + max(0.0, rake) * 0.006) * legW * foot;

    float tailW = (1.0 - smoothstep(-0.07, -0.045, p0.x)) * smoothstep(0.075, 0.095, p0.y);
    p.z += uPose2.w * 0.006 * tailW;

    float s = uPose2.x;
    p.y -= s * clamp(p.y, 0.0, legTop);
    p.xz *= 1.0 + 0.05 * s * (1.0 - legW);
  }
`;

const RABBIT_GLSL = /* glsl */ `
  uniform vec4 uPose;  // x head dip (nibble), y nose twitch, z left ear flick, w right ear flick
  uniform vec4 uPose2; // x hop stretch, y crouch (night), z ears back, w head turn
  ${GLSL_ROT}
  void rabbitDeform(inout vec3 p, inout vec3 n) {
    vec3 p0 = p;
    // Ears first, around their own base; then the head carries them.
    float earW = smoothstep(${(RABBIT_RIG.earY - 0.002).toFixed(3)}, ${(RABBIT_RIG.earY + 0.012).toFixed(3)}, p0.y);
    float left = step(0.0, p0.z);
    float flick = mix(uPose.w, uPose.z, left);
    vec2 eb = vec2(${RABBIT_RIG.earX.toFixed(3)}, ${RABBIT_RIG.earY.toFixed(3)});
    float back = (uPose2.z * 0.9 + flick * 0.35) * earW;
    p.xy = fyRot2(p.xy - eb, back) + eb;
    n.xy = fyRot2(n.xy, back);
    float sideZ = (left * 2.0 - 1.0) * ${RABBIT_RIG.earZ.toFixed(3)};
    float splay = (left * 2.0 - 1.0) * (flick * 0.25 + uPose2.z * 0.35) * earW;
    vec2 yz = fyRot2(vec2(p.y - eb.y, p.z - sideZ), -splay);
    p.y = yz.x + eb.y; p.z = yz.y + sideZ;
    n.yz = fyRot2(n.yz, -splay);

    vec2 hp = vec2(${RABBIT_RIG.headX.toFixed(3)}, ${RABBIT_RIG.headY.toFixed(3)});
    float headW = max(smoothstep(hp.x - 0.006, hp.x + 0.012, p0.x) * smoothstep(hp.y - 0.014, hp.y + 0.002, p0.y), earW);
    float dip = -uPose.x * 0.55 * headW;
    p.xy = fyRot2(p.xy - hp, dip) + hp;
    n.xy = fyRot2(n.xy, dip);
    float turn = uPose2.w * headW;
    vec2 xz = fyRot2(vec2(p.x - hp.x, p.z), turn);
    p.x = xz.x + hp.x; p.z = xz.y;
    n.xz = fyRot2(n.xz, turn);

    float noseW = 1.0 - smoothstep(0.004, 0.012, length(p0.xy - vec2(${RABBIT_RIG.noseX.toFixed(3)}, ${RABBIT_RIG.noseY.toFixed(3)})));
    p.y += uPose.y * 0.0014 * noseW;

    // Hop: hind feet push back, front paws reach, the body stretches long.
    float st = uPose2.x;
    float hindW = (1.0 - smoothstep(0.012, 0.032, p0.y)) * (1.0 - smoothstep(0.018, 0.036, p0.x));
    float frontW = smoothstep(0.034, 0.046, p0.x) * (1.0 - smoothstep(0.018, 0.034, p0.y));
    p.x += st * (0.010 * p0.x / 0.05 - 0.026 * hindW + 0.016 * frontW);
    p.y += st * 0.006 * smoothstep(0.02, 0.07, p0.y);

    p.y -= uPose2.y * 0.008 * smoothstep(0.015, 0.06, p0.y);
  }
`;

function makeRigMaterial(
  name: string,
  glsl: string,
  fn: string,
  uniforms: Record<string, THREE.IUniform>
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.0 });
  mat.name = name;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${glsl}`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\nvec3 fyAnimP = position;\n${fn}(fyAnimP, objectNormal);`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\ntransformed = fyAnimP;`);
  };
  mat.customProgramCacheKey = () => `${fn}_v1`;
  return mat;
}

// ============================================================================
// Behaviour
// ============================================================================

const detRand = (n: number) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};
function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
/** Yaw change toward `diff` this frame: eased by `gain`, capped at `maxRate` rad/s so nothing spins. */
function turnStep(diff: number, dt: number, gain: number, maxRate: number): number {
  const s = diff * Math.min(1, dt * gain);
  const lim = maxRate * dt;
  return s > lim ? lim : s < -lim ? -lim : s;
}
/** Frame-rate independent approach of `cur` to `target` at `rate` per second. */
function approach(cur: number, target: number, rate: number, dt: number): number {
  return cur + (target - cur) * (1 - Math.exp(-rate * dt));
}

const HEN_IDLE = 0, HEN_WALK = 1, HEN_PECK = 2, HEN_SCRATCH = 3;
const RAB_SIT = 0, RAB_ALERT = 1, RAB_TURN = 2, RAB_HOP = 3;

interface Hen {
  mesh: THREE.Mesh;
  pose: THREE.Vector4;
  pose2: THREE.Vector4;
  r: number;
  bodyId: number;
  homeX: number; homeZ: number; roam: number;
  x: number; z: number; yaw: number;
  tx: number; tz: number;
  state: number; timer: number; seed: number;
  legPhase: number; walk: number;
  peck: number; peckTarget: number; pecksLeft: number; peckTimer: number;
  headYaw: number; headYawTarget: number; headTimer: number;
  settle: number; tail: number; tailTarget: number;
}

interface Rabbit {
  mesh: THREE.Mesh;
  pose: THREE.Vector4;
  pose2: THREE.Vector4;
  r: number;
  bodyId: number;
  homeX: number; homeZ: number; roam: number;
  x: number; z: number; yaw: number;
  fromX: number; fromZ: number; tx: number; tz: number; wantYaw: number;
  state: number; timer: number; seed: number; t: number;
  dip: number; nibbleOn: number; noseOn: number; noseTimer: number;
  flickL: number; flickR: number; flickTimer: number;
  earsBack: number; crouch: number; headTurn: number; headTurnTarget: number;
  hopY: number; pitch: number;
}

export function buildFarmyardAnimals(
  scene: THREE.Scene,
  track: <T extends { dispose: () => void }>(obj: T) => T
): FarmyardSystem {
  const section = import.meta.hot ? hotSection<typeof import('./farmyard')>('farmyard', track, true) : undefined;
  const sculpts = import.meta.hot ? keepSculpts() : undefined;
  let own = buildFarmyardSection(section ? section.track : track, sculpts ? sculpts.take : takeSculpt);
  scene.add(own.root);
  if (!import.meta.hot || !section) return own;

  let night = 0;
  const system: FarmyardSystem = {
    update: (time, dt) => own.update(time, dt),
    setNight: (e) => {
      night = e;
      own.setNight(e);
    },
    attachWalkGrid: (grid) => own.attachWalkGrid(grid),
  };
  section.built(own.root, async (mod, t) => {
    const next = mod.buildFarmyardSection(t, sculpts!.again);
    return {
      root: next.root,
      apply() {
        next.setNight(night);
        own = next;
      },
    };
  });
  return system;
}

export function buildFarmyardSection(
  track: <T extends { dispose: () => void }>(obj: T) => T,
  take: typeof takeSculpt
): FarmyardSystem & { root: THREE.Group } {
  const root = new THREE.Group();
  root.name = FARMYARD_GROUP_NAME;

  const makeHen = (kind: 'russet' | 'cream', seed: number, homeX: number, homeZ: number, yaw: number, roam: number): Hen => {
    const rig = HEN_RIG[kind];
    const pose = new THREE.Vector4();
    const pose2 = new THREE.Vector4();
    const mat = track(makeRigMaterial(`hen_${kind}`, HEN_GLSL, 'henDeform', {
      uPose: { value: pose },
      uPose2: { value: pose2 },
      uRig: { value: new THREE.Vector4(rig.neckX, rig.neckY, rig.legTop, 0) },
    }));
    const geo = track(take({ type: 'hen', spec: { kind, seed } }));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = `hen_${kind}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    root.add(mesh);
    return {
      mesh, pose, pose2, r: 0.075, bodyId: -1,
      homeX, homeZ, roam, x: homeX, z: homeZ, yaw, tx: homeX, tz: homeZ,
      state: HEN_IDLE, timer: 1 + detRand(seed) * 2, seed,
      legPhase: 0, walk: 0, peck: 0, peckTarget: 0, pecksLeft: 0, peckTimer: 0,
      headYaw: 0, headYawTarget: 0, headTimer: 0, settle: 0, tail: 0, tailTarget: 0,
    };
  };

  // Mill yard: the bare court in front of the grandfather's chair. Roam discs stay out of the fern and
  // flower beds, where the hens would be hidden (homes still snap to clear ground on the walk grid).
  const yx = LAYOUT.yard.x, yz = LAYOUT.yard.z;
  const hens: Hen[] = [
    makeHen('russet', HEN_SEED.russet, yx - 0.30, yz + 0.25, 0.6, 0.28),
    makeHen('cream', HEN_SEED.cream, yx + 0.25, yz + 0.25, 2.4, 0.25),
  ];

  const rabbitPose = new THREE.Vector4();
  const rabbitPose2 = new THREE.Vector4();
  const rabbitMat = track(makeRigMaterial('wildRabbit', RABBIT_GLSL, 'rabbitDeform', {
    uPose: { value: rabbitPose },
    uPose2: { value: rabbitPose2 },
  }));
  const rabbitMesh = new THREE.Mesh(track(take({ type: 'rabbit', seed: RABBIT_SEED })), rabbitMat);
  rabbitMesh.name = 'wildRabbit';
  rabbitMesh.castShadow = true;
  rabbitMesh.receiveShadow = true;
  root.add(rabbitMesh);
  const rabbit: Rabbit = {
    mesh: rabbitMesh, pose: rabbitPose, pose2: rabbitPose2, r: 0.07, bodyId: -1,
    // In the flower bed south of the yard, in a gap between the flower clumps (flowers are walk-through).
    homeX: yx + 0.0, homeZ: yz + 1.35, roam: 0.16,
    x: yx + 0.0, z: yz + 1.35, yaw: 2.2,
    fromX: 0, fromZ: 0, tx: 0, tz: 0, wantYaw: 2.6,
    state: RAB_SIT, timer: 4 + detRand(RABBIT_SEED) * 3, seed: RABBIT_SEED, t: 0,
    dip: 0.4, nibbleOn: 1, noseOn: 1, noseTimer: 1.5, flickL: 0, flickR: 0, flickTimer: 2,
    earsBack: 0, crouch: 0, headTurn: 0, headTurnTarget: 0, hopY: 0, pitch: 0,
  };

  let walk: WalkGrid | null = null;
  let night = 0;
  const freeTmp = { x: 0, z: 0 };

  /** A clear straight walk from (x, z) to a random spot inside the roam disc; writes into freeTmp. */
  function pickTarget(x: number, z: number, homeX: number, homeZ: number, roam: number, minD: number, maxD: number, r: number, seed: number): boolean {
    if (!walk) return false;
    for (let k = 0; k < 8; k++) {
      const ang = detRand(seed + k * 13.7) * Math.PI * 2;
      const d = minD + detRand(seed + k * 7.3 + 1) * (maxD - minD);
      let tx = x + Math.cos(ang) * d;
      let tz = z + Math.sin(ang) * d;
      // Stay inside the home disc so each animal keeps to its own patch.
      const hx = tx - homeX, hz = tz - homeZ;
      const hd = Math.hypot(hx, hz);
      if (hd > roam) {
        tx = homeX + (hx / hd) * roam;
        tz = homeZ + (hz / hd) * roam;
      }
      if (Math.hypot(tx - x, tz - z) < minD * 0.6) continue;
      if (walk.canWalk(x, z, tx, tz, r)) {
        freeTmp.x = tx;
        freeTmp.z = tz;
        return true;
      }
    }
    return false;
  }

  function placeMesh(mesh: THREE.Mesh, x: number, y: number, z: number, yaw: number, pitch: number) {
    mesh.position.set(x, y, z);
    mesh.rotation.set(0, yaw, pitch, 'YXZ');
  }

  function updateHen(h: Hen, time: number, dt: number) {
    const roost = night > 0.55;
    h.timer -= dt;
    h.headTimer -= dt;

    // Quick, jerky head turns between still holds: the way hens look around.
    if (h.headTimer <= 0) {
      h.seed += 1;
      h.headYawTarget = roost ? (detRand(h.seed) - 0.5) * 0.3 : (detRand(h.seed) - 0.5) * 1.3;
      h.headTimer = roost ? 3 + detRand(h.seed + 2) * 4 : 0.5 + detRand(h.seed + 2) * 1.3;
    }

    if (h.state === HEN_IDLE && h.timer <= 0) {
      h.seed += 1;
      const r = detRand(h.seed + 5);
      if (roost) {
        h.timer = 2;
      } else if (r < 0.42 && pickTarget(h.x, h.z, h.homeX, h.homeZ, h.roam, 0.08, 0.26, h.r, h.seed * 3.1)) {
        h.tx = freeTmp.x;
        h.tz = freeTmp.z;
        h.state = HEN_WALK;
        h.timer = 8;
      } else if (r < 0.78) {
        h.state = HEN_PECK;
        h.pecksLeft = 2 + Math.floor(detRand(h.seed + 9) * 4);
        h.peckTimer = 0;
      } else {
        h.state = HEN_SCRATCH;
        h.timer = 1.3;
      }
    }

    let walkTarget = 0;
    let rake = 0;
    if (h.state === HEN_WALK) {
      const dx = h.tx - h.x, dz = h.tz - h.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.02 || h.timer <= 0) {
        h.state = detRand(h.seed + 17) < 0.6 ? HEN_PECK : HEN_IDLE;
        h.pecksLeft = 2 + Math.floor(detRand(h.seed + 19) * 3);
        h.peckTimer = 0.2;
        h.timer = 1.5 + detRand(h.seed + 21) * 2.5;
      } else {
        const diff = wrapAngle(Math.atan2(-dz, dx) - h.yaw);
        h.yaw += turnStep(diff, dt, 5, 3.5);
        const align = Math.abs(diff) < 0.6 ? Math.cos(diff) : 0;
        const step = Math.min(dist, 0.075 * dt * align * align);
        const nx = h.x + Math.cos(h.yaw) * step;
        const nz = h.z - Math.sin(h.yaw) * step;
        if (walk && walk.canStand(nx, nz, h.r) && walk.bodyFree(h.bodyId, nx, nz)) {
          h.x = nx;
          h.z = nz;
          walk.setBody(h.bodyId, nx, nz);
          h.legPhase += dt * 13 * (0.35 + 0.65 * align);
          walkTarget = 1;
        } else {
          h.state = HEN_IDLE;
          h.timer = 1 + detRand(h.seed + 23) * 1.5;
        }
      }
      h.headYawTarget = 0;
    } else if (h.state === HEN_PECK) {
      h.peckTimer -= dt;
      if (h.peckTimer <= 0) {
        h.seed += 1;
        if (h.peckTarget > 0.9) {
          h.peckTarget = 0.3; // hold low, eyeing the ground
          h.peckTimer = 0.25 + detRand(h.seed) * 0.45;
        } else if (h.pecksLeft > 0) {
          h.pecksLeft--;
          h.peckTarget = 1;
          h.peckTimer = 0.16;
        } else {
          h.peckTarget = 0;
          h.state = HEN_IDLE;
          h.timer = 1.2 + detRand(h.seed + 3) * 2.4;
        }
      }
      h.headYawTarget *= 0.5;
    } else if (h.state === HEN_SCRATCH) {
      // Two rakes back with one foot, a look down, then pecks at what was turned up.
      rake = Math.sin((1.3 - h.timer) * 10);
      h.peckTarget = 0.25;
      if (h.timer <= 0) {
        h.state = HEN_PECK;
        h.pecksLeft = 2;
        h.peckTimer = 0.1;
      }
    }

    if (roost) h.peckTarget = 0.18; // head drawn in when roosting
    else if (h.state === HEN_IDLE) h.peckTarget = 0;
    h.walk = approach(h.walk, walkTarget, 8, dt);
    h.peck = approach(h.peck, h.peckTarget, h.peckTarget > h.peck ? 22 : 10, dt);
    h.headYaw = approach(h.headYaw, h.headYawTarget, 16, dt);
    h.settle = approach(h.settle, roost && h.state === HEN_IDLE ? 1 : 0, 0.9, dt);
    if (detRand(Math.floor(time * 0.7) + h.seed * 0.01) > 0.93) h.tailTarget = Math.sin(time * 9);
    else h.tailTarget = 0;
    h.tail = approach(h.tail, h.tailTarget, 12, dt);

    // Head-hold then thrust: the head stays put in the world while the body walks under it.
    const s = (h.legPhase / Math.PI) % 1;
    const bob = (s < 0.75 ? 0.006 - (s / 0.75) * 0.012 : -0.006 + ((s - 0.75) / 0.25) * 0.012) * h.walk;

    h.pose.set(h.peck, bob, h.legPhase, h.walk);
    h.pose2.set(h.settle, h.headYaw, rake * (1 - h.settle), h.tail);
    const y = getTerrainHeight(h.x, h.z) + Math.abs(Math.sin(h.legPhase)) * 0.002 * h.walk;
    placeMesh(h.mesh, h.x, y, h.z, h.yaw, -0.06 * h.walk);
  }

  function updateRabbit(b: Rabbit, time: number, dt: number) {
    const rest = night > 0.55;
    b.timer -= dt;

    if (b.state === RAB_SIT && b.timer <= 0) {
      b.seed += 1;
      if (rest) {
        b.timer = 3;
      } else if (detRand(b.seed) < 0.3) {
        b.state = RAB_ALERT;
        b.timer = 1.2 + detRand(b.seed + 1) * 1.0;
        b.headTurnTarget = (detRand(b.seed + 2) - 0.5) * 0.7;
      } else if (pickTarget(b.x, b.z, b.homeX, b.homeZ, b.roam, 0.06, 0.10, b.r, b.seed * 5.3)) {
        b.fromX = b.x;
        b.fromZ = b.z;
        b.tx = freeTmp.x;
        b.tz = freeTmp.z;
        b.wantYaw = Math.atan2(-(b.tz - b.z), b.tx - b.x);
        b.state = RAB_TURN;
        b.t = 0;
      } else {
        b.timer = 2 + detRand(b.seed + 4) * 2;
      }
    }

    let stretch = 0;
    let hopY = 0;
    let pitch = 0;
    if (b.state === RAB_ALERT) {
      b.nibbleOn = 0;
      if (b.timer <= 0) {
        b.state = RAB_SIT;
        b.headTurnTarget = 0;
        b.timer = 6 + detRand(b.seed + 6) * 4;
      }
    } else if (b.state === RAB_TURN) {
      // Turn in a few small shuffles, never spin on the spot.
      const diff = wrapAngle(b.wantYaw - b.yaw);
      b.t += dt;
      b.yaw += turnStep(diff, dt, 6, 2.5);
      hopY = Math.abs(Math.sin(b.t * 18)) * 0.003;
      if (Math.abs(diff) < 0.12) {
        if (walk && walk.bodyFree(b.bodyId, b.tx, b.tz)) {
          b.state = RAB_HOP;
          b.t = 0;
        } else {
          b.state = RAB_SIT;
          b.timer = 2;
        }
      }
    } else if (b.state === RAB_HOP) {
      b.t += dt / 0.42;
      const t = Math.min(1, b.t);
      const e = t * t * (3 - 2 * t);
      b.x = b.fromX + (b.tx - b.fromX) * e;
      b.z = b.fromZ + (b.tz - b.fromZ) * e;
      if (walk) walk.setBody(b.bodyId, b.x, b.z);
      hopY = 4 * t * (1 - t) * 0.028;
      pitch = (0.5 - t) * 0.45;
      stretch = Math.sin(Math.PI * t);
      if (t >= 1) {
        b.state = RAB_SIT;
        b.timer = 6 + detRand(b.seed + 8) * 4;
        b.nibbleOn = 0;
      }
    }

    // Nibbling and nose-twitch bursts while sitting; single ear flicks now and then.
    if (b.state === RAB_SIT) {
      b.noseTimer -= dt;
      if (b.noseTimer <= 0) {
        b.seed += 1;
        b.nibbleOn = !rest && detRand(b.seed + 30) < 0.7 ? 1 : 0;
        b.noseOn = detRand(b.seed + 31) < (rest ? 0.3 : 0.8) ? 1 : 0;
        b.noseTimer = 1.2 + detRand(b.seed + 32) * 2.2;
      }
    }
    b.flickTimer -= dt;
    if (b.flickTimer <= 0) {
      b.seed += 1;
      if (detRand(b.seed + 40) < 0.5) b.flickL = 1;
      else b.flickR = 1;
      b.flickTimer = (rest ? 4 : 1.6) + detRand(b.seed + 41) * 3;
    }
    b.flickL = approach(b.flickL, 0, 7, dt);
    b.flickR = approach(b.flickR, 0, 7, dt);

    const dipTarget = b.state === RAB_ALERT ? -0.2 : b.state === RAB_SIT && b.nibbleOn ? 0.55 + Math.sin(time * 11) * 0.06 : 0.1;
    b.dip = approach(b.dip, dipTarget, 6, dt);
    b.headTurn = approach(b.headTurn, b.headTurnTarget, 5, dt);
    b.crouch = approach(b.crouch, rest && b.state === RAB_SIT ? 1 : 0, 0.9, dt);
    b.earsBack = approach(b.earsBack, rest ? 0.85 : b.state === RAB_ALERT ? -0.08 : 0.06, 1.5, dt);
    b.hopY = hopY;
    b.pitch = approach(b.pitch, pitch, 20, dt);

    const nose = b.noseOn ? Math.sin(time * 40) : 0;
    b.pose.set(b.dip, nose, b.flickL, b.flickR);
    b.pose2.set(stretch, b.crouch, b.earsBack, b.headTurn);
    placeMesh(b.mesh, b.x, getTerrainHeight(b.x, b.z) + b.hopY, b.z, b.yaw, b.pitch);
  }

  // Pose once at build time so the first frame is right even before any update.
  for (const h of hens) placeMesh(h.mesh, h.x, getTerrainHeight(h.x, h.z), h.z, h.yaw, 0);
  placeMesh(rabbit.mesh, rabbit.x, getTerrainHeight(rabbit.x, rabbit.z), rabbit.z, rabbit.yaw, 0);

  return {
    root,
    attachWalkGrid: (grid: WalkGrid) => {
      // A later grid (dev: a section rebuilt in place, dev/hotSection.ts) leaves each animal where it
      // is; only a home that the new scene covers moves.
      const again = walk !== null;
      walk = grid;
      const settle = (a: { homeX: number; homeZ: number; x: number; z: number; r: number; bodyId: number }) => {
        // The 0.04 margin keeps a snapped home off the obstacle edge, where every step would be refused.
        if ((!again || !grid.canStand(a.homeX, a.homeZ, a.r + 0.04)) && grid.nearestStandable(a.homeX, a.homeZ, a.r + 0.04, 1.0, freeTmp)) {
          a.homeX = freeTmp.x;
          a.homeZ = freeTmp.z;
          if (!again) {
            a.x = a.homeX;
            a.z = a.homeZ;
          }
        }
        a.bodyId = grid.addBody(a.x, a.z, a.r);
      };
      for (const h of hens) settle(h);
      settle(rabbit);
    },
    setNight: (e: number) => {
      night = e;
    },
    update: (time: number, dt: number) => {
      const d = Math.max(0, Math.min(dt, 0.1));
      for (let i = 0; i < hens.length; i++) updateHen(hens[i], time, d);
      updateRabbit(rabbit, time, d);
    },
  };
}

if (import.meta.hot) {
  const loadReads = JSON.stringify([FARMYARD_GROUP_NAME]);
  const hot = import.meta.hot;
  hot.data.loadReads = loadReads;
  import.meta.hot.accept((next) => {
    const same = hot.data.loadReads === loadReads;
    void import('../dev/hotSection').then((s) => s.updateSection('farmyard', next, same, (why) => hot.invalidate(why)));
  });
}
