// The global lighting slot: `glsl.lighting.direct` runs in every lit material, once for each direct
// light, before three adds that light (see the entry in atlas/glsl.ts for what is in scope). An
// empty slot leaves three's chunk as it is, so the default look compiles the same programs.
import * as THREE from 'three';
import { glsl, watchProgram } from './layer';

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

function isLit(m: THREE.Material): boolean {
  return 'isMeshStandardMaterial' in m || 'isMeshLambertMaterial' in m || 'isMeshPhongMaterial' in m || (m as THREE.ShaderMaterial).lights === true;
}

/** Dev: the slot text of the chunk now; every lit material's program key ends with it (see keySlot). */
let slotKey = '';

/**
 * Dev: three keys a built-in material's program by its parameters, not by the chunk text, so the
 * slot text goes into the key of every lit material: a new slot is a new program beside the old one.
 * A material's own customProgramCacheKey (set on the instance) is kept and wrapped, through an
 * accessor on Material.prototype; an instance that set its own before this ran is moved under it.
 */
function keySlot(scene: THREE.Scene): void {
  const proto = THREE.Material.prototype;
  if (!Object.getOwnPropertyDescriptor(proto, 'customProgramCacheKey')?.get) {
    const base = proto.customProgramCacheKey;
    const own = new WeakMap<THREE.Material, () => string>();
    Object.defineProperty(proto, 'customProgramCacheKey', {
      configurable: true,
      get(this: THREE.Material) {
        const f = own.get(this) ?? base;
        return () => {
          const k = f.call(this);
          return slotKey !== '' && isLit(this) ? `${k}|${slotKey}` : k;
        };
      },
      set(this: THREE.Material, f: () => string) {
        own.set(this, f);
      },
    });
  }
  scene.traverse((o) => {
    for (const m of [(o as THREE.Mesh).material ?? []].flat()) {
      if (!Object.prototype.hasOwnProperty.call(m, 'customProgramCacheKey')) continue;
      const f = m.customProgramCacheKey;
      delete (m as Partial<THREE.Material>).customProgramCacheKey;
      m.customProgramCacheKey = f;
    }
  });
}

/**
 * Puts the slot's text into three's lighting chunk. Runs after the other patches of that chunk and
 * before any material of `scene` compiles. In dev a new slot text is a new program for every lit material.
 */
export function installLightingSlot(scene: THREE.Scene): void {
  setSlot(glsl(SLOT));
  if (import.meta.hot) {
    watchProgram(
      () => glsl(SLOT),
      (text) => {
        setSlot(text);
        slotKey = text;
        keySlot(scene);
        scene.traverse((o) => {
          for (const m of [(o as THREE.Mesh).material ?? []].flat()) if (isLit(m)) m.needsUpdate = true;
        });
      }
    );
  }
}
