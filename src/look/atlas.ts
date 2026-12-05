// The whole atlas. The main thread imports this file once (main.ts), which registers every area.
import { canopy, fern, flowers, foliage, grass, hosta, reed, sprig, spruce, tufts } from './atlas/foliage';
import { glslChunks } from './atlas/glsl';
import { cottageWindow, glowMaterials, smoke } from './atlas/glow';
import { duskLight, environmentLight, exposure, headlamp, lamps, lightRigs, nightLight, shadowLook } from './atlas/light';
import { matte } from './atlas/matte';
import { lambertMetal, metal, rail } from './atlas/metal';
import { outlines } from './atlas/outline';
import { pbrSets } from './atlas/pbr';
import { addedPasses, lens, post } from './atlas/post';
import { roof } from './atlas/roof';
import { skyDome } from './atlas/sky';
import { stone } from './atlas/stone';
import { moss, surface } from './atlas/surface';
import { table, tableShadow } from './atlas/table';
import './atlas/texture';
import type { TextureAtlas } from './atlas/texture';
import { lambertUses, standardUses, trackPropTints, trainTints, triplanarUses } from './atlas/uses';
import { lambertWood, wood } from './atlas/wood';
import { water, waterBoil, waterCurtain, waterCutaway, waterSpray } from './atlas/water';

export type Atlas = typeof glslChunks &
  typeof post &
  typeof addedPasses &
  typeof lens &
  typeof pbrSets &
  TextureAtlas &
  typeof surface &
  typeof moss &
  typeof stone &
  typeof roof &
  typeof wood &
  typeof metal &
  typeof lambertWood &
  typeof lambertMetal &
  typeof rail &
  typeof matte &
  typeof triplanarUses &
  typeof standardUses &
  typeof lambertUses &
  typeof trainTints &
  typeof trackPropTints &
  typeof lightRigs &
  typeof skyDome &
  typeof duskLight &
  typeof nightLight &
  typeof shadowLook &
  typeof exposure &
  typeof environmentLight &
  typeof lamps &
  typeof headlamp &
  typeof glowMaterials &
  typeof cottageWindow &
  typeof smoke &
  typeof outlines &
  typeof foliage &
  typeof spruce &
  typeof canopy &
  typeof sprig &
  typeof grass &
  typeof fern &
  typeof hosta &
  typeof flowers &
  typeof reed &
  typeof tufts &
  typeof water &
  typeof waterCurtain &
  typeof waterBoil &
  typeof waterSpray &
  typeof waterCutaway &
  typeof table &
  typeof tableShadow;
