// The look system: an atlas of named entries (shader chunks, post passes, texture generators,
// materials, uses) and layers (effects) that override any entry by id. `?effect=a,b` stacks layers;
// the later one wins per key. Everything resolves once, during the build: look() returns plain
// atlas objects and nothing here runs in the frame loop.
//
// Worker-safe: no DOM, no scene objects. Atlas areas register themselves on import, so a worker
// imports only the areas it reads (the texture worker imports atlas/pbr) and not the whole atlas.
import type { Atlas } from './atlas';

export type Id = keyof Atlas;

/** Plain objects merge key by key; anything else (numbers, arrays, functions, three objects) replaces. */
export type DeepPartial<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly unknown[]
    ? T
    : T extends object
      ? { [K in keyof T]?: DeepPartial<T[K]> }
      : T;

/**
 * An effect file's default export: `export default { ... } satisfies Layer`. Wrong ids or keys are
 * tsc errors. Effects import only types (`import type`), never app code: a runtime import from an
 * effect makes the bundler split that module out of the main chunk.
 */
export type Layer = { [K in Id]?: DeepPartial<Atlas[K]> };


const registry = new Map<string, unknown>();

/** Dev only: open while a hot update re-runs atlas and effect modules (see beginLookSwap). */
let swap: { registry: Map<string, unknown>; stack: Layer[]; defined: Set<string> } | null = null;

/**
 * An entry that names another entry of its area as its base and gives only the keys that differ.
 * look() merges it over the resolved base, by the same rules as a layer.
 */
export type Extends<V, K extends string> = DeepPartial<V> & { extends: K };

/** Registers an atlas area. Values are typed V; the keys stay literal, so they become ids. */
export function area<V>() {
  return <K extends string>(entries: Record<K, V | Extends<V, NoInfer<K>>>): Record<K, V> => {
    for (const k in entries) {
      // A hot update re-runs the area's module, which defines its ids again, once each.
      const again = import.meta.env.DEV && swap !== null && !swap.defined.has(k);
      if (registry.has(k) && !again) throw new Error(`look: atlas id "${k}" is defined twice`);
      if (import.meta.env.DEV) swap?.defined.add(k);
      registry.set(k, entries[k]);
    }
    // look() resolves every `extends`, so a reader only ever sees full entries.
    return entries as Record<K, V>;
  };
}

// Lazy: an effect's code loads only when ?effect names it, so the default load fetches nothing more.
const effectFiles = import.meta.glob<{ default: Layer }>('./effects/*.ts');
const PREFIX = './effects/';

/** The effect names, from the files in src/look/effects/. No list is kept anywhere else. */
// Pure: a worker that imports a builder for its geometry (the sculpt worker, trainTrack) then drops
// this module and the effect files with it.
export const EFFECT_NAMES = /* @__PURE__ */ Object.keys(effectFiles)
  .map((p) => p.slice(PREFIX.length, -'.ts'.length))
  .sort();

export function effectNamesFromQuery(search: string): string[] {
  const v = new URLSearchParams(search).get('effect');
  return v ? v.split(',').map((s) => s.trim()).filter(Boolean) : [];
}

let stack: Layer[] = [];
let stackNames: string[] = [];
const resolved = new Map<string, unknown>();

/**
 * Loads the named effects as the layer stack. `checkIds` is for the main thread, which registers
 * every area; a worker registers only its own areas, so it skips the check.
 */
export async function loadLayers(names: string[], checkIds = true): Promise<void> {
  if (names.length === 0) return;
  stack = await loadEffects(names, checkIds);
  stackNames = names;
  resolved.clear();
}

async function loadEffects(names: string[], checkIds: boolean): Promise<Layer[]> {
  const layers = await Promise.all(
    names.map(async (name) => {
      const load = effectFiles[`${PREFIX}${name}.ts`];
      if (!load) {
        throw new Error(`?effect=${name}: no file src/look/effects/${name}.ts (have: ${EFFECT_NAMES.join(', ') || 'none'})`);
      }
      return (await load()).default;
    })
  );
  if (checkIds) {
    layers.forEach((l, i) => {
      for (const id of Object.keys(l)) {
        if (!registry.has(id)) throw new Error(`effect "${names[i]}": unknown atlas id "${id}"`);
      }
    });
  }
  return layers;
}

function isPlain(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
}

type Fn = (...args: unknown[]) => unknown;

/**
 * A function that replaces a function gets the replaced one as its last argument (`base`), so an
 * effect can wrap a default without importing app code. That matters for the bundle: an effect
 * that imports an app module makes the bundler split that module out of the main chunk.
 */
function merge(base: unknown, over: unknown): unknown {
  if (typeof over === 'function' && typeof base === 'function') {
    const o = over as Fn;
    const b = base as Fn;
    return (...args: unknown[]) => o(...args, b);
  }
  if (!isPlain(base) || !isPlain(over)) return over;
  const out: Record<string, unknown> = { ...base };
  for (const k of Object.keys(over)) {
    const v = over[k];
    if (v !== undefined) out[k] = merge(base[k], v);
  }
  return out;
}

/** `over` merged onto `base` by the layer rules, for an entry that holds its own partial values (foliage `variants`). */
export function mergeLook<T>(base: T, over: DeepPartial<T>): T {
  return merge(base, over) as T;
}

function extendsOf(v: unknown): Id | undefined {
  return isPlain(v) && typeof v.extends === 'string' ? (v.extends as Id) : undefined;
}

/**
 * The entry for `id`: the atlas default with every layer merged over it, in order. An entry with
 * `extends` is merged over its resolved base, so a layer that changes the base changes it too.
 */
export function look<K extends Id>(id: K): Atlas[K] {
  if (import.meta.env.DEV) {
    // A cached entry skips the look() of its base, so the bases of the chain are recorded here.
    for (let k: string | undefined = id; k !== undefined; k = extendsOf(registry.get(k))) {
      everRead.add(k);
      reading?.add(k);
    }
  }
  const base = registry.get(id);
  if (base === undefined) throw new Error(`look: unknown atlas id "${id}" (is its area imported here?)`);
  const from = extendsOf(base);
  if (stack.length === 0 && from === undefined) return base as Atlas[K];
  let r = resolved.get(id);
  if (r === undefined) {
    r = base;
    for (const l of stack) {
      const o = l[id];
      if (o !== undefined) r = merge(r, o);
    }
    if (from !== undefined) {
      const { extends: _, ...own } = r as Record<string, unknown>;
      r = merge(look(from), own);
    }
    resolved.set(id, r);
  }
  return r as Atlas[K];
}

/** Ids whose entries are GLSL text, so only those can be #included. */
type GlslId = { [K in Id]: Atlas[K] extends string ? K : never }[Id];

/**
 * Resolves `#include "glsl.x"` lines against the atlas, so an effect can replace one chunk.
 * The whole line becomes the chunk text, which keeps its own indentation. three's own
 * `#include <chunk>` lines are left for three.
 */
export function glsl(source: string): string {
  return source.replace(/\n$/, '').replace(/^[ \t]*#include "([\w.]+)"[ \t]*$/gm, (_, id: string) => {
    const chunk = look(id as GlslId);
    if (typeof chunk !== 'string') throw new Error(`glsl: atlas id "${id}" is not GLSL text`);
    return glsl(chunk);
  });
}

// ---------------------------------------------------------------------------------------------
// Hot swap (dev only). The look-hot plugin (vite.config.ts) makes each atlas area accept its own
// update and this file accept its effects; hot.ts brackets the update with beginLookSwap /
// endLookSwap. A build drops all of this: the callers sit inside `if (import.meta.hot)`.

interface Watcher {
  read: () => unknown;
  apply: (value: unknown, prepared: unknown) => void;
  /** Work that does not touch the live objects (a worker, a new render target); its result goes to apply. */
  prepare?: (value: unknown) => Promise<unknown>;
  /** The atlas ids the last read() looked up. */
  ids: Set<string>;
  /** The value on the live objects now: a swap puts it back after each compile slice. */
  value: unknown;
  /** apply can change a program (watchProgram): a swap compiles its programs before the switch. */
  program: boolean;
}

const watchers: Watcher[] = [];
/** Every id this thread has looked up. A changed id outside it affects nothing yet. */
const everRead = new Set<string>();
/** The ids the running read() looks up, or null outside a read. */
let reading: Set<string> | null = null;

function track(w: Watcher): unknown {
  const outer = reading;
  reading = w.ids = new Set();
  try {
    return w.read();
  } finally {
    reading = outer;
  }
}

/**
 * Dev only. `read` builds a value from atlas entries; `apply` puts a new value on the live
 * objects. After a hot update, `apply(read())` runs again only when an entry that `read` looked
 * up has changed. Heavy work goes in `prepare`: it runs first, while the old look stays on screen,
 * and its result is apply's second argument. Call it inside `if (import.meta.hot)`, so a build
 * drops it with its closures.
 */
export function watchLook<T, P = undefined>(read: () => T, apply: (value: T, prepared: P) => void, prepare?: (value: T) => Promise<P>): void {
  addWatcher({ read, apply: apply as Watcher['apply'], prepare: prepare as Watcher['prepare'], ids: new Set(), value: undefined, program: false });
}

/**
 * Dev only: watchLook for an apply that can change a program (shader text, a key, a define). A swap
 * compiles the new programs first, while the old look stays on screen: in each compile slice it puts
 * the new value on the live objects, compiles, and puts the old value back, all in one task. So
 * `apply` must be a pure setter: applying the older value again gives the older look back. It must
 * not dispose a material (that drops the programs the old look still draws with), and it changes the
 * values of a shader's custom uniforms in place: on a return to an earlier program, three hands it
 * the uniform objects of the material's last compile. Shader text and every value it is built from
 * must reach the program key (ShaderMaterial text does by itself; onBeforeCompile text needs
 * customProgramCacheKey). A change that is only values does not need this: use watchLook.
 */
export function watchProgram<T>(read: () => T, apply: (value: T) => void): void {
  addWatcher({ read, apply: apply as Watcher['apply'], ids: new Set(), value: undefined, program: true });
}

function addWatcher(w: Watcher): void {
  w.value = track(w);
  watchers.push(w);
}

const afterApply: (() => void)[] = [];

/**
 * Dev only: `fn` runs after each batch of applies (the swap, and the new and the old look of each
 * compile slice), for objects that copy a watched one. Call it inside `if (import.meta.hot)`.
 */
export function onLookApply(fn: () => void): void {
  afterApply.push(fn);
}

/**
 * Dev only: call it before a section's build and the result after it (dev/hotSection.ts). That gives
 * a function that removes the watchers and onLookApply hooks the build added, so a hot rebuild of the
 * section takes the old section's out with its materials. Nothing else adds watchers during a build.
 */
export function collectWatchers(): () => () => void {
  const w0 = watchers.length;
  const a0 = afterApply.length;
  return () => {
    const own = new Set<unknown>([...watchers.slice(w0), ...afterApply.slice(a0)]);
    return () => {
      for (const list of [watchers, afterApply] as unknown[][]) {
        for (let i = list.length - 1; i >= 0; i--) if (own.has(list[i])) list.splice(i, 1);
      }
    };
  };
}

/** Dev only: one swap's new look, as the commit sees it. */
export interface LookSwap {
  /** Runs the watchers' prepare work (workers, programs of new scenes), while the old look stays on screen. */
  prepare(): Promise<void>;
  /** True when a watcher of the swap can change a program (watchProgram). */
  programs: boolean;
  /**
   * Runs `fn` with the new values of the program watchers on the live objects and puts the old
   * values back before it returns, so no frame sees them: `fn` compiles the new programs.
   */
  rehearse(fn: () => void): void;
  /** Puts the whole new look on the live objects, in this task. */
  apply(): void;
}

/**
 * Dev only: how the watchers' changes reach the screen. The default applies them at once; main.ts
 * sets one that compiles the new programs while the old look stays on screen, then applies them.
 */
let commit: (swap: LookSwap) => Promise<void> = async (swap) => {
  await swap.prepare();
  swap.apply();
};
export function setLookCommit(c: (swap: LookSwap) => Promise<void>): void {
  commit = c;
}

// The swaps in flight, one after the other.
let swapDone: Promise<void> = /* @__PURE__ */ Promise.resolve();

/** Dev only: resolves when the look of the last swap is on screen; rejects when that swap failed. */
export function lookSwapDone(): Promise<void> {
  return swapDone;
}

/** Dev only: before a hot update re-runs atlas or effect modules. */
export function beginLookSwap(): void {
  swap ??= { registry: new Map(registry), stack: [...stack], defined: new Set() };
}

// One stack change at a time: a variant's undo starts one without waiting, and the next view starts another.
let effectsQueue: Promise<unknown> = Promise.resolve();

/**
 * Dev only: makes `names` the layer stack of the running game, with no reload. It takes the path
 * of a hot update: the watchers of every id whose value changed run again. Returns the stack it
 * replaced, and the changed ids that no watcher can apply (the caller reloads for those).
 */
export function setEffects(names: string[]): Promise<{ previous: string[]; unwatched: string[] }> {
  const run = effectsQueue.then(async () => {
    const layers = await loadEffects(names, true);
    const previous = stackNames;
    beginLookSwap();
    stack = layers;
    stackNames = [...names];
    const unwatched = endLookSwap();
    await swapDone;
    return { previous, unwatched };
  });
  effectsQueue = run.catch(() => undefined);
  return run;
}

/** Dev only: the names of the running effect stack (a repaint worker loads the same). */
export function currentEffects(): string[] {
  return [...stackNames];
}

/** Dev only: the new layer of a loaded effect whose file changed (the look-hot plugin's accept() calls it). */
export function swapLayer(name: string, layer: Layer): void {
  stackNames.forEach((n, i) => {
    if (n === name) stack[i] = layer;
  });
}

/**
 * Atlas values are equal when their data is. A function is the same while its source text is
 * (a re-run module makes new function objects); a change only to a module constant that a
 * function reads is not seen, so save the function too.
 */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'function' && typeof b === 'function') return a.toString() === b.toString();
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => same(x[k], y[k]));
}

/**
 * Dev only: after the update. Finds the ids whose default or layer value changed and runs again
 * only the watchers that read one, through the commit: their prepare work, the new programs
 * (LookSwap.rehearse), then every apply in one task (lookSwapDone() says when it is on screen). Returns the changed ids that were read, but
 * by no watcher: the caller reloads the page for those, as nothing else can apply them.
 */
export function endLookSwap(): string[] {
  if (swap === null) return [];
  const before = swap;
  swap = null;
  // The layers' values for an id, in order; the stack itself may have changed (setEffects).
  const layerValues = (layers: Layer[], id: string) => layers.map((l) => l[id as Id]).filter((v) => v !== undefined);
  const changed = [...registry.keys()].filter(
    (id) => !same(before.registry.get(id), registry.get(id)) || !same(layerValues(before.stack, id), layerValues(stack, id))
  );
  if (changed.length === 0) return [];
  resolved.clear();
  const hit = watchers.filter((w) => changed.some((id) => w.ids.has(id)));
  const unwatched = changed.filter((id) => everRead.has(id) && !hit.some((w) => w.ids.has(id)));
  if (unwatched.length > 0) return unwatched;
  // Read now: the stack may change again before the swap runs.
  const values = hit.map(track);
  const run = async () => {
    let prepared: unknown[] = [];
    const programs = hit.flatMap((w, i) => (w.program ? [{ w, value: values[i] }] : []));
    await commit({
      async prepare() {
        prepared = await Promise.all(hit.map((w, i) => w.prepare?.(values[i])));
      },
      programs: programs.length > 0,
      rehearse(fn) {
        for (const p of programs) p.w.apply(p.value, undefined);
        for (const f of afterApply) f();
        try {
          fn();
        } finally {
          for (let i = programs.length - 1; i >= 0; i--) programs[i].w.apply(programs[i].w.value, undefined);
          for (const f of afterApply) f();
        }
      },
      // All applies in one task, so no frame shows half of the new look.
      apply() {
        for (let i = 0; i < hit.length; i++) {
          hit[i].apply(values[i], prepared[i]);
          hit[i].value = values[i];
        }
        for (const f of afterApply) f();
      },
    });
    console.info(`[look] hot swap: ${changed.join(', ')} (${hit.length} rebuilt)`);
  };
  swapDone = swapDone.catch(() => undefined).then(run);
  return [];
}
