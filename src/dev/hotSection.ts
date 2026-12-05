// Dev only (docs/plan.md, step 13b): a save to a section's module rebuilds that section in the
// running page, with no reload. The module accepts its own update and hands the new module to
// updateSection. The scene said how to build the section again (hotSection): the new root is built
// beside the old one, one builder step per task. main.ts commits it like a look swap
// (setSectionCommit): the new programs compile while the old root draws, the switch is one task,
// and then the old root's own resources are freed. Every caller sits inside `if (import.meta.hot)`,
// so a build drops this module.
import type * as THREE from 'three';
import { collectWatchers, look, lookSwapDone } from '../look/layer';
import { afterNextFrame } from '../frameYield';

type Track = <T extends { dispose: () => void }>(obj: T) => T;

/** One hot rebuild of a section, as the commit sees it. */
export interface SectionSwap {
  /** The section's root in the scene now. */
  old: THREE.Object3D;
  /** The new root: built and not in the scene yet. */
  next: THREE.Object3D;
  /** In the switch task: puts the new root in the old one's place; the section's users take it. */
  apply(): void;
}

/** What one build of a section made: the resources it tracked and the look watchers it added. */
interface Own {
  made: { dispose: () => void }[];
  dropWatchers: () => void;
}

/** A section's build again, from its new module: its root, and what its users must take in the switch task. */
type Rebuild<M> = (mod: M, track: Track) => Promise<{ root: THREE.Object3D; apply(): void }>;

interface Section {
  root: THREE.Object3D;
  own: Own;
  base: Track;
  rebuild: Rebuild<unknown>;
  /** Rebuilds so far: each one's materials get programs of their own (keyApart). */
  builds: number;
}

const sections = new Map<string, Section>();
let commit: ((swap: SectionSwap) => Promise<void>) | null = null;
// One rebuild at a time, in the order of the saves.
let queue: Promise<void> = /* @__PURE__ */ Promise.resolve();

/** main.ts, once the scene runs: how a rebuilt section reaches the screen. It resolves once it is on screen. */
export function setSectionCommit(c: (swap: SectionSwap) => Promise<void>): void {
  commit = c;
}

/**
 * The scene, before it builds a section: build with the returned `track`, then call `built` with
 * the section's root (already in the scene) and how to build it again from a new module.
 */
export function hotSection<M>(name: string, base: Track) {
  const own = collect(base);
  return {
    track: own.track,
    built(root: THREE.Object3D, rebuild: Rebuild<M>): void {
      sections.set(name, { root, own: own.end(), base, rebuild: rebuild as Rebuild<unknown>, builds: 0 });
    },
  };
}

function collect(base: Track) {
  const made: { dispose: () => void }[] = [];
  const endWatchers = collectWatchers();
  return {
    track: <T extends { dispose: () => void }>(obj: T): T => {
      made.push(obj);
      return base(obj);
    },
    end: (): Own => ({ made, dropWatchers: endWatchers() }),
  };
}

/** Runs a builder generator one step per task, each after a frame, so the running scene keeps drawing. */
export async function sliced<T>(steps: Generator<void, T, void>): Promise<T> {
  for (;;) {
    await afterNextFrame();
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/**
 * A section module's accept(). `loadReadsSame` is false when something that other modules took from
 * the module at load changed (a constant, the curve, a function a worker runs): only a reload
 * brings that to them, so `reload` runs (Vite's invalidate: the importers do not accept, so the
 * page reloads and keeps its place, 13a).
 */
export function updateSection(name: string, mod: unknown, loadReadsSame: boolean, reload: (why: string) => void): void {
  // A worker that imports the module for its pure parts (the sculpt worker) leaves it to the page.
  if (typeof window === 'undefined' || !mod) return;
  if (!loadReadsSame) return reload(`${name}: a value that other modules read at load changed`);
  // The load may have built the section from the old module already, or may be about to.
  if (!commit) return reload(`${name}: the scene is still loading`);
  const section = sections.get(name);
  // This scene does not build the section, and nothing it shows came from the change.
  if (!section) return;
  // A hull set adds a hull to each matching mesh once, after the build (look/outline.ts).
  if (Object.keys(look('outline.hulls')).length > 0) return reload(`${name}: outline hulls are on, and a rebuilt section would have none`);
  const run = commit;
  queue = queue
    .then(async () => {
      // A look swap in flight compiles against the scene as it is.
      await lookSwapDone().catch(() => undefined);
      const t0 = performance.now();
      const building = collect(section.base);
      let built: Awaited<ReturnType<Rebuild<unknown>>>;
      try {
        built = await section.rebuild(mod, building.track);
      } catch (e) {
        free(null, building.end());
        throw e;
      }
      const own = building.end();
      keyApart(built.root, `${name}#${++section.builds}`);
      const old = section.root;
      const scene = old.parent!;
      try {
        await run({
          old,
          next: built.root,
          apply() {
            replaceChild(old, built.root);
            built.apply();
          },
        });
      } catch (e) {
        // Failed before the switch: the old section stays, the new one goes.
        if (!built.root.parent) {
          free(null, own);
          throw e;
        }
        console.error(`[section] ${name}: after the switch`, e);
      }
      const oldOwn = section.own;
      section.root = built.root;
      section.own = own;
      free({ root: old, scene }, oldOwn);
      console.info(`[section] ${name} rebuilt in ${Math.round(performance.now() - t0)} ms`);
    })
    .catch((e) => console.error(`[section] ${name}: the rebuild failed, the old one stays`, e));
}

/**
 * A builder that patches a material's shader (onBeforeCompile) names its program key itself, so
 * three would give the new module's material the old module's program, and a shader edit would not
 * show. Each rebuild keys its patched materials apart (its programs compile on the step-12 path);
 * a ShaderMaterial's text is in its key already.
 */
function keyApart(root: THREE.Object3D, tag: string): void {
  const done = new Set<THREE.Material>();
  root.traverse((o) => {
    for (const m of [(o as THREE.Mesh).material ?? []].flat()) {
      if (done.has(m) || (m as THREE.ShaderMaterial).isShaderMaterial || !Object.prototype.hasOwnProperty.call(m, 'onBeforeCompile')) continue;
      done.add(m);
      const key = m.customProgramCacheKey;
      m.customProgramCacheKey = () => `${key.call(m)}|${tag}`;
    }
  });
}

/** Puts `next` at `old`'s place among its parent's children: the scene keeps the order a reload would give it. */
function replaceChild(old: THREE.Object3D, next: THREE.Object3D): void {
  const parent = old.parent!;
  const at = parent.children.indexOf(old);
  parent.remove(old);
  parent.add(next);
  parent.children.splice(parent.children.length - 1, 1);
  parent.children.splice(at, 0, next);
}

/**
 * Frees a build: its watchers and what it tracked. With `retired` (a root out of the scene), also
 * the geometries and instance buffers of that root that the scene no longer draws: builders do not
 * track every one. Materials, textures and programs others use stay: a material's dispose releases
 * its programs, and three deletes a program only when no material uses it.
 */
function free(retired: { root: THREE.Object3D; scene: THREE.Object3D } | null, own: Own): void {
  own.dropWatchers();
  const done = new Set<unknown>();
  for (const m of own.made) {
    m.dispose();
    done.add(m);
  }
  if (!retired) return;
  const live = new Set<THREE.BufferGeometry>();
  retired.scene.traverse((o) => {
    const g = (o as THREE.Mesh).geometry;
    if (g) live.add(g);
  });
  retired.root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.geometry && !live.has(mesh.geometry) && !done.has(mesh.geometry)) {
      mesh.geometry.dispose();
      done.add(mesh.geometry);
    }
    if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).dispose();
  });
}
