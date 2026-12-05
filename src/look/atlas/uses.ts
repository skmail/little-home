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
  'house.wall': { material: 'stone.fieldstoneWall' }, // house and mill bodies, gables
  'village.sculptedWall': { material: 'stone.tintedFieldstone' }, // chimneys, wheel pit, castle keep, stairs
  'chimney.rim': { material: 'stone.mossyFieldstone' }, // the rim on a chimney top
  'village.trim': { material: 'stone.dressedLimestone' }, // quoins, keystones, rubble
  'mill.streamRock': { material: 'stone.dampBoulder' }, // culvert and tailrace stones
  'yard.steppingStone': { material: 'stone.flatFieldRock' }, // courtyard stepping stones
  'bridge.masonry': { material: 'stone.wetAshlar' }, // stone bridge, orbit camera
  'bridge.masonryWalk': { material: 'stone.wetAshlarFine' }, // stone bridge, walk mode
  'castle.coping': { material: 'stone.limestoneSlab' }, // copings, curbs, spouts, voussoirs
  'castle.crag': { material: 'stone.coolGranite' }, // cliff outcrops at the gateway
  'castle.stepRock': { material: 'stone.buriedFieldRock' }, // stepping rocks on the gateway trail
  'mountain.rock': { material: 'stone.tintedCrag' }, // the train mountain
  'tunnel.portal': { material: 'stone.warmAshlar' }, // tunnel portals
  'tunnel.voussoir': { material: 'stone.ochreAshlar' }, // portal arch stones
  'trestle.pier': { material: 'stone.buffAshlar' }, // track bridge piers
  'rocket.crag': { material: 'stone.charcoalGranite' }, // crag boulders under the rocket
  'rocket.step': { material: 'stone.brownFieldRock' }, // steps down from the rocket
  'modern.steppingStone': { material: 'stone.greyFieldRock' }, // stepping stones to the bridge
});

export type StoneUseId = keyof typeof stoneUses;
