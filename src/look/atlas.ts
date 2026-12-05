// The whole atlas. The main thread imports this file once (main.ts), which registers every area.
import { foliage } from './atlas/foliage';
import { glslChunks } from './atlas/glsl';
import { duskLight, environmentLight, exposure, lamps, lightRigs, nightLight, shadowLook } from './atlas/light';
import { matte } from './atlas/matte';
import { lambertMetal, metal } from './atlas/metal';
import { outlines } from './atlas/outline';
import { mossyRoofPbr, pbr } from './atlas/pbr';
import { addedPasses, lens, post } from './atlas/post';
import { roof } from './atlas/roof';
import { stone } from './atlas/stone';
import { moss, surface } from './atlas/surface';
import { table, tableShadow } from './atlas/table';
import {
  bladeDetailTexture,
  fernFrondTexture,
  foliageAtlasTexture,
  leafClusterTexture,
  paintedTextures,
  rubbleTextures,
} from './atlas/texture';
import { lambertUses, standardUses, trackPropTints, trainTints, triplanarUses } from './atlas/uses';
import { lambertWood, wood } from './atlas/wood';
import { water, waterBoil, waterCurtain, waterCutaway, waterSpray } from './atlas/water';

export type Atlas = typeof glslChunks &
  typeof post &
  typeof addedPasses &
  typeof lens &
  typeof pbr &
  typeof mossyRoofPbr &
  typeof paintedTextures &
  typeof rubbleTextures &
  typeof leafClusterTexture &
  typeof fernFrondTexture &
  typeof bladeDetailTexture &
  typeof foliageAtlasTexture &
  typeof surface &
  typeof moss &
  typeof stone &
  typeof roof &
  typeof wood &
  typeof metal &
  typeof lambertWood &
  typeof lambertMetal &
  typeof matte &
  typeof triplanarUses &
  typeof standardUses &
  typeof lambertUses &
  typeof trainTints &
  typeof trackPropTints &
  typeof lightRigs &
  typeof duskLight &
  typeof nightLight &
  typeof shadowLook &
  typeof exposure &
  typeof environmentLight &
  typeof lamps &
  typeof outlines &
  typeof foliage &
  typeof water &
  typeof waterCurtain &
  typeof waterBoil &
  typeof waterSpray &
  typeof waterCutaway &
  typeof table &
  typeof tableShadow;
