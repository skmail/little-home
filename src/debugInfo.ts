import * as THREE from 'three';
import { mergedPartAt } from './scene/mergeParts';
import { look } from './look/layer';

// Debug report for bug reports: the ` key copies where the camera is and what it looks at,
// so a reported problem can be seen again from the same place.

export interface DebugInfoSource {
  scene: string;
  control: string;
  camera: THREE.PerspectiveCamera;
  root: THREE.Object3D;
  getNight: () => number;
}

// Look-at point when no surface is under the screen centre (open sky).
const LOOK_FALLBACK_DIST = 10;
const TOAST_MS = 1400;

const fmt = (v: THREE.Vector3): string => `${v.x.toFixed(3)}, ${v.y.toFixed(3)}, ${v.z.toFixed(3)}`;

function isShown(o: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}

function nearestName(o: THREE.Object3D): string {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p.name) return p.name;
  return '';
}

// A merged mesh (castle_merged) names the part that was hit: "castle › brazierLog".
function hitName(hit: THREE.Intersection): string {
  const part = mergedPartAt(hit.object, hit.faceIndex);
  if (part?.name) return `${nearestName(hit.object.parent ?? hit.object)} › ${part.name}`;
  return nearestName(hit.object);
}

export function buildDebugInfo(src: DebugInfoSource): string {
  const cam = src.camera;
  cam.updateMatrixWorld();
  const pos = cam.getWorldPosition(new THREE.Vector3());
  const dir = cam.getWorldDirection(new THREE.Vector3());

  const ray = new THREE.Raycaster(pos, dir, cam.near, cam.far);
  ray.camera = cam; // sprites need it
  // Only a solid surface is a look-at point: particles and lines are not what a report points at.
  const hit = ray.intersectObject(src.root, true).find((h) => (h.object as THREE.Mesh).isMesh && isShown(h.object));
  const lookAt = hit ? hit.point : pos.clone().addScaledVector(dir, LOOK_FALLBACK_DIST);
  const name = hit ? hitName(hit) : '';

  const lines = [
    'Little Home debug',
    `scene: ${src.scene}`,
    `control: ${src.control}`,
    `camera: ${fmt(pos)}`,
    `looking at: ${fmt(lookAt)}`,
    hit ? `distance: ${hit.distance.toFixed(2)}` : 'distance: none (sky)',
  ];
  if (name) lines.push(`object: ${name}`);
  if (hit) {
    const mats = Array.isArray((hit.object as THREE.Mesh).material)
      ? ((hit.object as THREE.Mesh).material as THREE.Material[])
      : [(hit.object as THREE.Mesh).material as THREE.Material];
    const ids = [...new Set(mats.map((m) => (m?.userData?.foliageKind || m?.userData?.lookUse || '') as string).filter(Boolean))];
    if (ids.length) lines.push(`look: ${ids.join(', ')}`);
  }
  const rigId = src.scene === 'modern' ? 'light.modern' : src.scene === 'train' ? 'light.train' : 'light.classic';
  const key = look(rigId).key;
  const exp = look('light.exposure');
  const sunHex = `#${key.color.toString(16).padStart(6, '0')}`;
  lines.push(
    `fov: ${cam.fov.toFixed(1)}`,
    `night: ${src.getNight().toFixed(2)}`,
    `light: sun ${sunHex} @ ${key.intensity.toFixed(2)} from [${key.position.map((n) => n.toFixed(1)).join(', ')}], exp ${exp.toFixed(2)}`,
    `view: ${window.innerWidth}x${window.innerHeight} @${window.devicePixelRatio}x`,
    `url: ${window.location.href}`
  );
  return lines.join('\n');
}

export function installDebugCopy(src: DebugInfoSource): void {
  const toast = document.createElement('div');
  toast.className = 'debug-toast';
  toast.setAttribute('role', 'status');
  document.body.appendChild(toast);
  let hideTimer = 0;

  const showToast = (text: string) => {
    toast.textContent = text;
    toast.classList.add('is-shown');
    window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => toast.classList.remove('is-shown'), TOAST_MS);
  };

  window.addEventListener('keydown', (e: KeyboardEvent) => {
    // Cmd+` changes windows on macOS: leave key chords to the system.
    if (e.code !== 'Backquote' || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    const text = buildDebugInfo(src);
    // The clipboard is absent on an insecure origin; the report then goes to the console.
    const write = navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject(new Error('no clipboard'));
    write.then(
      () => showToast('Debug info copied'),
      () => {
        console.info(text);
        showToast('Copy failed, see console');
      }
    );
  });
}
