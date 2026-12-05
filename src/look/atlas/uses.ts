// Places in the scenes, each naming the material it uses. An effect can point one place at a
// different material without touching the material itself.
import { area } from '../layer';
import type { StoneId } from './stone';

export interface StoneUse {
  material: StoneId;
}

export const stoneUses = area<StoneUse>()({
  'river.fallRock': { material: 'stone.wetDark' }, // boulders in the falls and splash zone
  'river.bankRock': { material: 'stone.mossyGrey' }, // boulders along the banks
});

export type StoneUseId = keyof typeof stoneUses;
