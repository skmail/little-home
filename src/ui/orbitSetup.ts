// OrbitControls creation with silky exponential wheel dolly, touch pinch/double-tap, and auto-orbit handoff.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { LensBlurPass } from '../lens';
import type { CameraPreset } from './cameraPresets';

export interface OrbitSetupHost {
  camera: THREE.PerspectiveCamera;
  domElement: HTMLCanvasElement;
  lensPass: LensBlurPass;
  isTouchDevice: boolean;
  cameraPresets: CameraPreset[];
  savedTarget: THREE.Vector3;
  isFirstPerson: () => boolean;
  getAutoOrbit: () => boolean;
  setAutoOrbit: (v: boolean) => void;
  getTargetZoomDist: () => number | null;
  setTargetZoomDist: (v: number | null) => void;
  cancelFly: () => void;
  startFlyTo: (pos: THREE.Vector3, target: THREE.Vector3) => void;
  touchInteract: () => void;
}

export function createConfiguredOrbitControls(host: OrbitSetupHost): OrbitControls {
  const controls = new OrbitControls(host.camera, host.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.042;
  controls.rotateSpeed = host.isTouchDevice ? 0.64 : 0.56;
  controls.panSpeed = host.isTouchDevice ? 0.62 : 0.54;
  controls.zoomSpeed = host.isTouchDevice ? 0.92 : 0.85;
  controls.enableZoom = true;
  controls.touches = {
    ONE: THREE.TOUCH.ROTATE,
    TWO: THREE.TOUCH.DOLLY_PAN,
  };
  controls.minDistance = 2.8;
  controls.maxDistance = 40.0;
  controls.minPolarAngle = 0.14;
  controls.maxPolarAngle = Math.PI * 0.468;
  controls.autoRotate = host.getAutoOrbit();
  controls.autoRotateSpeed = 0.10;
  controls.target.copy(host.savedTarget);
  controls.update();
  host.lensPass.setOrbitAnchor(controls.target);

  const stopAutoOrbit = () => {
    host.setAutoOrbit(false);
    controls.autoRotate = false;
  };

  const preventGesture = (e: Event) => e.preventDefault();
  host.domElement.addEventListener('gesturestart', preventGesture, { passive: false });
  host.domElement.addEventListener('gesturechange', preventGesture, { passive: false });

  const activeTouchPointers = new Set<number>();
  let tapDownX = 0;
  let tapDownY = 0;
  let tapDownTime = 0;
  let tapMoved = false;
  let lastTapTime = 0;
  let lastTapX = 0;
  let lastTapY = 0;

  host.domElement.addEventListener(
    'pointerdown',
    (e: PointerEvent) => {
      if (host.isFirstPerson()) return;
      stopAutoOrbit();
      host.touchInteract();
      if (e.pointerType === 'touch') {
        activeTouchPointers.add(e.pointerId);
        if (activeTouchPointers.size === 1) {
          tapDownX = e.clientX;
          tapDownY = e.clientY;
          tapDownTime = performance.now();
          tapMoved = false;
        } else {
          tapMoved = true;
          host.setTargetZoomDist(null);
        }
      }
    },
    { passive: true }
  );

  host.domElement.addEventListener(
    'pointermove',
    (e: PointerEvent) => {
      if (host.isFirstPerson()) return;
      if (e.pointerType === 'touch' && activeTouchPointers.size === 1 && !tapMoved) {
        if (Math.hypot(e.clientX - tapDownX, e.clientY - tapDownY) > 16) {
          tapMoved = true;
        }
      }
    },
    { passive: true }
  );

  host.domElement.addEventListener(
    'wheel',
    (e: WheelEvent) => {
      if (host.isFirstPerson()) return;
      e.preventDefault();
      e.stopPropagation();
      host.cancelFly();
      stopAutoOrbit();
      host.touchInteract();
      const curDist = host.getTargetZoomDist() ?? host.camera.position.distanceTo(controls.target);
      const delta = Math.max(-180, Math.min(180, e.deltaY));
      const factor = Math.exp(delta * 0.00125);
      host.setTargetZoomDist(Math.max(controls.minDistance, Math.min(controls.maxDistance, curDist * factor)));
    },
    { capture: true, passive: false }
  );

  controls.addEventListener('start', () => {
    if (host.isFirstPerson()) return;
    host.cancelFly();
    stopAutoOrbit();
    host.touchInteract();
    host.setTargetZoomDist(null);
  });

  const onTouchPointerEnd = (e: PointerEvent) => {
    if (host.isFirstPerson() || e.pointerType !== 'touch') return;
    const wasSingle = activeTouchPointers.size === 1;
    activeTouchPointers.delete(e.pointerId);
    if (!wasSingle || tapMoved) return;
    const nowMs = performance.now();
    if (nowMs - tapDownTime > 280) return;
    if (nowMs - lastTapTime < 340 && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) < 34) {
      lastTapTime = 0;
      const p = host.cameraPresets[0];
      if (p) {
        stopAutoOrbit();
        host.startFlyTo(p.pos, p.target);
      }
    } else {
      lastTapTime = nowMs;
      lastTapX = e.clientX;
      lastTapY = e.clientY;
    }
  };
  host.domElement.addEventListener('pointerup', onTouchPointerEnd, { passive: true });
  host.domElement.addEventListener('pointercancel', (e: PointerEvent) => {
    activeTouchPointers.delete(e.pointerId);
    tapMoved = true;
  }, { passive: true });

  return controls;
}
