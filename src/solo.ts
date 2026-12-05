// `?solo=<name>[,<name>...]` loads only the named sections on plain ground, so a probe of one object
// does not wait for the whole scene. Without the flag every `wants()` is true and the scene is built
// as always. A name that does not exist in the scene is a console error that lists the valid ones.
import type { SceneVariant } from './scene/params';

/** Which sections each scene has, in build order. `sheepFlock` is the flock inside `life`. */
const SECTIONS: Record<SceneVariant, readonly string[]> = {
  classic: ['river', 'architecture', 'vegetation', 'life', 'sheepFlock', 'farmyard'],
  modern: ['river', 'architecture', 'modernBuilding', 'rocketTower', 'vegetation', 'life', 'sheepFlock'],
  // The train scene shows no flock (life.ts gives it no sheep mesh).
  train: ['river', 'architecture', 'trainTrack', 'trainMountain', 'steamTrain', 'vegetation', 'life'],
};

const raw = new URLSearchParams(window.location.search).get('solo');
const asked = raw === null ? null : new Set(raw.split(',').map((s) => s.trim()).filter(Boolean));

/** True when the section is built: always without `?solo`, else only when named. */
export function wants(name: string): boolean {
  return asked === null || asked.has(name);
}

/** True when `?solo` is on. */
export const isSolo = asked !== null;

/**
 * Call once before building. A name this scene does not have is a console error that lists the valid
 * names; the valid names still build, so a typo never passes as an empty scene without a message.
 */
export function checkSolo(variant: SceneVariant): void {
  if (asked === null) return;
  const valid = SECTIONS[variant];
  const bad = [...asked].filter((n) => !valid.includes(n));
  if (bad.length || asked.size === 0) {
    console.error(`?solo: unknown name(s) ${bad.join(', ') || '(none given)'} in scene "${variant}". Valid: ${valid.join(', ')}`);
  }
}
