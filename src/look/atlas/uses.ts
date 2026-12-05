// Places in the scenes, each naming the material it uses. An effect can point one place at a
// different material without touching the material itself.
import { area } from '../layer';
import type { MatteId } from './matte';
import type { LambertMetalId, MetalId } from './metal';
import type { RoofId } from './roof';
import type { StoneId } from './stone';
import type { LambertWoodId, WoodId } from './wood';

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
  'castle.hatchWood': { material: 'wood.bleachedPlank' }, // the keep's roof hatch planks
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
  'rocket.nookWall': { material: 'metal.matteBulkhead' }, // walls and ceiling of the nooks behind the doors
  'rocket.nookTrim': { material: 'metal.matteBulkheadTrim' }, // door reveal, skirting, stair stringer, nook lamp
  'rocket.nookFloor': { material: 'metal.matteDeckRust' }, // nook floor and stair treads
  'trackProps.metal': { material: 'metal.tinted' }, // batched railway prop metal
  'modern.steel': { material: 'metal.anodizedSteel' }, // fascia, door tracks, mullions, coping
  'modern.brass': { material: 'metal.champagneBrass' }, // door pulls, entry hardware
  'modern.door': { material: 'wood.walnut' }, // walnut doors
  'modern.floor': { material: 'wood.oiledOak' }, // oak plank floor
  'train.metal': { material: 'metal.tintedBoiler' }, // boiler, smokebox, tender, beams
  'train.brightMetal': { material: 'metal.tintedBright' }, // brass, copper pipes, steel rods
});

export type StandardUseId = keyof typeof standardUses;

/** Places built with a plain Lambert material (matte wood and metal, tinted batches). */
export const lambertUses = area<Use<LambertWoodId | LambertMetalId | MatteId>>()({
  'trestle.timber': { material: 'wood.silverTimber' }, // timber trestle struts, the trackside fence
  'trestle.iron': { material: 'metal.darkCastIron' }, // deck diaphragms, pier iron, bearing shoes
  'viaduct.lattice': { material: 'metal.latticeSteel' }, // lattice viaduct towers
  'track.girder': { material: 'metal.girderSteel' }, // swept deck girders and guard timbers
  'track.sleeper': { material: 'metal.pressedSteel' }, // sleepers
  'track.tieHardware': { material: 'metal.rustyIron' }, // tie plates, spikes, bolts
  'signalTower.shingle': { material: 'wood.silverShingle' }, // signal tower roof courses
  'trackProps.wood': { material: 'wood.tintedSilverTimber' }, // batched railway prop wood
  'trackProps.matte': { material: 'matte.tinted' }, // batched railway prop paint
  'train.wood': { material: 'wood.tintedCoach' }, // cab, coach and boxcar wood
  'train.matte': { material: 'matte.tinted' }, // velvet, curtains, coal
  'modern.roofGarden': { material: 'matte.sedum' }, // the modern house's green-roof tufts
  'hayBale.twine': { material: 'matte.twine' }, // the loops round the trackside hay bales
  'train.roof': { material: 'matte.tarCanvas' }, // cab, coach and boxcar roofs
  'castle.hatchIron': { material: 'metal.rustedStrap' }, // the roof hatch's straps, nails and ring
  'castle.brazierIron': { material: 'metal.rustedStrap' }, // the roof brazier's hammered bowl, legs and rivets
  'castle.brazierAsh': { material: 'matte.tinted' }, // the brazier's ash bed, charred logs and coals
  'castle.brazierSoot': { material: 'matte.tinted' }, // soot and spilt ash on the flagstones round the brazier
});

export type LambertUseId = keyof typeof lambertUses;

/**
 * A part merged into a shared batched material: `batch` is that material's use, and `tint` the
 * vertex colour that tells the part apart inside it.
 */
export interface Tint<B extends StandardUseId | LambertUseId> {
  batch: B;
  tint: number;
}

/** Parts of the steam train (MaterialBatcher). */
export const trainTints = area<Tint<'train.metal' | 'train.brightMetal' | 'train.wood' | 'train.matte'>>()({
  'train.boiler': { batch: 'train.metal', tint: 0xa69c90 }, // boiler iron
  'train.smokebox': { batch: 'train.metal', tint: 0x5c5752 }, // smokebox and dark iron fittings
  'train.tender': { batch: 'train.metal', tint: 0x9a9280 }, // tender metal
  'train.crimsonBeam': { batch: 'train.metal', tint: 0xe64c3a }, // crimson beams
  'train.brass': { batch: 'train.brightMetal', tint: 0xdcb464 }, // brass fittings, whistle
  'train.copperPipe': { batch: 'train.brightMetal', tint: 0xbe7042 }, // sand, feed and air pipes
  'train.steelRod': { batch: 'train.brightMetal', tint: 0xd0ccc4 }, // rods, rollers, latches
  'train.cabWood': { batch: 'train.wood', tint: 0xc89a72 }, // cab walls and roof boards
  'train.boxcarWood': { batch: 'train.wood', tint: 0xbc8862 }, // boxcar body
  'train.coachWood': { batch: 'train.wood', tint: 0xc8966c }, // coach side and end walls
  'train.darkTrim': { batch: 'train.wood', tint: 0x5e3e28 }, // dark trim, arch hoods
  'train.interiorWood': { batch: 'train.wood', tint: 0xa47a50 }, // interior wood
  'train.seatVelvet': { batch: 'train.matte', tint: 0x762622 }, // seats
  'train.curtain': { batch: 'train.matte', tint: 0xd8c39b }, // curtains
  'train.coal': { batch: 'train.matte', tint: 0x18181b }, // coal in the tender
});

/** Railway props (signal towers, semaphore, hay pallet). Frame, cabin and trim: three tones that separate from the brown train. */
export const trackPropTints = area<Tint<'trackProps.wood' | 'trackProps.metal' | 'trackProps.matte'>>()({
  'signalTower.timber': { batch: 'trackProps.wood', tint: 0x9a9890 }, // posts, bracing, the hay pallet
  'signalTower.cabin': { batch: 'trackProps.wood', tint: 0xe6e3da }, // painted cabin boards
  'signalTower.trim': { batch: 'trackProps.wood', tint: 0x3a5444 }, // railway-green trim, ladders, rafters
  'signalTower.iron': { batch: 'trackProps.metal', tint: 0x33302d }, // ironwork, the semaphore mast
  'signalTower.brass': { batch: 'trackProps.metal', tint: 0xd4a652 }, // brass fittings, the semaphore fin
  'signalTower.lever': { batch: 'trackProps.matte', tint: 0x9b2c20 }, // red levers
});

export type TintUseId = keyof typeof trainTints | keyof typeof trackPropTints;
