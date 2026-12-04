import * as THREE from 'three';

/**
 * The lamps here reach 2-4.6 m (point lights: lamps, hearth, lantern; spot lights: the modern
 * building's downlights), and some sit at intensity 0 by day, yet three.js runs the full BRDF for every
 * point and spot light on every lit fragment. Past the cutoff distance (or, for a spot, outside the
 * cone) the light's colour is exactly 0, so `directLight.visible` is false and the BRDF would add
 * exactly 0. Skipping it on that flag gives the same pixels for less work.
 * Measured 2026-12-04 (GPU per frame, Retina): point lights, modern orbit 14.70 -> 13.69 ms. An earlier
 * exit in getPointLightInfo() (squared-distance test before normalize/pow) measured no further gain.
 * Must run before any material compiles.
 */
export function installLightRangeSkip(): void {
  const call = 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';
  let chunk = THREE.ShaderChunk.lights_fragment_begin;
  for (const info of ['getPointLightInfo( pointLight, geometryPosition, directLight );', 'getSpotLightInfo( spotLight, geometryPosition, directLight );']) {
    const loopStart = chunk.indexOf(info);
    const callAt = loopStart < 0 ? -1 : chunk.indexOf(call, loopStart);
    if (callAt < 0) {
      console.warn(`[lightLoop] three.js light code changed; range skip not installed (${info.slice(0, 17)}).`);
      return;
    }
    chunk = chunk.slice(0, callAt) + `if ( directLight.visible ) ${call}` + chunk.slice(callAt + call.length);
  }
  THREE.ShaderChunk.lights_fragment_begin = chunk;
}
