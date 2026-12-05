// Places in the scenes, each naming the material it uses. An effect can point one place at a
// different material without touching the material itself.
import { area } from '../layer';
import type { MetalId } from './metal';
import type { RoofId } from './roof';
import type { StoneId } from './stone';
import type { WoodId } from './wood';

export interface Use<M extends string> {
  material: M;
}

/** Places built with a triplanar material (stone, roofs). */
export const triplanarUses = area<Use<StoneId | RoofId>>()({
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
  'house.roof': { material: 'roof.mossySlab' }, // main house roof (golden eaves)
  'cottage.roof': { material: 'roof.paleSlab' }, // farmhouse and watermill roofs (emerald eaves)
});

export type TriplanarUseId = keyof typeof triplanarUses;

/** Places built with a plain standard material (wood, metal). */
export const standardUses = area<Use<WoodId | MetalId>>()({
  'house.timber': { material: 'wood.weatheredOak' }, // bargeboards, ridge beams, flume, barrels, wheel rims
  'house.frameTimber': { material: 'wood.weatheredOak' }, // lintels, sills, doors, shutters, fence, spokes
  'castle.beam': { material: 'wood.darkAgedBeam' }, // castle timber
  'village.iron': { material: 'metal.blackIron' }, // rods, hoops, straps
  'sheep.bell': { material: 'metal.bellBronze' }, // collar bells
  'sheep.clapper': { material: 'metal.darkIron' }, // bell clappers
  'grandfather.brass': { material: 'metal.dullBrass' }, // seated grandfather: spectacles, eyelets
  'engineer.brass': { material: 'metal.brass' }, // train engineer: belt buckle, eyelets
  'porch.rockingChair': { material: 'wood.honeyWax' }, // the rocking chair
  'rocket.steel': { material: 'metal.agedSteel' }, // stairs, handrails, mullions, struts
  'rocket.deck': { material: 'metal.rustedSheet' }, // decking, thruster skirt, stack, canopy
  'rocket.hardware': { material: 'metal.agedBronze' }, // bezels, levers, rivets, hatch wheel
  'rocket.bollard': { material: 'metal.brownIron' }, // bollards
  'signalTower.iron': { material: 'metal.castIron' }, // signal tower ironwork
  'signalTower.brass': { material: 'metal.polishedBrass' }, // signal tower brass
  'trackProps.metal': { material: 'metal.tinted' }, // batched railway prop metal
  'modern.steel': { material: 'metal.anodizedSteel' }, // fascia, door tracks, mullions, coping
  'modern.brass': { material: 'metal.champagneBrass' }, // door pulls, entry hardware
  'modern.door': { material: 'wood.walnut' }, // walnut doors
  'modern.floor': { material: 'wood.oiledOak' }, // oak plank floor
  'train.metal': { material: 'metal.tintedBoiler' }, // boiler, smokebox, tender, beams
  'train.brightMetal': { material: 'metal.tintedBright' }, // brass, copper pipes, steel rods
});

export type StandardUseId = keyof typeof standardUses;
