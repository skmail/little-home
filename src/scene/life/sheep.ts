import * as THREE from 'three';
import { getTerrainHeight } from '../terrain';
import { standardMaterial } from '../../look/material';
import { SHEEP_SCULPT } from '../sculptJobs';
import type { ProceduralTextureSet } from '../textures';
import type { WalkGrid } from '../walkGrid';
import type { SceneVariant } from '../params';
import { type Sculpt, type Track, detRand } from './shared';

/**
 * Handcrafted stitched leather collar + forged cast-bronze alpine sheep bell!
 * Hangs freely right under the sheep's throat so the bronze bell glints in sunlight!
 */
/**
 * Shared geometries & materials for the instanced crimson-leather sheep collars and swinging cast-bronze alpine bells.
 */
function createSheepCollarBellAssets(
  track: <T extends { dispose: () => void }>(obj: T) => T
) {
  const leatherMat = track(new THREE.MeshStandardMaterial({
    color: 0x762b1c, // rich alpine crimson-russet stitched leather collar
    roughness: 0.68,
    metalness: 0.04,
  }));
  const bronzeMat = track(standardMaterial('sheep.bell'));
  const clapperMat = track(standardMaterial('sheep.clapper'));

  // Curved leather collar strap hugging cleanly around the woolly neck behind the drooping ears
  const strapGeo = track(new THREE.TorusGeometry(0.050, 0.008, 8, 22));
  strapGeo.rotateY(Math.PI / 2);
  strapGeo.scale(0.88, 1.06, 0.96);

  // Brass swivel loop baked to its collar-local offset
  const loopGeo = track(new THREE.TorusGeometry(0.0085, 0.0024, 6, 12));
  loopGeo.translate(0.026, -0.052, 0);

  // Oval cast-bronze alpine bell centered at its swing pivot
  const bellProfile: THREE.Vector2[] = [
    new THREE.Vector2(0.001,  0.000),
    new THREE.Vector2(0.011, -0.002),
    new THREE.Vector2(0.015, -0.011),
    new THREE.Vector2(0.018, -0.025),
    new THREE.Vector2(0.021, -0.035),
    new THREE.Vector2(0.018, -0.035),
    new THREE.Vector2(0.014, -0.024),
    new THREE.Vector2(0.010, -0.006),
    new THREE.Vector2(0.001, -0.006),
  ];
  const bellGeo = track(new THREE.LatheGeometry(bellProfile, 14));
  bellGeo.scale(0.80, 1.0, 1.18);

  // Iron clapper baked to its bell-pivot offset
  const clapperGeo = track(new THREE.CylinderGeometry(0.0028, 0.0046, 0.028, 6));
  clapperGeo.translate(0, -0.024, 0);

  return { leatherMat, bronzeMat, clapperMat, strapGeo, loopGeo, bellGeo, clapperGeo };
}

export function buildSheepFlock(
  root: THREE.Group,
  track: Track,
  sculpt: Sculpt,
  textures: ProceduralTextureSet,
  variant: SceneVariant
) {
  const isModern = variant === 'modern';
  const isTrain = variant === 'train';
  // =========================================================================
  // 1. INSTANCED CONTINUOUS SDF-SCULPTED ANIMATED WOOLLY SHEEP FLOCK
  //    Single shared SDF mesh + per-instance GPU animation attribute (aSheepAnim)
  //    + instanced leather collars & swinging cast-bronze alpine bells!
  // =========================================================================
  // Walk rig, in sculpt units (lifeSculpt.ts legs): hips at x 0.064 / -0.072, z +-0.043, y 0.145;
  // hooves at the ground. Each hoof swings +-REACH about its hip and is on the ground for DUTY of the
  // cycle, so the body moves 2 * REACH / DUTY per cycle while a hoof stays planted.
  const SHEEP_HIP_X = ['0.065', '-0.074'];
  const SHEEP_HIP_Z = '0.044';
  const SHEEP_HIP_Y = '0.145';
  const SHEEP_LEG_L = '0.13';
  const SHEEP_REACH = 0.046;
  const SHEEP_DUTY = 0.62;
  const SHEEP_LIFT = 0.02;
  const SHEEP_STRIDE = (2 * SHEEP_REACH) / SHEEP_DUTY;
  // Turn on the spot per leg cycle: the hind hooves then sweep ~ +-2 cm.
  const SHEEP_TURN_STEP = 0.9;
  const sharedSheepMat = track(new THREE.MeshStandardMaterial({
    vertexColors: true,
    bumpMap: textures.terrainDetail,
    bumpScale: 0.04,
    roughness: 0.94,
    metalness: 0.0,
  }));
  sharedSheepMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute vec4 aSheepAnim;\nattribute vec2 aSheepStep;\nattribute float aHeadW;`)
      .replace(
        // The normal turns with the position, so it is done here: three moves the normal to view space
        // before begin_vertex runs.
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        // Head and neck turn about the base of the neck as a real rotation (pitch to graze, yaw to look),
        // scaled by aHeadW. A dip of 0.32 is a 30 degree nod.
        vec3 sheepPos = position;
        {
          const vec3 NECK = vec3(0.105, 0.215, 0.0);
          float pitch = -aSheepAnim.x * 1.65 * aHeadW;
          float yaw = -aSheepAnim.y * 1.15 * aHeadW;
          float cp = cos(pitch), sp = sin(pitch), cw = cos(yaw), sw = sin(yaw);
          vec3 r = sheepPos - NECK;
          r = vec3(r.x * cp - r.y * sp, r.x * sp + r.y * cp, r.z);
          r = vec3(r.x * cw + r.z * sw, r.y, -r.x * sw + r.z * cw);
          sheepPos = NECK + r;
          vec3 n = objectNormal;
          n = vec3(n.x * cp - n.y * sp, n.x * sp + n.y * cp, n.z);
          objectNormal = vec3(n.x * cw + n.z * sw, n.y, -n.x * sw + n.z * cw);
        }`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        transformed = sheepPos;
        {
          // Planted-step walk. Each leg shears about its hip, so the hoof keeps its height: in stance it
          // runs back by exactly what the body moves and turns back about the body's centre by exactly
          // what the body turns (aSheepStep: ground covered and turn, per cycle, from updateSheep), so it
          // stays planted on the ground. In swing it lifts, the knee tucks the hoof
          // back, and it reaches ahead again. A stopped sheep keeps its last stride (the phase holds) and
          // only the lift fades (aSheepAnim.w), so the hoof in the air sets straight down: nothing slides. Lateral-sequence walk, like a real sheep: LH, LF, RH, RF a
          // quarter cycle apart.
          float front = step(0.0, position.x);
          float right = step(0.0, position.z);
          vec2 hip = vec2(mix(${SHEEP_HIP_X[1]}, ${SHEEP_HIP_X[0]}, front), mix(-${SHEEP_HIP_Z}, ${SHEEP_HIP_Z}, right));
          float near = 1.0 - smoothstep(0.022, 0.036, length(position.xz - hip));
          float down = clamp((${SHEEP_HIP_Y} - position.y) / ${SHEEP_LEG_L}, 0.0, 1.0) * near;
          float p = fract(aSheepAnim.z / 6.2831853 + front * 0.25 + right * 0.5);
          // shape runs 1 -> -1 through stance (linear: the hoof keeps pace with the ground) and back in swing.
          float shape, lift;
          if (p < ${SHEEP_DUTY.toFixed(3)}) {
            shape = 1.0 - 2.0 * p / ${SHEEP_DUTY.toFixed(3)};
            lift = 0.0;
          } else {
            float s = (p - ${SHEEP_DUTY.toFixed(3)}) / (1.0 - ${SHEEP_DUTY.toFixed(3)});
            shape = -cos(3.14159265 * s);
            lift = ${SHEEP_LIFT.toFixed(3)} * sin(3.14159265 * s) * aSheepAnim.w;
          }
          float reach = 0.5 * ${SHEEP_DUTY.toFixed(3)} * aSheepStep.x * shape;
          float ang = 0.5 * ${SHEEP_DUTY.toFixed(3)} * aSheepStep.y * shape;
          float ca = cos(ang), sa = sin(ang);
          vec2 swing = vec2(hip.x * ca + hip.y * sa, -hip.x * sa + hip.y * ca) - hip;
          float shin = 1.0 - smoothstep(0.045, 0.09, position.y);
          transformed.x += (reach + swing.x) * down - lift * 0.6 * shin * near;
          transformed.z += swing.y * down;
          transformed.y += lift * down;
        }`
      );
  };
  sharedSheepMat.customProgramCacheKey = () => 'sdf_sheep_inst_anim_v5';

  // 5 grazing & wandering sheep across upper meadow & sunlit castle pasture (natural, uncrowded!)
  // [homeX, homeZ, initYaw, scale, roamRadius]
  const sheepSpecs: Array<[number, number, number, number, number]> = isModern
    ? [
        // Upper meadow pair beside the continuous garden brook
        [0.65, -5.6, -0.5, 0.98, 0.28],
        [-0.45, -3.5, 1.6, 0.94, 0.28],
        // Right sunlit meadow cleanly clear of the rocket stone steps & boulders!
        [4.55,  4.15,  2.3, 1.08, 0.35],
        [6.65,  3.85, -1.1, 0.96, 0.32],
        // Front-right meadow
        [3.70,  5.30,  0.4, 1.04, 0.32],
      ]
    : [
        // Upper mill meadow pair (grazing peacefully beside the upper headrace leat!)
        [0.65, -5.6, -0.5, 0.98, 0.28],
        [-0.45, -3.5, 1.6, 0.94, 0.28],
        // Right sunlit pasture below the castle crag
        [5.85,  2.55,  2.3, 1.08, 0.35],
        [6.60,  2.25, -1.1, 0.96, 0.32],
        // Front-right meadow
        [3.70,  5.30,  0.4, 1.04, 0.32],
      ];

  // Single high-res SDF sheep build (halves startup SDF cost!) with per-instance animation attribute & fleece tint
  // The train scene never adds the flock to its scene (below), so it gets no sheep sculpt: an empty
  // geometry saves ~290 ms of worker time at load (measured 2026-12-04).
  const sheepGeo = track(isTrain ? new THREE.BufferGeometry() : sculpt(SHEEP_SCULPT));
  const sheepAnimData = new Float32Array(sheepSpecs.length * 4);
  const sheepAnimAttr = new THREE.InstancedBufferAttribute(sheepAnimData, 4);
  sheepAnimAttr.setUsage(THREE.DynamicDrawUsage);
  sheepGeo.setAttribute('aSheepAnim', sheepAnimAttr);
  const sheepStepData = new Float32Array(sheepSpecs.length * 2);
  const sheepStepAttr = new THREE.InstancedBufferAttribute(sheepStepData, 2);
  sheepStepAttr.setUsage(THREE.DynamicDrawUsage);
  sheepGeo.setAttribute('aSheepStep', sheepStepAttr);

  const sheepInst = new THREE.InstancedMesh(sheepGeo, sharedSheepMat, sheepSpecs.length);
  sheepInst.name = 'sculptedSheepFlock';
  sheepInst.castShadow = true;
  sheepInst.receiveShadow = true;
  sheepInst.frustumCulled = false;

  // Instanced crimson-leather collars & swinging bronze alpine bells for lead sheep (#0, #2, #4)
  const collarBellAssets = createSheepCollarBellAssets(track);
  const belledIndices = [0, 2, 4];
  const bellCount = belledIndices.length;

  const collarStrapInst = new THREE.InstancedMesh(collarBellAssets.strapGeo, collarBellAssets.leatherMat, bellCount);
  collarStrapInst.name = 'sheepCollarStraps';
  collarStrapInst.castShadow = true;
  collarStrapInst.frustumCulled = false;

  const collarLoopInst = new THREE.InstancedMesh(collarBellAssets.loopGeo, collarBellAssets.bronzeMat, bellCount);
  collarLoopInst.name = 'sheepCollarLoops';
  collarLoopInst.frustumCulled = false;

  const bellInst = new THREE.InstancedMesh(collarBellAssets.bellGeo, collarBellAssets.bronzeMat, bellCount);
  bellInst.name = 'sheepAlpineBells';
  bellInst.castShadow = true;
  bellInst.frustumCulled = false;

  const clapperInst = new THREE.InstancedMesh(collarBellAssets.clapperGeo, collarBellAssets.clapperMat, bellCount);
  clapperInst.name = 'sheepBellClappers';
  clapperInst.frustumCulled = false;

  interface SheepAgent {
    scale: number;
    bellIdx: number; // -1 if no collar/bell
    homeX: number;
    homeZ: number;
    roamR: number;
    x: number;
    z: number;
    yaw: number;
    targetX: number;
    targetZ: number;
    state: number;
    timer: number;
    phase: number;
    seed: number;
    bodyId: number;
    // Smoothly blended pose channels (zero snapping between grazing, looking up & walking!)
    curDip: number;
    dipVel: number;
    curTurn: number;
    turnVel: number;
    curWalkW: number;
    /** Ground covered (sculpt units) and body turn (rad) per leg cycle, smoothed: the stance hooves
     *  move back and turn back by them (shader), so they stay planted. */
    stepFwd: number;
    stepTurn: number;
    curRx: number;
    curRz: number;
    curBob: number;
    curBell: number;
    bellVel: number;
  }

  // Body radius against scenery and other animals, before scale: covers nose to rump (0.44 long).
  const SHEEP_BODY_R = 0.19;
  let sheepWalk: WalkGrid | null = null;
  const sheepFreeTmp = { x: 0, z: 0 };

  const sheepAgents: SheepAgent[] = [];
  const fleeceTints = [0xffffff, 0xfbf4e8, 0xf7f2ea, 0xfdf8ef, 0xf5efe2];
  const sheepColorTmp = new THREE.Color();

  // Pre-allocated scratch transforms (zero per-frame allocations!)
  const sheepPosTmp = new THREE.Vector3();
  const sheepEulerTmp = new THREE.Euler(0, 0, 0, 'XYZ');
  const sheepQuatTmp = new THREE.Quaternion();
  const sheepScaleTmp = new THREE.Vector3();
  const sheepMatTmp = new THREE.Matrix4();
  const collarMatTmp = new THREE.Matrix4();
  const bellMatTmp = new THREE.Matrix4();
  const bellSwingMatTmp = new THREE.Matrix4();

  const collarLocalMat = new THREE.Matrix4().compose(
    new THREE.Vector3(0.116, 0.218, 0.0),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, -0.34)),
    new THREE.Vector3(1, 1, 1)
  );
  const bellPivotBaseMat = new THREE.Matrix4().compose(
    new THREE.Vector3(0.028, -0.057, 0.0),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 0.34)),
    new THREE.Vector3(1, 1, 1)
  );

  function writeSheepInstance(idx: number, x: number, y: number, z: number, rx: number, ry: number, rz: number, sc: number, bellIdx: number, bellSwing: number) {
    sheepPosTmp.set(x, y, z);
    sheepEulerTmp.set(rx, ry, rz);
    sheepQuatTmp.setFromEuler(sheepEulerTmp);
    sheepScaleTmp.setScalar(sc);
    sheepMatTmp.compose(sheepPosTmp, sheepQuatTmp, sheepScaleTmp);
    sheepInst.setMatrixAt(idx, sheepMatTmp);

    if (bellIdx >= 0) {
      collarMatTmp.multiplyMatrices(sheepMatTmp, collarLocalMat);
      collarStrapInst.setMatrixAt(bellIdx, collarMatTmp);
      collarLoopInst.setMatrixAt(bellIdx, collarMatTmp);

      bellSwingMatTmp.makeRotationZ(bellSwing);
      bellMatTmp.multiplyMatrices(collarMatTmp, bellPivotBaseMat).multiply(bellSwingMatTmp);
      bellInst.setMatrixAt(bellIdx, bellMatTmp);
      clapperInst.setMatrixAt(bellIdx, bellMatTmp);
    }
  }

  sheepSpecs.forEach(([sx, sz, rotY, sc, roamR], i) => {
    const sy = getTerrainHeight(sx, sz) + 0.004;
    const bellIdx = belledIndices.indexOf(i);
    sheepColorTmp.setHex(fleeceTints[i % fleeceTints.length]);
    sheepInst.setColorAt(i, sheepColorTmp);
    writeSheepInstance(i, sx, sy, sz, 0, rotY, 0, sc, bellIdx, 0);

    const initState = i % 3 === 0 ? 1 : 0;
    const initDip = initState === 1 ? -0.08 : 0.32;
    const initRz = initState === 1 ? 0 : -0.04;
    const initBell = initState === 1 ? 0 : 0.25;
    sheepAgents.push({
      scale: sc,
      bellIdx,
      homeX: sx,
      homeZ: sz,
      roamR,
      x: sx,
      z: sz,
      yaw: rotY,
      targetX: sx,
      targetZ: sz,
      state: initState,
      timer: 1.8 + (i * 1.17) % 4.2,
      phase: i * 1.7,
      seed: 17 + i * 31,
      bodyId: -1,
      curDip: initDip,
      dipVel: 0,
      curTurn: 0,
      turnVel: 0,
      curWalkW: initState === 1 ? 1.0 : 0.0,
      stepFwd: SHEEP_STRIDE,
      stepTurn: 0,
      curRx: 0,
      curRz: initRz,
      curBob: 0,
      curBell: initBell,
      bellVel: 0,
    });
  });

  function attachSheepWalkGrid(grid: WalkGrid) {
    // A later grid (dev: a section rebuilt in place, dev/hotSection.ts) leaves each sheep where it is;
    // only a home that the new scene covers moves.
    const again = sheepWalk !== null;
    sheepWalk = grid;
    for (let i = 0; i < sheepAgents.length; i++) {
      const a = sheepAgents[i];
      const r = SHEEP_BODY_R * a.scale;
      // A hand-placed home inside rocks or forest moves to the nearest clear grass.
      // The 0.06 margin keeps a snapped home off the obstacle edge, where every step would be refused.
      if ((!again || !grid.canStand(a.homeX, a.homeZ, r + 0.06)) && grid.nearestStandable(a.homeX, a.homeZ, r + 0.06, 2.0, sheepFreeTmp)) {
        a.homeX = sheepFreeTmp.x;
        a.homeZ = sheepFreeTmp.z;
        if (!again) {
          a.x = a.targetX = a.homeX;
          a.z = a.targetZ = a.homeZ;
        }
      }
      a.bodyId = grid.addBody(a.x, a.z, r);
    }
  }

  sheepInst.instanceMatrix.needsUpdate = true;
  if (sheepInst.instanceColor) sheepInst.instanceColor.needsUpdate = true;
  collarStrapInst.instanceMatrix.needsUpdate = true;
  collarLoopInst.instanceMatrix.needsUpdate = true;
  bellInst.instanceMatrix.needsUpdate = true;
  clapperInst.instanceMatrix.needsUpdate = true;

  const sheepGroup = new THREE.Group();
  sheepGroup.name = 'sheepFlock';
  sheepGroup.add(sheepInst, collarStrapInst, collarLoopInst, bellInst, clapperInst);
  if (!isTrain) root.add(sheepGroup);

  function wrapAngle(a: number): number {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  function updateSheep(time: number, dt: number) {
    for (let i = 0; i < sheepAgents.length; i++) {
      const a = sheepAgents[i];
      a.timer -= dt;
      if (a.timer <= 0) {
        a.seed += 1;
        const rChoice = detRand(a.seed);
        if (a.state === 1) {
          a.state = rChoice < 0.72 ? 0 : 2;
          a.timer = 3.2 + detRand(a.seed + 7) * 4.8;
        } else if (rChoice < 0.56 && sheepWalk) {
          // Only walk to a spot reachable in a straight, clear line; otherwise keep grazing.
          const r = SHEEP_BODY_R * a.scale;
          let found = false;
          for (let tries = 0; tries < 6 && !found; tries++) {
            const ang = detRand(a.seed + 3 + tries * 29) * Math.PI * 2;
            // At least about one full stride: a shorter walk reads as a shuffle.
            const dist = (0.55 + detRand(a.seed + 11 + tries * 29) * 0.45) * a.roamR;
            const tx = a.homeX + Math.cos(ang) * dist;
            const tz = a.homeZ + Math.sin(ang) * dist;
            if (sheepWalk.canWalk(a.x, a.z, tx, tz, r)) {
              a.targetX = tx;
              a.targetZ = tz;
              found = true;
            }
          }
          a.state = found ? 1 : 0;
          a.timer = found ? 4.8 + detRand(a.seed + 13) * 3.8 : 2.0 + detRand(a.seed + 13) * 2.0;
        } else {
          a.state = a.state === 0 ? 2 : 0;
          a.timer = 2.4 + detRand(a.seed + 19) * 3.6;
        }
      }

      const off = i * 4;
      let targetDip: number;
      let targetTurn: number;
      let targetWalkW: number;
      let targetRx: number;
      let targetRz: number;
      let targetBob: number;
      let targetBell: number;

      const h0 = Math.min(dt, 0.05);
      if (a.state === 1) {
        const dx = a.targetX - a.x;
        const dz = a.targetZ - a.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 0.06) {
          a.state = 0;
          a.timer = 3.0 + detRand(a.seed + 23) * 4.2;
        } else {
          const wantYaw = Math.atan2(-dz, dx);
          const diff = wrapAngle(wantYaw - a.yaw);
          // A sheep turns slowly (<= 1.4 rad/s), never whips round on the spot.
          const turn = diff * Math.min(1, dt * 3.0);
          const maxTurn = 1.4 * dt;
          const dYaw = turn > maxTurn ? maxTurn : turn < -maxTurn ? -maxTurn : turn;
          a.yaw += dYaw;
          // Walk only along the facing direction, once within ~35 deg: never slide sideways. The body
          // eases in as the hooves start to lift (curWalkW) and slows over the last few cm.
          const align = Math.abs(diff) < 0.6 ? Math.cos(diff) : 0;
          const arrive = Math.min(1, 0.35 + dist / 0.2);
          const step = Math.min(dist, 0.2 * dt * align * align * a.curWalkW * arrive);
          // One leg cycle per full stride of ground, or per SHEEP_TURN_STEP of turn on the spot; both
          // together on a curve.
          const cycles = Math.hypot(step / (SHEEP_STRIDE * a.scale), dYaw / SHEEP_TURN_STEP);
          const nx = a.x + Math.cos(a.yaw) * step;
          const nz = a.z - Math.sin(a.yaw) * step;
          const r = SHEEP_BODY_R * a.scale;
          if (sheepWalk && sheepWalk.canStand(nx, nz, r) && sheepWalk.bodyFree(a.bodyId, nx, nz)) {
            a.x = nx;
            a.z = nz;
            sheepWalk.setBody(a.bodyId, nx, nz);
            a.phase += cycles * Math.PI * 2;
            if (cycles > 1e-6) {
              const k = 1 - Math.exp(-h0 * 8);
              a.stepFwd += (step / (cycles * a.scale) - a.stepFwd) * k;
              a.stepTurn += (dYaw / cycles - a.stepTurn) * k;
            }
          } else {
            a.state = 0;
            a.timer = 2.0 + detRand(a.seed + 29) * 2.5;
          }
        }
      }

      if (a.state === 1) {
        targetDip = -0.08;
        targetTurn = Math.sin(a.phase * 0.5) * 0.06;
        targetWalkW = 1.0;
        // A walking sheep sways once a cycle and bobs twice; both stay small so no hoof leaves the ground.
        targetRx = Math.sin(a.phase) * 0.018;
        targetRz = 0.0;
        targetBob = (0.5 - 0.5 * Math.cos(a.phase * 2)) * 0.003;
        targetBell = Math.sin(a.phase * 1.15) * 0.34;
      } else if (a.state === 0) {
        // Only nibble once the head has smoothly lowered down into the grass!
        const grazeReady = Math.max(0, Math.min(1, (a.curDip - 0.14) / 0.18));
        const chew = (Math.sin(time * 4.2 + a.phase) * 0.07 + Math.sin(time * 1.1 + a.phase) * 0.10) * grazeReady;
        targetDip = 0.32 + chew;
        targetTurn = Math.sin(time * 1.6 + a.phase) * 0.08;
        targetWalkW = 0.0;
        targetRx = 0.0;
        targetRz = -0.04 + Math.sin(time * 1.4 + a.phase) * 0.02 * grazeReady;
        targetBob = 0.0;
        targetBell = 0.25 + Math.sin(time * 3.6 + a.phase) * 0.14 * grazeReady;
      } else {
        targetDip = -0.22;
        targetTurn = Math.sin(time * 1.2 + a.phase) * 0.34;
        targetWalkW = 0.0;
        targetRx = 0.0;
        targetRz = 0.03;
        targetBob = 0.0;
        targetBell = Math.sin(time * 2.1 + a.phase) * 0.12;
      }

      // Critically-damped C1 spring for head dip, head turn & bell swing -> organic ease-in/ease-out, zero snap!
      const h = Math.min(dt, 0.05);
      {
        const wD = 4.2;
        const fD = 1 + 2 * h * wD;
        const hooD = h * wD * wD;
        const hhooD = h * hooD;
        const invD = 1 / (fD + hhooD);
        const nextDip = (fD * a.curDip + h * a.dipVel + hhooD * targetDip) * invD;
        a.dipVel = (a.dipVel + hooD * (targetDip - a.curDip)) * invD;
        a.curDip = nextDip;

        const wT = 3.8;
        const fT = 1 + 2 * h * wT;
        const hooT = h * wT * wT;
        const hhooT = h * hooT;
        const invT = 1 / (fT + hhooT);
        const nextTurn = (fT * a.curTurn + h * a.turnVel + hhooT * targetTurn) * invT;
        a.turnVel = (a.turnVel + hooT * (targetTurn - a.curTurn)) * invT;
        a.curTurn = nextTurn;

        const wB = 5.4;
        const fB = 1 + 2 * h * wB;
        const hooB = h * wB * wB;
        const hhooB = h * hooB;
        const invB = 1 / (fB + hhooB);
        const nextBell = (fB * a.curBell + h * a.bellVel + hhooB * targetBell) * invB;
        a.bellVel = (a.bellVel + hooB * (targetBell - a.curBell)) * invB;
        a.curBell = nextBell;
      }

      // Exponential smoothing for body pitch/roll/bob & leg stride weight (keeps continuous phase -> zero leg pop!)
      const bodyK = 1 - Math.exp(-h * 4.5);
      const walkK = 1 - Math.exp(-h * 5.8);
      a.curWalkW += (targetWalkW - a.curWalkW) * walkK;
      a.curRx += (targetRx - a.curRx) * bodyK;
      a.curRz += (targetRz - a.curRz) * bodyK;
      a.curBob += (targetBob - a.curBob) * walkK;

      const y = getTerrainHeight(a.x, a.z) + 0.004 + a.curBob;
      writeSheepInstance(i, a.x, y, a.z, a.curRx, a.yaw, a.curRz, a.scale, a.bellIdx, a.curBell);
      // The head nods with each fore step (twice a cycle), as a walking sheep does.
      sheepAnimData[off] = a.curDip + Math.sin(a.phase * 2 + 0.6) * 0.035 * a.curWalkW;
      sheepAnimData[off + 1] = a.curTurn;
      sheepAnimData[off + 2] = a.phase;
      sheepAnimData[off + 3] = a.curWalkW;
      sheepStepData[i * 2] = a.stepFwd;
      sheepStepData[i * 2 + 1] = a.stepTurn;
    }
    sheepInst.instanceMatrix.needsUpdate = true;
    sheepAnimAttr.needsUpdate = true;
    sheepStepAttr.needsUpdate = true;
    collarStrapInst.instanceMatrix.needsUpdate = true;
    collarLoopInst.instanceMatrix.needsUpdate = true;
    bellInst.instanceMatrix.needsUpdate = true;
    clapperInst.instanceMatrix.needsUpdate = true;
  }

  return { update: updateSheep, attachWalkGrid: attachSheepWalkGrid };
}
