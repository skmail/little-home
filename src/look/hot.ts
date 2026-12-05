// Hot swap of the look, dev only (docs/plan.md, step 2). The look-hot plugin (vite.config.ts)
// makes atlas and effect modules hot: an edit to one, or to a .glsl file it imports, re-runs only
// that module. Here the update is bracketed: layer.ts compares the entries before and after and
// rebuilds only what read a changed one. Callers sit inside `if (import.meta.hot)`, so a build
// drops this module.
import { beginLookSwap, endLookSwap, look, watchLook } from './layer';
import { pbr } from './atlas/pbr';
import { refillPBRSet, type RawPBRCollection } from '../scene/pbrMaterialForge';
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
  for (const id of Object.keys(pbr) as (keyof typeof pbr)[]) {
    const pbrSet = set.pbr[id.slice('pbr.'.length) as keyof RawPBRCollection];
    watchLook(() => look(id), (t) => refillPBRSet(pbrSet, t.generator(t.size)));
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
