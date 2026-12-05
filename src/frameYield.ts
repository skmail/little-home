/** Resolves on the next animation frame, so the loader can paint between load steps. */
export function nextPaintFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/**
 * Time-sliced yield for long load loops: call it often; it only waits for the next frame once
 * `budgetMs` of work has run since the last wait. Phones repaint the loader at ~30 Hz or better
 * while the loop runs, instead of freezing for the whole loop.
 * `enabled = false` (capture mode) makes every call a no-op.
 */
export function createSliceYield(budgetMs: number, enabled: boolean): () => Promise<void> | null {
  let sliceStart = performance.now();
  return () => {
    if (!enabled || performance.now() - sliceStart < budgetMs) return null;
    return nextPaintFrame().then(() => {
      sliceStart = performance.now();
    });
  };
}

/** Resolves in a task after the next frame, so the work that follows does not delay that frame. */
export function afterNextFrame(): Promise<void> {
  return nextPaintFrame().then(() => new Promise((resolve) => setTimeout(resolve, 0)));
}
