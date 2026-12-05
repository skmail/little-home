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

/** Registers an atlas area. Values are typed V; the keys stay literal, so they become ids. */
export function area<V>() {
  return <K extends string>(entries: Record<K, V>): Record<K, V> => {
    for (const k in entries) {
      // A hot update re-runs the area's module, which defines its ids again, once each.
      const again = import.meta.env.DEV && swap !== null && !swap.defined.has(k);
      if (registry.has(k) && !again) throw new Error(`look: atlas id "${k}" is defined twice`);
      if (import.meta.env.DEV) swap?.defined.add(k);
      registry.set(k, entries[k]);
    }
    return entries;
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
  stack = await Promise.all(
    names.map(async (name) => {
      const load = effectFiles[`${PREFIX}${name}.ts`];
      if (!load) {
        throw new Error(`?effect=${name}: no file src/look/effects/${name}.ts (have: ${EFFECT_NAMES.join(', ') || 'none'})`);
      }
      return (await load()).default;
    })
  );
  stackNames = names;
  resolved.clear();
  if (checkIds) {
    stack.forEach((l, i) => {
      for (const id of Object.keys(l)) {
        if (!registry.has(id)) throw new Error(`effect "${names[i]}": unknown atlas id "${id}"`);
      }
    });
  }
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

/** The entry for `id`: the atlas default with every layer merged over it, in order. */
export function look<K extends Id>(id: K): Atlas[K] {
  if (import.meta.env.DEV) {
    everRead.add(id);
    reading?.add(id);
  }
  const base = registry.get(id);
  if (base === undefined) throw new Error(`look: unknown atlas id "${id}" (is its area imported here?)`);
  if (stack.length === 0) return base as Atlas[K];
  let r = resolved.get(id);
  if (r === undefined) {
    r = base;
    for (const l of stack) {
      const o = l[id];
      if (o !== undefined) r = merge(r, o);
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
  apply: (value: unknown) => void;
  /** The atlas ids the last read() looked up. */
  ids: Set<string>;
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
 * up has changed. Call it inside `if (import.meta.hot)`, so a build drops it with its closures.
 */
export function watchLook<T>(read: () => T, apply: (value: T) => void): void {
  const w: Watcher = { read, apply: apply as (value: unknown) => void, ids: new Set() };
  track(w);
  watchers.push(w);
}

/** Dev only: before a hot update re-runs atlas or effect modules. */
export function beginLookSwap(): void {
  swap ??= { registry: new Map(registry), stack: [...stack], defined: new Set() };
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
 * only the watchers that read one. Returns the changed ids that were read, but by no watcher:
 * the caller reloads the page for those, as nothing else can apply them. `log` names what rebuilt.
 */
export function endLookSwap(log = true): string[] {
  if (swap === null) return [];
  const before = swap;
  swap = null;
  const changed = [...registry.keys()].filter(
    (id) =>
      !same(before.registry.get(id), registry.get(id)) ||
      // The panel's layer can join the stack during the swap, so before.stack may be shorter.
      stack.some((l, i) => !same(before.stack[i]?.[id as Id], l[id as Id]))
  );
  if (changed.length === 0) return [];
  resolved.clear();
  const hit = watchers.filter((w) => changed.some((id) => w.ids.has(id)));
  const unwatched = changed.filter((id) => everRead.has(id) && !hit.some((w) => w.ids.has(id)));
  if (unwatched.length > 0) return unwatched;
  for (const w of hit) w.apply(track(w));
  if (log) console.info(`[look] hot swap: ${changed.join(', ')} (${hit.length} rebuilt)`);
  return [];
}

// ---------------------------------------------------------------------------------------------
// Look panel (dev only, panel.ts). Its edits are one more layer, above the effects. A change goes
// through the hot-swap path: the stack changes inside a swap, and the watchers that read a changed
// id run again. Nothing calls these outside `if (import.meta.hot)`, so a build drops them.

/** The panel layer's index in the stack; -1 until the first edit. */
let panelAt = -1;

/** Dev only: sets the panel's layer. Returns the changed ids that no watcher applies (see endLookSwap). */
export function setPanelLayer(layer: Layer): string[] {
  // Inside a Vite update the swap is already open: its endLookSwap sees this change too.
  const own = swap === null;
  if (own) beginLookSwap();
  if (panelAt < 0) {
    panelAt = stack.length;
    stack.push(layer);
    stackNames.push(''); // never an effect file name, so swapLayer never replaces it
  } else {
    stack[panelAt] = layer;
  }
  // Quiet: a slider drag would log every frame.
  return own ? endLookSwap(false) : [];
}

/** Dev only: the ids this thread has looked up, in first-read order. */
export function readIds(): Id[] {
  return [...everRead] as Id[];
}

/** Dev only: `id` as the layers below the panel resolve it (what a panel row resets to). Not recorded as a read. */
export function lookBelowPanel<K extends Id>(id: K): Atlas[K] {
  let r = registry.get(id);
  stack.forEach((l, i) => {
    if (i !== panelAt && l[id] !== undefined) r = merge(r, l[id]);
  });
  return r as Atlas[K];
}

/** Dev only: the last effect named in ?effect (the panel can save into it), or null. */
export function topEffect(): { name: string; layer: Layer } | null {
  const i = (panelAt < 0 ? stack.length : panelAt) - 1;
  return i < 0 ? null : { name: stackNames[i], layer: stack[i] };
}

/** Dev only: `over` merged onto `base`, id by id, as the stack would merge them. */
export function mergeLayers(base: Layer, over: Layer): Layer {
  const out: Record<string, unknown> = { ...base };
  for (const [id, v] of Object.entries(over)) out[id] = id in base ? merge(base[id as Id], v) : v;
  return out as Layer;
}
