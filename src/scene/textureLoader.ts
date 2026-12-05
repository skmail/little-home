import {
  generateProceduralTexturesRaw,
  hydrateProceduralTextures,
  type ProceduralTextureSet,
  type RawProceduralTextureBundle,
  type RawTexturePart,
  type TexturePart,
} from './textures';
import { effectNamesFromQuery } from '../look/layer';

/**
 * Generates ALL procedural textures & PBR triplets off-screen inside Web Workers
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

  // Five workers, one per independent part, run at once. Progress: each part reports the loader
  // percentage of its own stage range (masonry 0.02-0.20, roof & timber 0.20-0.35, nature 0.35-0.58,
  // pbr stone 0.58-0.79, pbr wood 0.79-1); the shown value is the sum of the work done in every
  // range, with the label of the latest stage reached.
  const parts: { part: TexturePart; from: number }[] = [
    { part: 'masonry', from: 0 },
    { part: 'roofTimber', from: 0.2 },
    { part: 'nature', from: 0.35 },
    { part: 'pbr', from: 0.58 },
    { part: 'pbrWood', from: 0.79 },
  ];
  return new Promise<ProceduralTextureSet>((resolve) => {
    const workers: Worker[] = [];
    const results: RawTexturePart[] = [];
    const done = parts.map(() => 0);
    let shown = 0;
    let settled = false;
    const stopAll = () => {
      for (const w of workers) {
        try { w.terminate(); } catch { /* ignore */ }
      }
    };
    const fallbackToMain = () => {
      if (settled) return;
      settled = true;
      stopAll();
      const raw = generateProceduralTexturesRaw(onProgress);
      resolve(hydrateProceduralTextures(raw, maxAniso));
    };

    let left = parts.length;
    parts.forEach(({ part, from }, i) => {
      if (settled) return;
      let worker: Worker;
      try {
        worker = new Worker(new URL('./textureWorker.ts', import.meta.url), { type: 'module' });
      } catch {
        fallbackToMain();
        return;
      }
      workers.push(worker);
      worker.onmessage = (
        e: MessageEvent<
          | { type: 'progress'; pct: number; label: string }
          | { type: 'done'; bundle: RawTexturePart }
          | { type: 'error'; message: string }
        >
      ) => {
        if (settled) return;
        const msg = e.data;
        if (msg.type === 'progress') {
          done[i] = Math.max(done[i], msg.pct - from);
          const pct = done.reduce((a, b) => a + b, 0);
          if (pct > shown) {
            shown = pct;
            onProgress?.(pct, msg.label);
          }
        } else if (msg.type === 'done') {
          try { worker.terminate(); } catch { /* ignore */ }
          results[i] = msg.bundle;
          if (--left === 0) {
            settled = true;
            // The PBR collection arrives in halves: join them, then the maps.
            const pbr = Object.assign({}, ...results.map((r) => r.pbr ?? {}));
            resolve(hydrateProceduralTextures({ ...Object.assign({}, ...results), pbr } as RawProceduralTextureBundle, maxAniso));
          }
        } else {
          fallbackToMain();
        }
      };
      worker.onerror = () => fallbackToMain();
      worker.postMessage({ type: 'start', part, effects: effectNamesFromQuery(self.location.search) });
    });
  });
}
