// Hot swap of the look, dev only (docs/plan.md, step 2). The look-hot plugin (vite.config.ts)
// makes atlas and effect modules hot: an edit to one, or to a .glsl file it imports, re-runs only
// that module. Here the update is bracketed: layer.ts compares the entries before and after and
// rebuilds only what read a changed one. Callers sit inside `if (import.meta.hot)`, so a build
// drops this module.
import { beginLookSwap, endLookSwap, look, setEffects, watchLook } from './layer';
import { mossyRoofPbr, pbr, type PbrId } from './atlas/pbr';
import { forgePbrSet, refillPBRSet, type RawPBRCollection } from '../scene/pbrMaterialForge';
import { drawTexture, refillTexture, TEXTURE_PARTS, type ProceduralTextureSet } from '../scene/textures';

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
      if (unwatched.length === 0) return;
      console.info(`[look] no hot swap for ${unwatched.join(', ')}: reloading`);
    } catch (err) {
      console.error('[look] hot swap failed: reloading', err);
    }
    location.reload();
  });
}

/** A changed texture generator or value runs the generator again here, on the main thread, into the live textures. */
export function watchTextures(set: ProceduralTextureSet): void {
  for (const id of [...Object.keys(pbr), ...Object.keys(mossyRoofPbr)] as PbrId[]) {
    const pbrSet = set.pbr[id.slice('pbr.'.length) as keyof RawPBRCollection];
    watchLook(() => look(id), () => refillPBRSet(pbrSet, forgePbrSet(id)));
  }
  for (const t of Object.values(TEXTURE_PARTS).flat()) {
    watchLook(
      () => look(t.id),
      () => {
        const maps = drawTexture(t.id);
        refillTexture(set[t.map], maps.map);
        if (t.bump && maps.bump) refillTexture(set[t.bump], maps.bump);
      }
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
