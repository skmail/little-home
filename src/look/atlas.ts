// The whole atlas. The main thread imports this file once (main.ts), which registers every area.
import { glslChunks } from './atlas/glsl';
import { metal } from './atlas/metal';
import { pbr } from './atlas/pbr';
import { post } from './atlas/post';
import { roof } from './atlas/roof';
import { stone } from './atlas/stone';
import { surface } from './atlas/surface';
import { standardUses, triplanarUses } from './atlas/uses';
import { wood } from './atlas/wood';

export type Atlas = typeof glslChunks &
  typeof post &
  typeof pbr &
  typeof surface &
  typeof stone &
  typeof roof &
  typeof wood &
  typeof metal &
  typeof triplanarUses &
  typeof standardUses;
