// The studio tabletop under the plate (src/scene/plateAndTable.ts): an unlit surface with an analytic
// shadow, so its colours (sRGB hex, for each time of day, against light.exposure) and the shadow's
// shape are set here.
import { area } from '../layer';

export interface TableTone {
  /** In the open. */
  lit: number;
  /** Inside the plate's shadow. */
  shade: number;
  /** The occlusion right under the plate. */
  deep: number;
}

export interface TableTop {
  day: TableTone;
  dusk: TableTone;
  night: TableTone;
}

export const table = area<TableTop>()({
  'table.top': {
    day: { lit: 0xc1b4a4, shade: 0x707171, deep: 0x2c2b26 }, // lit = the reference backdrop
    dusk: { lit: 0x564450, shade: 0x2a2430, deep: 0x121016 },
    night: { lit: 0x101726, shade: 0x080c16, deep: 0x03050a },
  },
});

type Vec2 = [number, number];

/** The plate's analytic shadow on the table: a soft disc, or a disc swept along `reach`. */
export interface TableShadow {
  /** The disc's centre (x, z) under the day sun. */
  center: Vec2;
  /** The centre under the moon: the disc moves here as night comes. */
  nightCenter: Vec2;
  radius: number;
  /** Half the width of the soft edge. */
  softness: number;
  /**
   * A long shadow: the disc is swept from `center` to `center + reach` (x, z), away from a low sun.
   * [0, 0] is the plain disc (and adds nothing to the shader). It fades out as night comes.
   */
  reach: Vec2;
}

export const tableShadow = area<TableShadow>()({
  // Fit to the reference shadow edge.
  'table.shadow': { center: [-2.15, 2.05], nightCenter: [1.45, 2.15], radius: 10.1, softness: 1.15, reach: [0, 0] },
});
