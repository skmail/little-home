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

/** Registers an atlas area. Values are typed V; the keys stay literal, so they become ids. */
export function area<V>() {
  return <K extends string>(entries: Record<K, V>): Record<K, V> => {
    for (const k in entries) {
      if (registry.has(k)) throw new Error(`look: atlas id "${k}" is defined twice`);
      registry.set(k, entries[k]);
    }
    return entries;
  };
}

// Lazy: an effect's code loads only when ?effect names it, so the default load fetches nothing more.
const effectFiles = import.meta.glob<{ default: Layer }>('./effects/*.ts');
const PREFIX = './effects/';

/** The effect names, from the files in src/look/effects/. No list is kept anywhere else. */
export const EFFECT_NAMES = Object.keys(effectFiles)
  .map((p) => p.slice(PREFIX.length, -'.ts'.length))
  .sort();

export function effectNamesFromQuery(search: string): string[] {
  const v = new URLSearchParams(search).get('effect');
  return v ? v.split(',').map((s) => s.trim()).filter(Boolean) : [];
}

let stack: Layer[] = [];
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
