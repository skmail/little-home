// The whole atlas. The main thread imports this file once (main.ts), which registers every area.
import { glslChunks } from './atlas/glsl';
import { matte } from './atlas/matte';
import { lambertMetal, metal } from './atlas/metal';
import { pbr } from './atlas/pbr';
import { post } from './atlas/post';
import { roof } from './atlas/roof';
import { stone } from './atlas/stone';
import { surface } from './atlas/surface';
import { lambertUses, standardUses, trackPropTints, trainTints, triplanarUses } from './atlas/uses';
import { lambertWood, wood } from './atlas/wood';

export type Atlas = typeof glslChunks &
  typeof post &
  typeof pbr &
  typeof surface &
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
  typeof trackPropTints;
