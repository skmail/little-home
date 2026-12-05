// Dev only (look hot swap, hot.ts watchTextures): runs one texture generator again off the main
// thread, with the running effect stack, and sends the bytes back. Started by a plain path, so a
// build never emits it.
import { loadLayers } from './layer';
import './atlas/pbr';
import './atlas/texture';
import type { PbrId } from './atlas/pbr';
import type { TextureId } from './atlas/texture';
import { forgePbrSet } from '../scene/pbrMaterialForge';
import { drawTexture } from '../scene/textures';

self.onmessage = async (e: MessageEvent<{ job: number; id: string; effects: string[] }>) => {
  const { job, id, effects } = e.data;
  try {
    await loadLayers(effects, false);
    if (id.startsWith('pbr.')) {
      const raw = forgePbrSet(id as PbrId);
      self.postMessage({ job, result: raw }, { transfer: [raw.albedo.buffer, raw.normal.buffer, raw.pack.buffer] });
    } else {
      const maps = drawTexture(id as TextureId);
      const transfer = [maps.map.data.buffer, ...(maps.bump && maps.bump.data.buffer !== maps.map.data.buffer ? [maps.bump.data.buffer] : [])];
      self.postMessage({ job, result: maps }, { transfer });
    }
  } catch (err) {
    self.postMessage({ job, error: err instanceof Error ? err.message : String(err) });
  }
};
