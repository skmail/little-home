// Metal materials, named by what they are (see uses for where they sit). Maps, where a metal has
// them, come from the place's call; the entry holds the values.
import { area } from '../layer';
import type { LambertMaterial, StandardMaterial } from './surface';

export const metal = area<StandardMaterial>()({
  // --- Irons and steels ---
  // Near-black wrought iron: rods, hoops, straps.
  'metal.blackIron': { color: 0x222325, roughness: 0.45, metalness: 0.78 },
  // Dark iron, rougher still.
  'metal.darkIron': { color: 0x26211d, roughness: 0.55, metalness: 0.75 },
  // Brown aged iron, half matte.
  'metal.brownIron': { color: 0x453528, roughness: 0.72, metalness: 0.35 },
  // Warm aged charcoal-bronze steel.
  'metal.agedSteel': { color: 0x62584e, roughness: 0.62, metalness: 0.44, envMapIntensity: 0.54 },
  // Rusted sheet iron (its rust maps come from the call).
  'metal.rustedSheet': { color: 0x7a543c, roughness: 0.86, metalness: 0.22, envMapIntensity: 0.44, normalScale: 0.38 },
  // Matte painted bulkhead steel, warm putty over the hatch-steel slate (its maps come from the
  // call): the walls of the rocket's entry nooks. Matte like every new surface: no sheen indoors.
  'metal.matteBulkhead': { color: 0xffe0bc, roughness: 0.9, metalness: 0, envMapIntensity: 0.4, normalScale: 0.32 },
  // The same paint, dark and worn: trim, reveals, stringers and lamp bodies in the nooks.
  'metal.matteBulkheadTrim': { color: 0x9a8670, roughness: 0.88, metalness: 0, envMapIntensity: 0.4, normalScale: 0.4 },
  // Rusted deck plate (the fin rust maps come from the call): nook floors and stair treads.
  'metal.matteDeckRust': { color: 0xc89a78, roughness: 0.92, metalness: 0, envMapIntensity: 0.4, normalScale: 0.45 },
  // Dark anodized steel.
  'metal.anodizedSteel': { color: 0x222524, roughness: 0.34, metalness: 0.72, envMapIntensity: 0.85 },
  // White base for metal tinted by vertex colours: batched prop metal.
  'metal.tinted': { color: 0xffffff, vertexColors: true, roughness: 0.48, metalness: 0.62, envMapIntensity: 0.85 },
  // Vertex-tinted boiler iron (its boiler maps come from the call).
  'metal.tintedBoiler': { color: 0xffffff, vertexColors: true, roughness: 0.64, metalness: 0.58, envMapIntensity: 0.90 },
  // Vertex-tinted bright fittings: brass, copper, steel rods.
  'metal.tintedBright': { color: 0xffffff, vertexColors: true, roughness: 0.36, metalness: 0.88, envMapIntensity: 1.18 },

  // --- Brasses and bronzes ---
  'metal.brass': { color: 0xd4a44a, roughness: 0.26, metalness: 0.86 },
  // The same brass, a little duller.
  'metal.dullBrass': { extends: 'metal.brass', color: 0xc99a44 },
  // Pale satin champagne brass.
  'metal.champagneBrass': { color: 0xcab082, roughness: 0.28, metalness: 0.86, envMapIntensity: 1.1 },
  'metal.bellBronze': { color: 0xd4a44c, roughness: 0.30, metalness: 0.86 },
  // Warm brushed bronze, half satin.
  'metal.agedBronze': { color: 0x867054, roughness: 0.44, metalness: 0.66, envMapIntensity: 0.72 },
});

export type MetalId = keyof typeof metal;

// Matte (Lambert) railway metal. The places add their own ageing shaders (rust, brush strokes, the
// sleeper stains), which multiply or replace this colour.
export const lambertMetal = area<LambertMaterial>()({
  // Pale lattice steel under a brushed rust patina.
  'metal.latticeSteel': { color: 0x9c8b78 },
  // Dark cast iron under a lighter rust patina.
  'metal.darkCastIron': { color: 0x3b3835 },
  // Mid weathered girder steel, between the dark steel and the pale stone, under brush strokes.
  'metal.girderSteel': { color: 0x6a655c },
  // Weathered rusty iron, lighter than the girder iron so small parts read as metal, not holes.
  'metal.rustyIron': { color: 0x5a4636 },
  // White base for iron whose vertex colours paint it (dark iron mottled with rust): hand-forged straps.
  'metal.rustedStrap': { color: 0xffffff, vertexColors: true },
  // White base for pressed steel whose shader paints the steel and stains; instance colours shade each piece.
  'metal.pressedSteel': { color: 0xffffff },
});

export type LambertMetalId = keyof typeof lambertMetal;

/**
 * The rails (trainTrack.ts): a shader paints them whole, so the entry is its two colours (linear RGB,
 * into the shader text): the dark rusty sides and foot, and the running top worn to steel by the wheels.
 */
export interface RailLook {
  rust: [number, number, number];
  head: [number, number, number];
}

export const rail = area<RailLook>()({
  'metal.railSteel': { rust: [0.034, 0.029, 0.026], head: [0.15, 0.152, 0.158] },
});
