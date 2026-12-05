// The instance colours of one plant kind, from its palette entry (src/look/atlas/foliage.ts).
// The caller draws every random value in the same order as the layout always did and passes a
// paint function that only reads them: the palette changes the colour, never the draws.
import * as THREE from 'three';
import type { Atlas } from '../look/atlas';
import type { DeepPartial, Id } from '../look/layer';
import { look, mergeLook, watchLook } from '../look/layer';

export type PaletteId = { [K in Id]: Atlas[K] extends { palette: unknown } ? K : never }[Id];
type PaletteOf<K extends PaletteId> = Atlas[K] extends { palette: infer P } ? P : never;
type Entry<P> = { palette: P; variants?: Array<{ share: number } & DeepPartial<P>> };
type Paint<P> = (p: P, c: THREE.Color) => void;

export class PlantColors<K extends PaletteId> {
  private base!: PaletteOf<K>;
  private variants: Array<{ share: number; palette: PaletteOf<K> }> = [];
  private plants = 0;
  private readonly salt: number;
  /** Dev only: each instance's plant and paint, in instance order, so a hot swap can paint them again. */
  private readonly painted: Array<{ plant: number; paint: Paint<PaletteOf<K>> }> | null = import.meta.hot ? [] : null;

  private readonly id: K;

  constructor(id: K) {
    this.id = id;
    let h = 0;
    for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
    this.salt = h;
    this.resolve(this.entry());
  }

  /** A new plant number: give it to every instance of one plant (a tree's boughs), so a variant takes the whole plant. */
  plant(): number {
    return this.plants++;
  }

  /** The colour of one instance. Without `plant`, the instance is a plant of its own. */
  add(paint: Paint<PaletteOf<K>>, plant = this.plant()): THREE.Color {
    const c = new THREE.Color();
    paint(this.paletteOf(plant), c);
    this.painted?.push({ plant, paint });
    return c;
  }

  /** Dev only (call inside `if (import.meta.hot)`): a changed entry paints `mesh`'s instances again, in add order. */
  watch(mesh: THREE.InstancedMesh): void {
    const mat = mesh.material as THREE.Material;
    // Names the palette for the dev picker (src/dev/lookIds.ts) when the material is not the kind.
    if (mat.userData.foliageKind !== this.id) mat.userData.plantPalette = this.id;
    const c = new THREE.Color();
    watchLook(
      () => this.entry(),
      (entry) => {
        this.resolve(entry);
        this.painted!.forEach(({ plant, paint }, i) => {
          paint(this.paletteOf(plant), c);
          mesh.setColorAt(i, c);
        });
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    );
  }

  private entry(): Entry<PaletteOf<K>> {
    return look(this.id) as unknown as Entry<PaletteOf<K>>;
  }

  private resolve(entry: Entry<PaletteOf<K>>): void {
    this.base = entry.palette;
    this.variants = (entry.variants ?? []).map(({ share, ...over }) => ({
      share,
      palette: mergeLook(entry.palette, over as DeepPartial<PaletteOf<K>>),
    }));
  }

  private paletteOf(plant: number): PaletteOf<K> {
    if (this.variants.length === 0) return this.base;
    // A hash of the plant's number (not the layout's random stream), so a variant moves nothing.
    let h = Math.imul(plant ^ this.salt, 0x9e3779b1);
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h ^= h >>> 13;
    let u = (h >>> 0) / 4294967296;
    for (const v of this.variants) {
      if (u < v.share) return v.palette;
      u -= v.share;
    }
    return this.base;
  }
}
