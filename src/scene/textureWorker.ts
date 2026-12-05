import {
  collectTextureBundleTransferables,
  generateTexturePartRaw,
  type TexturePart,
} from './textures';
import { loadLayers } from '../look/layer';
import '../look/atlas/pbr';
import '../look/atlas/texture';

/** Generates one part of the procedural texture set (the loader runs one worker per part). */
self.onmessage = async (e: MessageEvent<{ type: string; part: TexturePart; effects: string[] }>) => {
  if (e.data?.type !== 'start') return;
  try {
    await loadLayers(e.data.effects, false);
    const bundle = generateTexturePartRaw(e.data.part, (pct, label) => {
      self.postMessage({ type: 'progress', pct, label });
    });
    const transferables = collectTextureBundleTransferables(bundle);
    (self as unknown as Worker).postMessage({ type: 'done', bundle }, transferables);
  } catch (err) {
    self.postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
