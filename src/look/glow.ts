// Lamps and glowing materials from their atlas entries: the day value plus what the night blend adds.
// The place keeps the facts (position, decay, cone) and the flicker timing.
import * as THREE from 'three';
import { look, watchLook } from './layer';
import type { GlowId } from './atlas/glow';
import type { LampId } from './atlas/light';

/** Sets a glow's emissive level at night blend `e` (0 day, 1 night). */
export type SetNight = (e: number) => void;

/** Maps and blending of a glow: facts of the place, not look. */
export type GlowPlace = Pick<THREE.MeshStandardMaterialParameters, 'map' | 'emissiveMap' | 'transparent'>;

/** A new glowing material from its entry, and its night setter. Dev: a new entry goes on the live material. */
export function glowMaterial(id: GlowId, place: GlowPlace = {}): { material: THREE.MeshStandardMaterial; setNight: SetNight } {
  const material = new THREE.MeshStandardMaterial(place);
  let g = look(id);
  let night = 0;
  const setNight: SetNight = (e) => {
    night = e;
    material.emissiveIntensity = g.emissiveIntensity + e * g.night;
  };
  const dress = () => {
    const { night: _, ...values } = g;
    material.setValues(values);
    setNight(night);
  };
  dress();
  if (import.meta.hot) {
    watchLook(
      () => look(id),
      (v) => {
        g = v;
        dress();
      },
    );
  }
  return { material, setNight };
}

/**
 * Puts a lamp entry on a point or spot light and returns its level setter: at night blend `e`, the
 * day value plus what night adds, times the place's flicker. Dev: a new entry goes on the live light.
 */
export function lampLight(id: LampId, light: THREE.PointLight | THREE.SpotLight): (e: number, flicker?: number) => void {
  let l = look(id);
  let night = 0;
  const at = (e: number, flicker = 1) => {
    night = e;
    light.intensity = (l.intensity + e * l.night.intensity) * flicker;
    light.distance = l.distance + e * l.night.distance;
  };
  light.color.set(l.color);
  at(0);
  if (import.meta.hot) {
    watchLook(
      () => look(id),
      (v) => {
        l = v;
        light.color.set(l.color);
        at(night);
      },
    );
  }
  return at;
}

/**
 * Puts a lamp entry on shader uniforms, for a lamp a material shades itself instead of a three.js
 * light: `color` gets colour times level, `range` the distance, at night blend `e`. Dev: a new entry
 * goes on the live uniforms.
 */
export function lampUniforms(id: LampId, color: { value: THREE.Color }, range: { value: number }): (e: number) => void {
  let l = look(id);
  let night = 0;
  const at = (e: number) => {
    night = e;
    color.value.set(l.color).multiplyScalar(l.intensity + e * l.night.intensity);
    range.value = l.distance + e * l.night.distance;
  };
  at(0);
  if (import.meta.hot) {
    watchLook(
      () => look(id),
      (v) => {
        l = v;
        at(night);
      },
    );
  }
  return at;
}
