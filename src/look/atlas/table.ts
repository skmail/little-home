// The studio tabletop under the plate (src/scene/plateAndTable.ts): an unlit surface with an analytic
// shadow, so its colours are set here for each time of day, against light.exposure. sRGB hex.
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
