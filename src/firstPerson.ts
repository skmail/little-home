import * as THREE from 'three';
import { getTerrainHeight, getWaterSurfaceAt, type WaterSurfaceQuery } from './scene/terrain';
import { type SceneVariant } from './scene/params';
import { WIND_UNIFORMS } from './scene/wind';
import { WATER_ENV_UNIFORMS } from './scene/water';
import { FoliageSprings, replaceSectionPlants } from './foliageSprings';
import { SpruceCrownStop } from './spruceCrownStop';
import { TRAIN_WALKER } from './scene/trainContact';
import { afterNextFrame } from './frameYield';
import { moverRootOf, walkerMoverOf } from './scene/walkerMover';

export type FoliageType = 'grass' | 'fern' | 'flower' | 'reed' | 'bush' | 'pine';

export interface FirstPersonWaterState {
  inWater: boolean;
  /** Water surface Y at player position (valid when inWater). */
  waterY: number;
  /** Feet depth below water surface (0 when dry). */
  wadeDepth: number;
  /** Camera eye depth below water surface (>0 underwater, <0 above water). */
  eyeSubmerge: number;
  /** Emerging wet-lens water droplet intensity (0..1, dries smoothly over ~3.5s). */
  wetLens: number;
  /** Horizontal wading speed (world units/s). */
  speed: number;
  /** Fresh landing/entry splash impulse (0..1) consumed per frame by audio/visuals. */
  splashImpulse: number;
}

export interface FoliageBrushContact {
  grass: number;
  fern: number;
  flower: number;
  reed: number;
  bush: number;
  pine: number;
  /** Horizontal walking speed in world units/s. */
  speed: number;
  posX: number;
  posY: number;
  posZ: number;
}

export interface FirstPersonHandle {
  update: (dt: number) => void;
  reset: () => void;
  isPointerLocked: () => boolean;
  getWaterState: () => FirstPersonWaterState;
  getState: () => {
    x: number;
    y: number;
    z: number;
    yaw: number;
    pitch: number;
    grounded: boolean;
    colliderTriangles: number;
    colliderCylinders: number;
    foliageIndexed: number;
    foliageContact: FoliageBrushContact;
    water: FirstPersonWaterState;
    /** The eased velocity a moving train car is pushing the walker with (x, z). */
    trainPush: [number, number];
  };
  /** Test helper: simulate movement inputs for one physics tick (used by automated collision tests). */
  stepInput: (dt: number, input: { forward?: number; right?: number; sprint?: boolean; crouch?: boolean; jump?: boolean }) => void;
  /** Test helper: teleport player feet directly to (x, y, z) and orient yaw/pitch. */
  setPose: (x: number, y: number, z: number, yaw?: number, pitch?: number) => void;
  /**
   * Dev (dev/hotSection.ts): builds what the walker reads from a section (the colliders, the plants it
   * brushes and pushes) for the scene with the section's `next` root in place of its `old` one, in
   * slices while the walker uses the old ones; the result switches to them.
   */
  stageSection?: (old: THREE.Object3D, next: THREE.Object3D) => Promise<() => void>;
  dispose: () => void;
}

import {
  COYOTE_TIME,
  CROUCH_SPEED,
  ColliderWorld,
  EYE_HEIGHT_CROUCH,
  EYE_HEIGHT_STAND,
  FOLIAGE_WAKE_LENGTH,
  GRAVITY,
  JUMP_BUFFER_TIME,
  JUMP_SPEED,
  PLAYER_HEIGHT,
  PLAYER_RADIUS,
  SPRINT_SPEED,
  STAGE_SLICE_MS,
  STEP_HEIGHT,
  TRAIN_PUSH_EASE,
  WALK_SPEED,
  WATER_STEP_HEIGHT,
  resolveTrain,
} from './firstPerson/colliderWorld';
import { FoliageSensor, WadingSplashSystem } from './firstPerson/floraAndSplash';

export function createFirstPersonController(
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  domElement: HTMLElement,
  variant: SceneVariant,
  opts: { isCapture?: boolean; onUserInteract?: () => void } = {}
): FirstPersonHandle {
  let colliders = new ColliderWorld();
  for (const steps = colliders.add([scene]); !steps.next().done; );
  let foliageSensor = new FoliageSensor([scene]);
  let crownStop = new SpruceCrownStop([scene]);
  const foliageSprings = new FoliageSprings([scene]);
  const splashSpray = new WadingSplashSystem(scene);

  // Switch camera to natural crisp first-person optics
  camera.fov = 62;
  camera.near = 0.04;
  camera.far = 90;
  camera.rotation.order = 'YXZ';
  camera.updateProjectionMatrix();

  // Scenic spawn point right on the stone arch bridge crown facing the hero architecture!
  const spawn =
    variant === 'modern'
      ? { x: 1.98, y: 1.56, z: 2.35, yaw: 1.32, pitch: 0.07 } // On stone arch bridge looking across stepping stones at the curved modern villa
      : variant === 'train'
        ? { x: 1.95, y: 1.56, z: 2.34, yaw: 1.15, pitch: 0.22 } // On stone arch bridge looking up at the elevated viaduct & steam train
        : { x: 1.95, y: 1.56, z: 2.34, yaw: 1.30, pitch: 0.04 }; // On stone arch bridge looking toward watermill, rocking-chair villager & cottages

  const feetPos = new THREE.Vector3();
  const prevFeetPos = new THREE.Vector3();
  const smoothVel = new THREE.Vector3();
  const waterQuery: WaterSurfaceQuery = { inWater: false, waterY: -10, flowX: 0, flowZ: 0, turbulence: 0 };
  const waterState: FirstPersonWaterState = {
    inWater: false,
    waterY: -10,
    wadeDepth: 0,
    eyeSubmerge: -10,
    wetLens: 0,
    speed: 0,
    splashImpulse: 0,
  };
  const foliageContact: FoliageBrushContact = {
    grass: 0,
    fern: 0,
    flower: 0,
    reed: 0,
    bush: 0,
    pine: 0,
    speed: 0,
    posX: 0,
    posY: 0,
    posZ: 0,
  };
  let velX = 0;
  let velZ = 0;
  let velY = 0;
  let coyoteTimer = 0;
  let jumpBufferTimer = 0;
  let prevJumpDown = false;
  // Eased push from a moving train car (world velocity) toward the target its contact last set.
  const trainPush = { x: 0, z: 0, w: 0 };
  let trainPushVx = 0;
  let trainPushVz = 0;
  let yaw = spawn.yaw;
  let pitch = spawn.pitch;
  let targetYaw = spawn.yaw;
  let targetPitch = spawn.pitch;
  let grounded = true;
  let prevGrounded = true;
  let wasInWater = false;
  let smoothEyeY = 0;
  let waterDip = 0;
  let waterDipVel = 0;
  let bobPhase = 0;
  let bobAmount = 0;
  let smoothWadeAmt = 0;
  let splashPulse = 0;
  let wadeStepAccum = 0;

  const syncWaterImmediate = () => {
    getWaterSurfaceAt(feetPos.x, feetPos.z, variant, waterQuery);
    const depth = waterQuery.inWater ? Math.max(0, waterQuery.waterY - feetPos.y) : 0;
    const inW = depth > 0.02;
    waterState.inWater = inW;
    waterState.waterY = waterQuery.waterY;
    waterState.wadeDepth = depth;
    waterState.eyeSubmerge = waterQuery.inWater ? waterQuery.waterY - smoothEyeY : -10;
    waterState.wetLens = waterState.eyeSubmerge > -0.02 ? 0.95 : (inW ? 0.28 : 0);
    waterState.speed = 0;
    waterState.splashImpulse = 0;
    wasInWater = inW;
    smoothWadeAmt = inW ? Math.min(1, depth / 0.14) : 0;
    splashPulse = inW ? 0.35 : 0;
    wadeStepAccum = 0;
    splashSpray.reset();
    WATER_ENV_UNIFORMS.uPlayerWaterPos.value.set(feetPos.x, waterQuery.waterY, feetPos.z, smoothWadeAmt);
    WATER_ENV_UNIFORMS.uPlayerWaterVel.value.set(0, 0, 0, splashPulse);
    WATER_ENV_UNIFORMS.uPlayerWakePos.value.set(feetPos.x, waterQuery.waterY, feetPos.z);
  };

  const syncFoliageUniformsImmediate = () => {
    const torsoY = feetPos.y + 0.30;
    WIND_UNIFORMS.uPlayerActive.value = 1.0;
    WIND_UNIFORMS.uPlayerPos.value.set(feetPos.x, torsoY, feetPos.z);
    WIND_UNIFORMS.uPlayerTrailPos.value.set(feetPos.x, torsoY, feetPos.z);
    WIND_UNIFORMS.uPlayerVel.value.set(0, 0, 0);
    WIND_UNIFORMS.uPlayerHeading.value.set(0, 0);
    foliageSprings.reset();
    prevFeetPos.copy(feetPos);
    smoothVel.set(0, 0, 0);
    foliageSensor.sample(feetPos.x, torsoY, feetPos.z, foliageContact);
    foliageContact.speed = 0;
    foliageContact.posX = feetPos.x;
    foliageContact.posY = torsoY;
    foliageContact.posZ = feetPos.z;
    syncWaterImmediate();
  };

  const reset = () => {
    const startGround = colliders.sampleFloorY(spawn.x, spawn.z, spawn.y, 0.35);
    feetPos.set(spawn.x, startGround, spawn.z);
    colliders.resolveHorizontal(feetPos, PLAYER_RADIUS, PLAYER_HEIGHT);
    velX = 0;
    velZ = 0;
    velY = 0;
    coyoteTimer = 0;
    jumpBufferTimer = 0;
    prevJumpDown = false;
    yaw = spawn.yaw;
    pitch = spawn.pitch;
    targetYaw = spawn.yaw;
    targetPitch = spawn.pitch;
    grounded = true;
    prevGrounded = true;
    smoothEyeY = feetPos.y + EYE_HEIGHT_STAND;
    waterDip = 0;
    waterDipVel = 0;
    bobPhase = 0;
    bobAmount = 0;
    syncFoliageUniformsImmediate();
    applyCameraPose();
  };

  const applyCameraPose = () => {
    const bobAmp = waterState.inWater ? 0.015 : 0.011;
    const bobOffset = Math.sin(bobPhase * 2.0) * bobAmp * bobAmount;
    const wadeRoll = waterState.inWater ? Math.sin(bobPhase) * 0.0085 * bobAmount * smoothWadeAmt : 0;
    camera.position.set(feetPos.x, smoothEyeY + waterDip + bobOffset, feetPos.z);
    camera.rotation.set(pitch, yaw, wadeRoll, 'YXZ');
    camera.updateMatrixWorld(true);
  };

  // =========================================================================
  // MINIMALIST CROSSHAIR + CLICK-TO-EXPLORE HINT OVERLAY
  // =========================================================================
  let crosshairEl: HTMLDivElement | null = null;
  let hintEl: HTMLDivElement | null = null;

  if (!opts.isCapture) {
    crosshairEl = document.createElement('div');
    crosshairEl.className = 'fp-crosshair';
    crosshairEl.setAttribute('aria-hidden', 'true');
    crosshairEl.innerHTML =
      '<span class="fp-ch-line fp-ch-top"></span>' +
      '<span class="fp-ch-line fp-ch-bot"></span>' +
      '<span class="fp-ch-line fp-ch-left"></span>' +
      '<span class="fp-ch-line fp-ch-right"></span>' +
      '<span class="fp-ch-dot"></span>';
    document.body.appendChild(crosshairEl);

    hintEl = document.createElement('div');
    hintEl.className = 'fp-hint';
    hintEl.innerHTML =
      '<strong>First-Person Walk</strong>' +
      '<span>Click to look · WASD move · Shift sprint · Space jump · C crouch · R reset · Esc unlock</span>';
    document.body.appendChild(hintEl);
  }

  // =========================================================================
  // KEYBOARD + POINTER LOCK / DRAG LOOK INPUT
  // =========================================================================
  const keys = new Set<string>();
  let pointerLocked = false;
  let isDragging = false;
  let lastDragX = 0;
  let lastDragY = 0;

  const updateHudLockState = () => {
    pointerLocked = document.pointerLockElement === domElement;
    crosshairEl?.classList.toggle('is-locked', pointerLocked);
    hintEl?.classList.toggle('is-locked', pointerLocked);
  };

  const onPointerLockChange = () => updateHudLockState();

  const onMouseMove = (e: MouseEvent) => {
    if (pointerLocked) {
      const sensitivity = 0.0021;
      // Clamp pointer-lock single-frame spikes (known Chromium bug) so the camera never jerks.
      const mx = Math.max(-120, Math.min(120, e.movementX));
      const my = Math.max(-120, Math.min(120, e.movementY));
      targetYaw -= mx * sensitivity;
      targetPitch = Math.max(-Math.PI * 0.46, Math.min(Math.PI * 0.46, targetPitch - my * sensitivity));
    } else if (isDragging) {
      const dx = Math.max(-120, Math.min(120, e.clientX - lastDragX));
      const dy = Math.max(-120, Math.min(120, e.clientY - lastDragY));
      lastDragX = e.clientX;
      lastDragY = e.clientY;
      const sensitivity = 0.0036;
      targetYaw -= dx * sensitivity;
      targetPitch = Math.max(-Math.PI * 0.46, Math.min(Math.PI * 0.46, targetPitch - dy * sensitivity));
    }
  };

  // A click uses what is in reach (a door: scene/walkerMover.ts): under the crosshair when the
  // pointer is locked, else under the pointer (touch, drag look), if it did not drag.
  const USE_REACH = 1.0;
  const CLICK_SLOP_PX = 6;
  const useRay = new THREE.Raycaster();
  useRay.far = USE_REACH;
  const useNdc = new THREE.Vector2();
  let clickFrom: { x: number; y: number } | null = null;
  const useAt = (ndcX: number, ndcY: number) => {
    // The dev picker (dev/objectPicker.ts) takes the scene's clicks while it marks.
    if (domElement.dataset.picking) return;
    const movers: THREE.Object3D[] = [];
    scene.traverse((o) => {
      if (walkerMoverOf(o)) movers.push(o);
    });
    if (!movers.length) return;
    useRay.setFromCamera(useNdc.set(ndcX, ndcY), camera);
    const hit = useRay.intersectObjects(movers, true)[0];
    const root = hit ? moverRootOf(hit.object) : null;
    if (root) walkerMoverOf(root)!.use();
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    opts.onUserInteract?.();
    if (pointerLocked) useAt(0, 0);
    else clickFrom = { x: e.clientX, y: e.clientY };
    if (!pointerLocked) {
      if (e.pointerType === 'mouse' && typeof domElement.requestPointerLock === 'function') {
        try {
          const maybePromise = domElement.requestPointerLock() as unknown as Promise<void> | undefined;
          if (maybePromise && typeof maybePromise.catch === 'function') {
            maybePromise.catch(() => {});
          }
        } catch {
          // Fallback to drag look when pointer lock is unavailable
        }
      }
      isDragging = true;
      lastDragX = e.clientX;
      lastDragY = e.clientY;
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    isDragging = false;
    if (clickFrom && Math.hypot(e.clientX - clickFrom.x, e.clientY - clickFrom.y) <= CLICK_SLOP_PX) {
      const r = domElement.getBoundingClientRect();
      useAt(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    }
    clickFrom = null;
  };

  const onKeyDown = (e: KeyboardEvent) => {
    keys.add(e.code);
    if (
      e.code === 'Space' ||
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight'
    ) {
      e.preventDefault();
    }
    if (e.code === 'KeyR') {
      reset();
    }
    opts.onUserInteract?.();
  };

  const onKeyUp = (e: KeyboardEvent) => {
    keys.delete(e.code);
  };

  const onBlur = () => {
    keys.clear();
    isDragging = false;
  };

  document.addEventListener('pointerlockchange', onPointerLockChange);
  window.addEventListener('mousemove', onMouseMove);
  domElement.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);

  // =========================================================================
  // FIXED-SUBSTEP CAPSULE PHYSICS + AUTO-STEP + CEILING + WALL SLIDING
  // =========================================================================
  const stepPhysics = (
    dt: number,
    forwardIn: number,
    rightIn: number,
    sprint: boolean,
    crouch: boolean,
    wantJump: boolean
  ) => {
    const safeDt = Math.min(0.05, Math.max(0, dt));
    if (safeDt <= 0) return;

    // Ultra-low-latency look smoothing: eliminates mouse/trackpad stepping jitter while staying razor-sharp.
    const lookLerp = 1 - Math.exp(-safeDt * 44.0);
    yaw += (targetYaw - yaw) * lookLerp;
    pitch += (targetPitch - pitch) * lookLerp;

    // Sample water at feet BEFORE motion so wading feel & effortless bank climb-out apply naturally.
    getWaterSurfaceAt(feetPos.x, feetPos.z, variant, waterQuery);
    const preWadeDepth = waterQuery.inWater ? Math.max(0, waterQuery.waterY - feetPos.y) : 0;
    const preInWater = preWadeDepth > 0.02;
    const wadeDrag = preInWater ? 1.0 - Math.min(0.28, preWadeDepth * 0.55) : 1.0;
    const activeStep = preInWater ? WATER_STEP_HEIGHT : STEP_HEIGHT;

    const curHeight = crouch ? 0.42 : PLAYER_HEIGHT;
    const speed = (crouch ? CROUCH_SPEED : sprint ? SPRINT_SPEED : WALK_SPEED) * wadeDrag;

    let wishX = 0;
    let wishZ = 0;
    let dirX = 0;
    let dirZ = 0;
    const mag = Math.hypot(forwardIn, rightIn);
    if (mag > 1e-4) {
      const f = forwardIn / Math.max(1, mag);
      const r = rightIn / Math.max(1, mag);
      const sinY = Math.sin(yaw);
      const cosY = Math.cos(yaw);
      // Forward is (-sin(yaw), -cos(yaw)), Right is (cos(yaw), -sin(yaw))
      dirX = -sinY * f + cosY * r;
      dirZ = -cosY * f - sinY * r;
      wishX = dirX * speed;
      wishZ = dirZ * speed;
    }

    // Smooth horizontal acceleration & deceleration (crisp on ground, responsive in air).
    const rate = grounded ? (mag > 1e-4 ? 20.0 : 18.0) : (mag > 1e-4 ? 8.5 : 3.5);
    const accelLerp = 1 - Math.exp(-safeDt * rate);
    velX += (wishX - velX) * accelLerp;
    velZ += (wishZ - velZ) * accelLerp;
    if (mag <= 1e-4 && Math.hypot(velX, velZ) < 0.01) {
      velX = 0;
      velZ = 0;
    }

    let moveX = velX;
    let moveZ = velZ;

    // Gentle downstream current tug only when idling or moving with the stream (never fights bank exit!).
    if (preInWater && grounded) {
      const aheadTerrain = mag > 1e-4 ? getTerrainHeight(feetPos.x + dirX * 0.35, feetPos.z + dirZ * 0.35) : feetPos.y;
      if (aheadTerrain <= feetPos.y + 0.04) {
        const currentPush = Math.min(0.11, preWadeDepth * 0.22) * (0.5 + 0.5 * waterQuery.turbulence);
        moveX += waterQuery.flowX * currentPush;
        moveZ += waterQuery.flowZ * currentPush;
      }
    }

    // A moving car within reach eases the walker off the line (weight from the last contact).
    const pushLerp = 1 - Math.exp(-safeDt / TRAIN_PUSH_EASE);
    trainPushVx += (trainPush.x - trainPushVx) * pushLerp;
    trainPushVz += (trainPush.z - trainPushVz) * pushLerp;
    moveX += trainPushVx;
    moveZ += trainPushVz;

    // Coyote time + jump buffer: responsive jumping over rocks, stairs, and out of deep water.
    if (grounded || preInWater) coyoteTimer = COYOTE_TIME;
    else coyoteTimer = Math.max(0, coyoteTimer - safeDt);

    const jumpPressed = wantJump && !prevJumpDown;
    prevJumpDown = wantJump;
    if (jumpPressed || (wantJump && preInWater && velY <= 0.1)) jumpBufferTimer = JUMP_BUFFER_TIME;
    else jumpBufferTimer = Math.max(0, jumpBufferTimer - safeDt);

    if (jumpBufferTimer > 0 && coyoteTimer > 0) {
      // Slightly boosted water-exit jump so climbing out of any river or waterfall pool is effortless.
      velY = JUMP_SPEED * (preInWater ? 1.06 : 1.0);
      grounded = false;
      coyoteTimer = 0;
      jumpBufferTimer = 0;
    }

    // Sub-step horizontal motion so fast sprints NEVER tunnel through slim glass walls or railings!
    const totalHoriz = Math.hypot(moveX, moveZ) * safeDt;
    const substeps = Math.max(1, Math.min(6, Math.ceil(totalHoriz / (PLAYER_RADIUS * 0.45))));
    const subDt = safeDt / substeps;

    for (let s = 0; s < substeps; s++) {
      const startX = feetPos.x;
      const startZ = feetPos.z;
      feetPos.x += moveX * subDt;
      feetPos.z += moveZ * subDt;
      // The eye stops short of the spruce bough in front of it (the push cannot part that one).
      crownStop.limit(startX, startZ, feetPos, feetPos.y + (crouch ? EYE_HEIGHT_CROUCH : EYE_HEIGHT_STAND));

      // Resolve walls/railing/trees/boulders/island rim, then the train (last: never left inside it)
      const hitWall = colliders.resolveHorizontal(feetPos, PLAYER_RADIUS, curHeight, activeStep);
      resolveTrain(feetPos, PLAYER_RADIUS, curHeight, trainPush);

      // Bank-mantle assist: if walking in water into a steep riverbank/ledge, smoothly lift onto the bank.
      if (preInWater && hitWall && mag > 0.1) {
        const probeX = startX + dirX * 0.30;
        const probeZ = startZ + dirZ * 0.30;
        const bankY = colliders.sampleFloorY(probeX, probeZ, feetPos.y, 0.58);
        if (bankY > feetPos.y + 0.05 && bankY - feetPos.y <= 0.58) {
          const ceilY = colliders.sampleCeilingY(probeX, probeZ, bankY, curHeight);
          if (bankY + curHeight < ceilY - 0.02) {
            feetPos.y = Math.min(bankY, feetPos.y + safeDt * 3.4);
            feetPos.x = startX + dirX * Math.max(speed * 0.65, 0.9) * subDt;
            feetPos.z = startZ + dirZ * Math.max(speed * 0.65, 0.9) * subDt;
            colliders.resolveHorizontal(feetPos, PLAYER_RADIUS, curHeight, Math.max(activeStep, bankY - feetPos.y + 0.04));
          }
        }
      }

      // Vertical gravity + ground + smooth stair auto-step
      velY -= GRAVITY * subDt;
      const nextY = feetPos.y + velY * subDt;

      // Check ceiling clearance when rising
      if (velY > 0) {
        const ceilY = colliders.sampleCeilingY(feetPos.x, feetPos.z, feetPos.y, curHeight);
        if (nextY + curHeight > ceilY - 0.02) {
          feetPos.y = Math.max(feetPos.y, ceilY - curHeight - 0.02);
          velY = 0;
        } else {
          feetPos.y = nextY;
        }
      } else {
        feetPos.y = nextY;
      }

      const floorY = colliders.sampleFloorY(feetPos.x, feetPos.z, feetPos.y, activeStep);
      const stickTol = grounded && velY <= 0.05 ? 0.10 : 0.02;
      if (feetPos.y <= floorY + stickTol && velY <= 0.05) {
        // Snap smoothly onto floor / stair tread / bridge arch / riverbank (including downhill slope hugging)
        if (floorY - feetPos.y <= activeStep + 0.02) {
          feetPos.y = floorY;
          velY = 0;
          grounded = true;
        }
      } else {
        grounded = false;
      }

      // Secondary horizontal pass after vertical step-up in case new elevation touches an overhanging soffit/railing
      colliders.resolveHorizontal(feetPos, PLAYER_RADIUS, curHeight, activeStep);
      resolveTrain(feetPos, PLAYER_RADIUS, curHeight, trainPush);
    }
    TRAIN_WALKER.active = true;
    TRAIN_WALKER.x = feetPos.x;
    TRAIN_WALKER.y = feetPos.y;
    TRAIN_WALKER.z = feetPos.z;
    TRAIN_WALKER.radius = PLAYER_RADIUS;

    // Smooth camera eye height easing (buttery stair climbing + natural chin-above-water chest-wading posture!)
    // Standing keeps eyes comfortably above the rippling surface in deep river channels (NO swimming, NO ugly near-plane slice!);
    // crouching (C) intentionally ducks the camera cleanly underwater!
    let targetEyeY = feetPos.y + (crouch ? EYE_HEIGHT_CROUCH : EYE_HEIGHT_STAND);
    if (!crouch && preInWater && preWadeDepth > 0.34) {
      targetEyeY = Math.max(targetEyeY, waterQuery.waterY + 0.145);
    }
    const eyeLerp = 1 - Math.exp(-safeDt * 18.0);
    smoothEyeY += (targetEyeY - smoothEyeY) * eyeLerp;

    // Gentle organic head-bob (heavier, slower wading stride when walking in water!)
    const moving = grounded && mag > 0.05;
    bobAmount += ((moving ? (sprint ? 1.25 : 0.85) : 0) - bobAmount) * (1 - Math.exp(-safeDt * 10));
    if (moving) {
      const strideRate = preInWater ? (sprint ? 4.4 : 3.4) : (sprint ? 6.6 : 4.8);
      bobPhase += safeDt * strideRate;
    }

    // Update GPU foliage push-away uniforms + lagging elastic wake + botanical proximity sensor!
    const actualVx = (feetPos.x - prevFeetPos.x) / safeDt;
    const actualVz = (feetPos.z - prevFeetPos.z) / safeDt;
    prevFeetPos.copy(feetPos);
    const velLerp = 1 - Math.exp(-safeDt * 12.0);
    smoothVel.x += (actualVx - smoothVel.x) * velLerp;
    smoothVel.z += (actualVz - smoothVel.z) * velLerp;
    const horizSpeed = Math.hypot(smoothVel.x, smoothVel.z);

    // =========================================================================
    // LIVE WADING RIPPLES, SPLASH DROPLET SPRAY & UNDERWATER / WET-LENS STATE
    // =========================================================================
    getWaterSurfaceAt(feetPos.x, feetPos.z, variant, waterQuery);
    const wadeDepth = waterQuery.inWater ? Math.max(0, waterQuery.waterY - feetPos.y) : 0;
    const inWaterNow = wadeDepth > 0.02;
    const eyeSubmerge = waterQuery.inWater ? waterQuery.waterY - smoothEyeY : -10;

    let freshSplash = 0;
    const justLandedInWater = !prevGrounded && grounded && inWaterNow;
    const justEnteredWater = !wasInWater && inWaterNow;
    const justExitedWater = wasInWater && !inWaterNow;
    if (justLandedInWater) {
      freshSplash = 1.0;
      splashPulse = 1.0;
      waterDipVel -= 0.42; // gentle buoyant cushion dip on landing in water
      splashSpray.emit(feetPos.x, waterQuery.waterY, feetPos.z, 18, 1.05, smoothVel.x, smoothVel.z);
      waterState.wetLens = Math.min(1.0, waterState.wetLens + 0.55);
    } else if (justEnteredWater && horizSpeed > 0.25) {
      freshSplash = Math.min(0.85, 0.35 + horizSpeed * 0.32);
      splashPulse = Math.max(splashPulse, freshSplash);
      waterDipVel -= 0.16; // subtle step-down cushion into the stream
      splashSpray.emit(feetPos.x, waterQuery.waterY, feetPos.z, 10, 0.72, smoothVel.x, smoothVel.z);
      waterState.wetLens = Math.min(1.0, waterState.wetLens + 0.24);
    } else if (justExitedWater && grounded) {
      waterDipVel += 0.13; // light buoyant step-up settle onto the bank
    } else if (inWaterNow && grounded && horizSpeed > 0.32) {
      wadeStepAccum += horizSpeed * safeDt;
      if (wadeStepAccum >= 0.34) {
        wadeStepAccum = 0;
        const stepPow = Math.min(1.0, horizSpeed / 1.4);
        splashPulse = Math.max(splashPulse, 0.42 * stepPow);
        splashSpray.emit(feetPos.x, waterQuery.waterY, feetPos.z, 5 + Math.floor(stepPow * 4), 0.52 + stepPow * 0.28, smoothVel.x, smoothVel.z);
        if (wadeDepth > 0.18 || waterQuery.turbulence > 0.45) {
          waterState.wetLens = Math.min(1.0, waterState.wetLens + 0.08 * stepPow);
        }
      }
    }
    // Critically-damped spring for water entry/exit camera cushion (calm, zero bounce/jitter).
    const dipStiff = 48.0;
    const dipDamp = 13.8;
    waterDipVel += (-dipStiff * waterDip - dipDamp * waterDipVel) * safeDt;
    waterDip = Math.max(-0.075, Math.min(0.03, waterDip + waterDipVel * safeDt));
    prevGrounded = grounded;
    wasInWater = inWaterNow;

    // Wet-lens mist fills when submerged or right in waterfall spray, and evaporates/drips smoothly over ~3.5s in air
    if (eyeSubmerge > -0.025) {
      waterState.wetLens = Math.min(1.0, waterState.wetLens + safeDt * 4.5);
    } else if (inWaterNow && waterQuery.turbulence > 0.55) {
      waterState.wetLens = Math.min(0.75, waterState.wetLens + safeDt * 0.35);
    } else {
      waterState.wetLens = Math.max(0.0, waterState.wetLens - safeDt * 0.28);
    }

    const targetWadeAmt = inWaterNow ? Math.min(1.0, wadeDepth / 0.14) : 0.0;
    smoothWadeAmt += (targetWadeAmt - smoothWadeAmt) * (1 - Math.exp(-safeDt * 9.0));
    splashPulse = Math.max(0.0, splashPulse - safeDt * 0.95);
    splashSpray.step(safeDt, waterQuery.inWater ? waterQuery.waterY : feetPos.y);

    waterState.inWater = inWaterNow;
    waterState.waterY = waterQuery.waterY;
    waterState.wadeDepth = wadeDepth;
    waterState.eyeSubmerge = eyeSubmerge;
    waterState.speed = horizSpeed;
    waterState.splashImpulse = freshSplash;

    // Sync live water surface ripples & trailing V-wake uniforms!
    const wPos = WATER_ENV_UNIFORMS.uPlayerWaterPos.value;
    wPos.set(feetPos.x, waterQuery.waterY, feetPos.z, smoothWadeAmt);
    WATER_ENV_UNIFORMS.uPlayerWaterVel.value.set(smoothVel.x, horizSpeed, smoothVel.z, splashPulse);
    const wake = WATER_ENV_UNIFORMS.uPlayerWakePos.value;
    if (smoothWadeAmt < 0.01) {
      wake.set(feetPos.x, waterQuery.waterY, feetPos.z);
    } else {
      const wdx = wake.x - feetPos.x;
      const wdz = wake.z - feetPos.z;
      const wLen = Math.hypot(wdx, wdz);
      const maxWake = 0.95;
      if (wLen > maxWake) {
        wake.x = feetPos.x + (wdx * maxWake) / wLen;
        wake.z = feetPos.z + (wdz * maxWake) / wLen;
      } else if (horizSpeed < 0.08) {
        const relax = 1 - Math.exp(-safeDt * 2.5);
        wake.x += (feetPos.x - wake.x) * relax;
        wake.z += (feetPos.z - wake.z) * relax;
      }
      wake.y = waterQuery.waterY;
    }

    const torsoY = feetPos.y + (crouch ? 0.22 : 0.30);
    WIND_UNIFORMS.uPlayerActive.value = 1.0;
    // Exponentially damp both primary and trailing wake positions (2-pole spring feel, zero micro-jitter!)
    const primaryLerp = 1 - Math.exp(-safeDt * 14.0);
    const pNow = WIND_UNIFORMS.uPlayerPos.value;
    pNow.x += (feetPos.x - pNow.x) * primaryLerp;
    pNow.y += (torsoY - pNow.y) * primaryLerp;
    pNow.z += (feetPos.z - pNow.z) * primaryLerp;
    // The wake trails on a leash of walked path, not of time: standing still never releases the
    // plants behind you; they close once you have walked FOLIAGE_WAKE_LENGTH past them.
    const trail = WIND_UNIFORMS.uPlayerTrailPos.value;
    const tdx = trail.x - pNow.x;
    const tdz = trail.z - pNow.z;
    const tLen = Math.hypot(tdx, tdz);
    if (tLen > FOLIAGE_WAKE_LENGTH) {
      trail.x = pNow.x + (tdx * FOLIAGE_WAKE_LENGTH) / tLen;
      trail.z = pNow.z + (tdz * FOLIAGE_WAKE_LENGTH) / tLen;
    }
    trail.y = pNow.y;
    WIND_UNIFORMS.uPlayerVel.value.set(smoothVel.x, horizSpeed, smoothVel.z);
    // Heading turns toward the walking direction only while walking and holds when you stop.
    if (horizSpeed > 0.2) {
      const heading = WIND_UNIFORMS.uPlayerHeading.value;
      const headLerp = 1 - Math.exp(-safeDt * 5.0);
      heading.x += (smoothVel.x / horizSpeed - heading.x) * headLerp;
      heading.y += (smoothVel.z / horizSpeed - heading.y) * headLerp;
    }
    foliageSprings.step(safeDt);

    foliageSensor.sample(feetPos.x, torsoY, feetPos.z, foliageContact);
    foliageContact.speed = horizSpeed;
    foliageContact.posX = feetPos.x;
    foliageContact.posY = torsoY;
    foliageContact.posZ = feetPos.z;

    applyCameraPose();
  };

  reset();

  const handle: FirstPersonHandle = {
    update: (dt: number) => {
      const fwd =
        (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) -
        (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
      const right =
        (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) -
        (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
      const sprint = keys.has('ShiftLeft') || keys.has('ShiftRight');
      const crouch = keys.has('KeyC') || keys.has('ControlLeft');
      const jump = keys.has('Space');
      stepPhysics(dt, fwd, right, sprint, crouch, jump);
    },
    reset,
    isPointerLocked: () => pointerLocked,
    getWaterState: () => waterState,
    getState: () => ({
      x: +feetPos.x.toFixed(4),
      y: +feetPos.y.toFixed(4),
      z: +feetPos.z.toFixed(4),
      yaw: +yaw.toFixed(4),
      pitch: +pitch.toFixed(4),
      grounded,
      colliderTriangles: colliders.triangleCount,
      colliderCylinders: colliders.cylinderCount,
      foliageIndexed: foliageSensor.count,
      foliageContact: {
        grass: +foliageContact.grass.toFixed(3),
        fern: +foliageContact.fern.toFixed(3),
        flower: +foliageContact.flower.toFixed(3),
        reed: +foliageContact.reed.toFixed(3),
        bush: +foliageContact.bush.toFixed(3),
        pine: +foliageContact.pine.toFixed(3),
        speed: +foliageContact.speed.toFixed(3),
        posX: +foliageContact.posX.toFixed(3),
        posY: +foliageContact.posY.toFixed(3),
        posZ: +foliageContact.posZ.toFixed(3),
      },
      water: {
        inWater: waterState.inWater,
        waterY: +waterState.waterY.toFixed(3),
        wadeDepth: +waterState.wadeDepth.toFixed(3),
        eyeSubmerge: +waterState.eyeSubmerge.toFixed(3),
        wetLens: +waterState.wetLens.toFixed(3),
        speed: +waterState.speed.toFixed(3),
        splashImpulse: +waterState.splashImpulse.toFixed(3),
      },
      trainPush: [+trainPushVx.toFixed(4), +trainPushVz.toFixed(4)],
    }),
    stepInput: (dt, input) => {
      stepPhysics(
        dt,
        input.forward ?? 0,
        input.right ?? 0,
        Boolean(input.sprint),
        Boolean(input.crouch),
        Boolean(input.jump)
      );
    },
    setPose: (x, y, z, newYaw, newPitch) => {
      feetPos.set(x, y, z);
      velX = 0;
      velZ = 0;
      velY = 0;
      grounded = true;
      if (typeof newYaw === 'number') {
        yaw = newYaw;
        targetYaw = newYaw;
      }
      if (typeof newPitch === 'number') {
        pitch = newPitch;
        targetPitch = newPitch;
      }
      getWaterSurfaceAt(x, z, variant, waterQuery);
      const d = waterQuery.inWater ? Math.max(0, waterQuery.waterY - y) : 0;
      smoothEyeY = d > 0.34 ? Math.max(y + EYE_HEIGHT_STAND, waterQuery.waterY + 0.145) : y + EYE_HEIGHT_STAND;
      syncFoliageUniformsImmediate();
      applyCameraPose();
    },
    dispose: () => {
      TRAIN_WALKER.active = false;
      WIND_UNIFORMS.uPlayerActive.value = 0.0;
      WIND_UNIFORMS.uPlayerPos.value.set(0, -100, 0);
      WIND_UNIFORMS.uPlayerTrailPos.value.set(0, -100, 0);
      WIND_UNIFORMS.uPlayerVel.value.set(0, 0, 0);
      WIND_UNIFORMS.uPlayerHeading.value.set(0, 0);
      WATER_ENV_UNIFORMS.uPlayerWaterPos.value.set(0, -100, 0, 0);
      WATER_ENV_UNIFORMS.uPlayerWaterVel.value.set(0, 0, 0, 0);
      WATER_ENV_UNIFORMS.uPlayerWakePos.value.set(0, -100, 0);
      foliageSprings.dispose();
      splashSpray.dispose();
      document.removeEventListener('pointerlockchange', onPointerLockChange);
      window.removeEventListener('mousemove', onMouseMove);
      domElement.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      crosshairEl?.remove();
      hintEl?.remove();
    },
  };
  if (import.meta.hot) {
    handle.stageSection = async (old, next) => {
      const roots = scene.children.map((c) => (c === old ? next : c));
      const world = new ColliderWorld();
      const steps = world.add(roots);
      for (let t0 = performance.now(); !steps.next().done; ) {
        if (performance.now() - t0 > STAGE_SLICE_MS) {
          await afterNextFrame();
          t0 = performance.now();
        }
      }
      // About 1 ms each (train scene, 2,172 plants).
      const sensor = new FoliageSensor(roots);
      const stop = new SpruceCrownStop(roots);
      const springs = new FoliageSprings([next]);
      return () => {
        colliders = world;
        foliageSensor = sensor;
        crownStop = stop;
        replaceSectionPlants(foliageSprings, old, springs);
      };
    };
  }
  return handle;
}
