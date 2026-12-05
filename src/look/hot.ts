// Hot swap of the look, dev only (docs/plan.md, step 2). The look-hot plugin (vite.config.ts)
// makes atlas and effect modules hot: an edit to one, or to a .glsl file it imports, re-runs only
// that module. Here the update is bracketed: layer.ts compares the entries before and after and
// rebuilds only what read a changed one. Callers sit inside `if (import.meta.hot)`, so a build
// drops this module.
import { beginLookSwap, currentEffects, endLookSwap, look, lookSwapDone, setEffects, watchLook } from './layer';
import { pbrSets, type PbrId } from './atlas/pbr';
import { refillPBRSet, type RawPBRCollection, type RawPBRMaterialData } from '../scene/pbrMaterialForge';
import { refillTexture, TEXTURE_PARTS, type ProceduralTextureSet, type TextureMaps } from '../scene/textures';

const LOOK_MODULE = /^\/src\/look\/(atlas|effects)\//;

export function installLookHotSwap(hot: NonNullable<ImportMeta['hot']>): void {
  hot.on('vite:beforeUpdate', (p) => {
    if (p.updates.some((u) => LOOK_MODULE.test(u.acceptedPath))) beginLookSwap();
  });
  hot.on('vite:afterUpdate', (p) => {
    if (!p.updates.some((u) => LOOK_MODULE.test(u.acceptedPath))) return;
    // Vite drops what a listener throws, so a failed swap says so here and reloads.
    try {
      const unwatched = endLookSwap();
      if (unwatched.length === 0) {
        lookSwapDone().catch((err) => {
          console.error('[look] hot swap failed: reloading', err);
          location.reload();
        });
        return;
      }
      console.info(`[look] no hot swap for ${unwatched.join(', ')}: reloading`);
    } catch (err) {
      console.error('[look] hot swap failed: reloading', err);
    }
    location.reload();
  });
}

// One repaint worker for the textures of one swap (repaintWorker.ts); a new one for the next swap
// imports the atlas files as they are then.
let repaint: { worker: Worker; left: number } | null = null;
let job = 0;

/** The generator of `id` run again in the repaint worker, with the running effect stack. */
function repaintInWorker<T>(id: string): Promise<T> {
  // A plain path, not new URL(): the build must not emit this dev-only worker.
  repaint ??= { worker: new Worker('/src/look/repaintWorker.ts', { type: 'module' }), left: 0 };
  const r = repaint;
  const n = ++job;
  r.left++;
  return new Promise<T>((ok, fail) => {
    const done = () => {
      r.worker.removeEventListener('message', onMessage);
      if (--r.left === 0) {
        r.worker.terminate();
        if (repaint === r) repaint = null;
      }
    };
    const onMessage = (e: MessageEvent<{ job: number; result?: T; error?: string }>) => {
      if (e.data.job !== n) return;
      done();
      if (e.data.error !== undefined) fail(new Error(`repaint ${id}: ${e.data.error}`));
      else ok(e.data.result as T);
    };
    r.worker.addEventListener('message', onMessage);
    r.worker.onerror = (e) => fail(new Error(`repaint worker: ${e.message}`));
    r.worker.postMessage({ job: n, id, effects: currentEffects() });
  });
}

/**
 * A changed texture generator or value runs the generator again in a worker; the bytes go into the
 * live textures with the rest of the swap.
 */
export function watchTextures(set: ProceduralTextureSet): void {
  for (const id of Object.keys(pbrSets) as PbrId[]) {
    const pbrSet = set.pbr[id.slice('pbr.'.length) as keyof RawPBRCollection];
    watchLook(
      () => look(id),
      (_, raw: RawPBRMaterialData) => refillPBRSet(pbrSet, raw),
      () => repaintInWorker<RawPBRMaterialData>(id)
    );
  }
  for (const t of Object.values(TEXTURE_PARTS).flat()) {
    watchLook(
      () => look(t.id),
      (_, maps: TextureMaps) => {
        refillTexture(set[t.map], maps.map);
        if (t.bump && maps.bump) refillTexture(set[t.bump], maps.bump);
      },
      () => repaintInWorker<TextureMaps>(t.id)
    );
  }
}

/** The page URL with `names` as ?effect= (none: no parameter). */
export function effectUrl(names: string[]): string {
  const params = new URLSearchParams(location.search);
  if (names.length) params.set('effect', names.join(','));
  else params.delete('effect');
  const query = params.toString();
  return `${location.pathname}${query ? `?${query}` : ''}${location.hash}`;
}

/**
 * Makes `names` the effect stack of the running game with no reload, keeps ?effect= in the URL (a
 * reload keeps the look) and tells the effect picker ('look:effects' event). Returns the stack it
 * replaced. When an id it changes has no watcher, it puts that stack back and returns the ids in
 * `unwatched`: only a reload can show the look.
 */
export async function showEffects(names: string[]): Promise<{ previous: string[]; unwatched: string[] }> {
  const r = await setEffects(names);
  if (r.unwatched.length > 0) {
    await setEffects(r.previous);
    return r;
  }
  history.replaceState(history.state, '', effectUrl(names));
  window.dispatchEvent(new CustomEvent('look:effects', { detail: names }));
  return r;
}
