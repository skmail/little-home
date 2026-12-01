import {
  generateProceduralTexturesRaw,
  hydrateProceduralTextures,
  type ProceduralTextureSet,
  type RawProceduralTextureBundle,
} from './textures';

/**
 * Generates ALL procedural textures & PBR triplets off-screen inside a dedicated Web Worker
 * (using OffscreenCanvas + zero-copy ArrayBuffer transfer), keeping the main thread 100% fluid
 * at 60 FPS during the loading screen! Automatically falls back to main-thread generation if
 * Workers or OffscreenCanvas 2D are unavailable.
 */
export async function createProceduralTexturesAsync(
  onProgress?: (pct: number, label: string) => void,
  maxAniso = 8
): Promise<ProceduralTextureSet> {
  const canOffscreenWorker =
    typeof Worker !== 'undefined' &&
    typeof OffscreenCanvas !== 'undefined' &&
    (() => {
      try {
        return Boolean(new OffscreenCanvas(2, 2).getContext('2d'));
      } catch {
        return false;
      }
    })();

  if (!canOffscreenWorker) {
    const raw = generateProceduralTexturesRaw(onProgress);
    return hydrateProceduralTextures(raw, maxAniso);
  }

  return new Promise<ProceduralTextureSet>((resolve) => {
    let worker: Worker | null = null;
    const fallbackToMain = () => {
      try { worker?.terminate(); } catch { /* ignore */ }
      worker = null;
      const raw = generateProceduralTexturesRaw(onProgress);
      resolve(hydrateProceduralTextures(raw, maxAniso));
    };

    try {
      worker = new Worker(new URL('./textureWorker.ts', import.meta.url), { type: 'module' });
    } catch {
      fallbackToMain();
      return;
    }

    worker.onmessage = (
      e: MessageEvent<
        | { type: 'progress'; pct: number; label: string }
        | { type: 'done'; bundle: RawProceduralTextureBundle }
        | { type: 'error'; message: string }
      >
    ) => {
      const msg = e.data;
      if (msg.type === 'progress') {
        onProgress?.(msg.pct, msg.label);
      } else if (msg.type === 'done') {
        try { worker?.terminate(); } catch { /* ignore */ }
        worker = null;
        resolve(hydrateProceduralTextures(msg.bundle, maxAniso));
      } else {
        fallbackToMain();
      }
    };
    worker.onerror = () => fallbackToMain();
    worker.postMessage({ type: 'start' });
  });
}
