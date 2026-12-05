import * as THREE from 'three';
import { applyTriplanarPBR, type TriplanarSurface } from '../scene/triplanarPBR';
import type { ProceduralTextureSet } from '../scene/textures';
import { look, watchLook, watchProgram } from './layer';
import { markLookUse } from './outline';
import type { Atlas } from './atlas';
import type { LambertMaterial, StandardMaterial, TriplanarMaterial } from './atlas/surface';
import type { LambertUseId, StandardUseId, TintUseId, TriplanarUseId } from './atlas/uses';

/** Facts of the place that are not look: they come from the scene's geometry. */
export interface TriplanarPlace {
  /** The water level at the place. A material with `wetRise` is damp up to waterY + wetRise. */
  waterY?: number;
}

/** A new triplanar material (stone, roof) for a place (a use id), from its resolved atlas entry. The caller owns it (and disposes it). */
export function triplanarMaterial(use: TriplanarUseId, textures: ProceduralTextureSet, place: TriplanarPlace = {}): THREE.MeshStandardMaterial {
  const read = () => {
    const m = look(look(use).material);
    return { m, surface: look(m.surface), moss: look('moss.color') };
  };
  const r = read();
  const mat = dress(new THREE.MeshStandardMaterial(), r, textures, place);
  markLookUse(mat, use);
  if (import.meta.hot) {
    // dress sets the triplanar values on the material's own uniform objects and needsUpdate; new
    // surface text is a new key (a new program beside the old one).
    watchProgram(read, (s) => dress(mat, s, textures, place));
  }
  return mat;
}

// The material keys each material took from look entries, and a default instance per class.
const entryKeys = new WeakMap<THREE.Material, Set<string>>();
const classDefaults = new Map<unknown, THREE.Material>();

/**
 * setValues for an entry. A key that an earlier entry set and this one lacks goes back to the class
 * default, so applying an older entry gives the older material (a dev swap puts the old look back
 * after each compile slice, and a removed effect key must not stay).
 */
function setEntry(mat: THREE.Material, values: THREE.MaterialParameters): void {
  let keys = entryKeys.get(mat);
  if (!keys) entryKeys.set(mat, (keys = new Set()));
  const reset: Record<string, unknown> = {};
  for (const k of keys) {
    if (k in values) continue;
    let d = classDefaults.get(mat.constructor);
    if (!d) classDefaults.set(mat.constructor, (d = new (mat.constructor as new () => THREE.Material)()));
    reset[k] = (d as unknown as Record<string, unknown>)[k];
  }
  mat.setValues({ ...reset, ...values } as THREE.MaterialParameters);
  for (const k of Object.keys(values)) keys.add(k);
}

function dress(
  mat: THREE.MeshStandardMaterial,
  { m: s, surface, moss }: { m: TriplanarMaterial; surface: TriplanarSurface; moss: [number, number, number] },
  textures: ProceduralTextureSet,
  place: TriplanarPlace
): THREE.MeshStandardMaterial {
  setEntry(mat, s.standard);
  const wet = s.wetRise !== undefined && place.waterY !== undefined ? { wetY: place.waterY + s.wetRise } : {};
  const { mossTint = [1, 1, 1], ...triplanar } = s.triplanar;
  return applyTriplanarPBR(mat, {
    ...triplanar,
    ...wet,
    mossColor: [moss[0] * mossTint[0], moss[1] * mossTint[1], moss[2] * mossTint[2]],
    surface,
    // The id without its area: the program cache key part (one program per surface).
    surfaceName: s.surface.slice('surface.'.length),
    pbrSet: textures.pbr[s.texture],
    topPbrSet: s.topTexture && textures.pbr[s.topTexture],
  });
}

/** The texture maps of a standard material: not look yet, so the place passes them. */
export type StandardMaps = Pick<
  THREE.MeshStandardMaterialParameters,
  'map' | 'normalMap' | 'roughnessMap' | 'bumpMap' | 'emissiveMap'
>;

/** A new standard material (wood, metal) for a place (a use id), from its resolved atlas entry. The caller owns it. */
export function standardMaterial(use: StandardUseId, maps: StandardMaps = {}): THREE.MeshStandardMaterial {
  const read = () => look(look(use).material);
  const mat = new THREE.MeshStandardMaterial(maps);
  setStandard(mat, read());
  markLookUse(mat, use);
  if (import.meta.hot) {
    watchProgram(read, (s) => {
      setStandard(mat, s);
      // vertexColors or a new emissive changes the program; plain values would not need it.
      mat.needsUpdate = true;
    });
  }
  return mat;
}

function setStandard(mat: THREE.MeshStandardMaterial, s: StandardMaterial): void {
  const { normalScale, ...values } = s;
  setEntry(mat, values);
  if (normalScale !== undefined) mat.normalScale.setScalar(normalScale);
}

/** The texture maps of a Lambert material: not look yet, so the place passes them. */
export type LambertMaps = Pick<THREE.MeshLambertMaterialParameters, 'map' | 'bumpMap'>;

/**
 * A new Lambert material (matte wood, metal, tinted batches) for a place (a use id), from its
 * resolved atlas entry. The caller owns it. A place may add its own shader after this (rust,
 * brush strokes); an entry with `silver` sets the silvered-timber shader here.
 */
export function lambertMaterial(use: LambertUseId, maps: LambertMaps = {}): THREE.MeshLambertMaterial {
  const read = () => look(look(use).material);
  const mat = new THREE.MeshLambertMaterial(maps);
  setLambert(mat, read());
  markLookUse(mat, use);
  if (import.meta.hot) {
    watchProgram(read, (s) => {
      setLambert(mat, s);
      // A new silver pair is a new program key; plain values would not need it.
      mat.needsUpdate = true;
    });
  }
  return mat;
}

function setLambert(mat: THREE.MeshLambertMaterial, s: LambertMaterial): void {
  const { silver, ...values } = s;
  setEntry(mat, values);
  if (silver) silverTimber(mat, silver.sat, silver.gain);
  else unsilver(mat);
}

/** The shader functions a material had before silverTimber replaced them. */
const beforeSilver = new WeakMap<THREE.Material, Pick<THREE.Material, 'onBeforeCompile' | 'customProgramCacheKey'>>();

function unsilver(mat: THREE.MeshLambertMaterial): void {
  const b = beforeSilver.get(mat);
  if (!b) return;
  mat.onBeforeCompile = b.onBeforeCompile;
  mat.customProgramCacheKey = b.customProgramCacheKey;
  beforeSilver.delete(mat);
}

/**
 * Silvered timber: the shared wood map is warm brown, and a tint can only darken that brown. This
 * pulls the map sample toward its own grey and scales it back up, so the material colour sets the
 * hue while the grain, seams and stains stay. `sat` keeps that much of the map's own colour.
 */
function silverTimber(mat: THREE.MeshLambertMaterial, sat: number, gain: number): void {
  if (!beforeSilver.has(mat)) beforeSilver.set(mat, { onBeforeCompile: mat.onBeforeCompile, customProgramCacheKey: mat.customProgramCacheKey });
  mat.customProgramCacheKey = () => `silverTimber${sat}_${gain}`;
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
      #ifdef USE_MAP
        vec4 sampledDiffuseColor = texture2D(map, vMapUv);
        float timberLum = dot(sampledDiffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
        diffuseColor.rgb *= mix(vec3(timberLum), sampledDiffuseColor.rgb, ${sat.toFixed(3)}) * ${gain.toFixed(3)};
      #endif`);
  };
}

/** A part merged into a shared batched material: that material, and the vertex colour that tells the part apart. */
export interface Tinted {
  use: TintUseId;
  target: THREE.Material;
  color: THREE.Color;
}

/** The batched material and vertex colour of a part (a tint use). `batches` holds the shared material of each batch use. */
export function tinted<U extends TintUseId>(use: U, batches: Record<Atlas[U]['batch'], THREE.Material>): Tinted {
  const t = look(use);
  return { use, target: batches[t.batch as Atlas[U]['batch']], color: new THREE.Color(t.tint) };
}

/**
 * Dev only: a changed tint repaints its parts in the merged geometry of a batch. `parts` are the
 * merged geometries in merge order; a tinted part holds its use in `userData.tint` (set only in
 * dev). A tint use moved to another batch needs a reload. Call it inside `if (import.meta.hot)`.
 */
export function watchTints(merged: THREE.BufferGeometry, parts: readonly THREE.BufferGeometry[]): void {
  // Each use: its vertex runs in the merged geometry, as start, count pairs.
  const runs = new Map<TintUseId, number[]>();
  let at = 0;
  for (const g of parts) {
    const n = g.attributes.position.count;
    const use = g.userData.tint as TintUseId | undefined;
    if (use) {
      const r = runs.get(use) ?? [];
      r.push(at, n);
      runs.set(use, r);
    }
    at += n;
  }
  const colors = merged.getAttribute('color') as THREE.BufferAttribute;
  for (const [use, r] of runs) {
    const batch = look(use).batch;
    watchLook(
      () => look(use),
      (t) => {
        if (t.batch !== batch) throw new Error(`look: ${use} moved to another batch, which needs a reload`);
        const c = new THREE.Color(t.tint);
        for (let k = 0; k < r.length; k += 2) {
          for (let i = r[k]; i < r[k] + r[k + 1]; i++) colors.setXYZ(i, c.r, c.g, c.b);
        }
        colors.needsUpdate = true;
      }
    );
  }
}
