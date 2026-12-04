import { renderFoliageEvent, type FoliageFamily, type FoliagePhase } from './foliageFoley';

export type FoleyJob = { family: FoliageFamily; phase: FoliagePhase; seed: number };

/** Renders the plant-rustle bank off the main thread, one sound per message, in job order. */
self.onmessage = (e: MessageEvent<{ sampleRate: number; jobs: FoleyJob[] }>) => {
  const { sampleRate, jobs } = e.data;
  for (let i = 0; i < jobs.length; i++) {
    const j = jobs[i];
    const samples = renderFoliageEvent(j.family, j.phase, j.seed, sampleRate);
    (self as unknown as Worker).postMessage({ index: i, samples }, [samples.buffer]);
  }
};
