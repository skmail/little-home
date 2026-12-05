// The global lighting slot: `glsl.lighting.direct` runs in every lit material, once for each direct
// light, before three adds that light (see the entry in atlas/glsl.ts for what is in scope). An
// empty slot leaves three's chunk as it is, so the default look compiles the same programs.
import * as THREE from 'three';
import { glsl, watchLook } from './layer';

const SLOT = '#include "glsl.lighting.direct"';
// The direct-light call of three's lights_fragment_begin (point, spot and directional loops).
const CALL = 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';

/** three's chunk with the other patches (light range skip) and without the slot. */
let plain: string | null = null;

function setSlot(text: string): void {
  plain ??= THREE.ShaderChunk.lights_fragment_begin;
  if (text !== '' && !plain.includes(CALL)) {
    throw new Error('glsl.lighting.direct: three.js light code changed; the slot has no place');
  }
  // A block around the call keeps a preceding `if ( directLight.visible )` guarding both.
  THREE.ShaderChunk.lights_fragment_begin = text === '' ? plain : plain.replaceAll(CALL, `{\n${text}\n${CALL}\n}`);
}

/**
 * Puts the slot's text into three's lighting chunk. Runs after the other patches of that chunk and
 * before any material of `scene` compiles. In dev a new slot text recompiles every lit material.
 */
export function installLightingSlot(scene: THREE.Scene): void {
  setSlot(glsl(SLOT));
  if (import.meta.hot) {
    watchLook(
      () => glsl(SLOT),
      (text) => {
        setSlot(text);
        // three keys a built-in material's program by its parameters, not its chunk text, so a
        // material keeps its program until it is dropped; dropping every lit one compiles them anew.
        scene.traverse((o) => {
          for (const m of [(o as THREE.Mesh).material].flat()) {
            if (m && ('isMeshStandardMaterial' in m || 'isMeshLambertMaterial' in m || 'isMeshPhongMaterial' in m || (m as THREE.ShaderMaterial).lights)) m.dispose();
          }
        });
      }
    );
  }
}
