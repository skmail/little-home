import {
  collectTextureBundleTransferables,
  generateProceduralTexturesRaw,
} from './textures';

self.onmessage = (e: MessageEvent<{ type: string }>) => {
  if (e.data?.type !== 'start') return;
  try {
    const bundle = generateProceduralTexturesRaw((pct, label) => {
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
