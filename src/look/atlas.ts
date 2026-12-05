// The whole atlas. The main thread imports this file once (main.ts), which registers every area.
import { glslChunks } from './atlas/glsl';
import { post } from './atlas/post';
import { pbr } from './atlas/pbr';
import { stone } from './atlas/stone';
import { stoneUses } from './atlas/uses';

export type Atlas = typeof glslChunks & typeof post & typeof pbr & typeof stone & typeof stoneUses;
