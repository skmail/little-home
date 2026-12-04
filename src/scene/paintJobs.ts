import { PaintCanvas } from './paintCanvas';
import { paintBoardConcrete, paintInteriorWall, paintWarmOakInterior, paintWeatherStreak } from './modernPaint';
import { paintOakBark } from './oakBarkPaint';
import type { SceneVariant } from './params';
import { ROCKET_HULL_ROWS, paintHatchSteel, paintRocketFins, paintRocketHullRows } from './rocketPaint';
import { paintTerrainGroundMap, setTerrainVariant } from './terrain';

/**
 * Texture paintings that can run off the main thread. A job is plain data (it crosses to the worker);
 * runPaintJob paints the same pixels on either thread, so the main thread can fall back to it.
 */
export type PaintJob =
  | {
      // The hull is the heaviest painting (~0.8 s), so its two halves are separate jobs.
      type: 'rocketHullTop' | 'rocketHullBottom' | 'rocketFins' | 'hatchSteel' | 'boardConcrete' | 'weatherStreak' | 'warmOakInterior' | 'interiorWall' | 'oakBark';
    }
  | { type: 'terrainGround'; variant: SceneVariant };

export function runPaintJob(job: PaintJob): PaintCanvas[] {
  switch (job.type) {
    case 'rocketHullTop': return paintRocketHullRows(0, ROCKET_HULL_ROWS / 2);
    case 'rocketHullBottom': return paintRocketHullRows(ROCKET_HULL_ROWS / 2, ROCKET_HULL_ROWS);
    case 'rocketFins': return paintRocketFins();
    case 'hatchSteel': return paintHatchSteel();
    case 'boardConcrete': return paintBoardConcrete();
    case 'weatherStreak': return paintWeatherStreak();
    case 'warmOakInterior': return paintWarmOakInterior();
    case 'interiorWall': return paintInteriorWall();
    case 'oakBark': return paintOakBark();
    case 'terrainGround':
      setTerrainVariant(job.variant);
      return [paintTerrainGroundMap()];
  }
}

/**
 * The paintings a scene variant uses, heaviest first: the terrain's ground map (~100 ms) and the oak
 * bark (~20 ms) in every variant, the rocket and the building in modern only.
 */
export function paintJobsForVariant(variant: SceneVariant): PaintJob[] {
  const ground: PaintJob = { type: 'terrainGround', variant };
  const bark: PaintJob = { type: 'oakBark' };
  if (variant !== 'modern') return [ground, bark];
  return [
    { type: 'rocketHullTop' },
    { type: 'rocketHullBottom' },
    ground,
    bark,
    { type: 'rocketFins' },
    { type: 'warmOakInterior' },
    { type: 'boardConcrete' },
    { type: 'hatchSteel' },
    { type: 'interiorWall' },
    { type: 'weatherStreak' },
  ];
}
