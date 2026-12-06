import * as THREE from 'three';
import { look } from '../look/layer';
import type { ProceduralTexture, TextureId } from '../look/atlas/texture';
import {
  collectPBRTransferables,
  forgeProceduralPBRHalfRaw,
  forgeProceduralPBRRaw,
  hydrateProceduralPBRMaterials,
  type PBRHalf,
  type ForgedPBRCollection,
  type RawPBRCollection,
} from './pbrMaterialForge';
import type { RawTextureData, TextureMaps } from './textures/canvasUtils';
import {
  drawBeamWood,
  drawCliffRock,
  drawLimestoneBlock,
  drawOakPlanks,
  drawPlateGlaze,
  drawRubbleStone,
  drawSlateShingles,
  drawSoilSection,
  drawTerrainDetail,
} from './textures/masonryWoodTextures';
import {
  drawBladeDetail,
  drawFernFrond,
  drawFoliageAtlas,
  drawFlowerPetals,
  drawLeafCluster,
  drawMushrooms,
  drawPineBough,
  drawSmokePuff,
  drawSpruceWhorl,
} from './textures/foliageTextures';

export {
  drawBeamWood,
  drawBladeDetail,
  drawCliffRock,
  drawFernFrond,
  drawFoliageAtlas,
  drawFlowerPetals,
  drawLeafCluster,
  drawLimestoneBlock,
  drawMushrooms,
  drawOakPlanks,
  drawPineBough,
  drawPlateGlaze,
  drawRubbleStone,
  drawSlateShingles,
  drawSmokePuff,
  drawSoilSection,
  drawSpruceWhorl,
  drawTerrainDetail,
  type RawTextureData,
  type TextureMaps,
};

export interface ProceduralTextureSet {
  pbr: ForgedPBRCollection;
  plateColor: THREE.Texture;
  stoneColor: THREE.Texture;
  stoneBump: THREE.Texture;
  castleStoneColor: THREE.Texture;
  castleStoneBump: THREE.Texture;
  roofColor: THREE.Texture;
  roofBump: THREE.Texture;
  woodColor: THREE.Texture;
  woodBump: THREE.Texture;
  beamWoodColor: THREE.Texture;
  beamWoodBump: THREE.Texture;
  limestoneBlockColor: THREE.Texture;
  limestoneBlockBump: THREE.Texture;
  soilColor: THREE.Texture;
  soilBump: THREE.Texture;
  terrainDetail: THREE.Texture;
  rockColor: THREE.Texture;
  rockBump: THREE.Texture;
  leafCluster: THREE.Texture;
  pineBough: THREE.Texture;
  spruceWhorl: THREE.Texture;
  fernFrond: THREE.Texture;
  flowerPetal: THREE.Texture;
  mushroomAtlas: THREE.Texture;
  bladeDetail: THREE.Texture;
  foliage3DAtlas: THREE.Texture;
  smokeSprite: THREE.Texture;
  dispose: () => void;
}


export interface RawProceduralTextureBundle {
  pbr: RawPBRCollection;
  plateColor: RawTextureData;
  stoneColor: RawTextureData;
  stoneBump: RawTextureData;
  castleStoneColor: RawTextureData;
  castleStoneBump: RawTextureData;
  roofColor: RawTextureData;
  roofBump: RawTextureData;
  woodColor: RawTextureData;
  woodBump: RawTextureData;
  beamWoodColor: RawTextureData;
  beamWoodBump: RawTextureData;
  limestoneBlockColor: RawTextureData;
  limestoneBlockBump: RawTextureData;
  soilColor: RawTextureData;
  soilBump: RawTextureData;
  terrainDetail: RawTextureData;
  rockColor: RawTextureData;
  rockBump: RawTextureData;
  leafCluster: RawTextureData;
  pineBough: RawTextureData;
  spruceWhorl: RawTextureData;
  fernFrond: RawTextureData;
  flowerPetal: RawTextureData;
  mushroomAtlas: RawTextureData;
  bladeDetail: RawTextureData;
  foliage3DAtlas: RawTextureData;
  smokeSprite: RawTextureData;
}


function hydrateRawTexture(raw: RawTextureData, maxAniso = 8): THREE.DataTexture {
  const tex = new THREE.DataTexture(raw.data, raw.width, raw.height, THREE.RGBAFormat);
  // Match CanvasTexture orientation (flipY = true) identically across Chrome, Firefox, macOS & iPadOS Safari!
  tex.flipY = true;
  tex.wrapS = raw.clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.wrapT = raw.clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.repeat.set(raw.repeat[0], raw.repeat[1]);
  tex.colorSpace = raw.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

/**
 * The generator in three independent parts (no shared state: noise is hash-based, each stage seeds
 * its own RNG), so three workers can run them at once. Measured 2026-12-04 on desktop: ~0.8 s,
 * ~0.65 s and ~0.5 s one after another. Each part returns the same bytes as the whole did.
 */
export type TexturePart = 'masonry' | 'roofTimber' | 'nature' | 'pbr' | 'pbrWood';
/** One worker's share: any of the maps, and any of the PBR sets (the PBR collection comes in halves). */
export type RawTexturePart = Partial<Omit<RawProceduralTextureBundle, 'pbr'>> & { pbr?: Partial<RawPBRCollection> };

/** What a texture generator returns: its colour map, and a bump map for the textures that have one. */

type MapKey = Exclude<keyof RawProceduralTextureBundle, 'pbr'>;

/**
 * Each texture of the canvas parts: its atlas entry (look/atlas/texture.ts), the set keys its maps
 * fill, and the loader label shown when it starts (if a new stage starts there).
 */
interface PartTexture {
  id: TextureId;
  map: MapKey;
  bump?: MapKey;
  stage?: [number, string];
}

export const TEXTURE_PARTS: Record<'masonry' | 'roofTimber' | 'nature', PartTexture[]> = {
  masonry: [
    { id: 'texture.plateGlaze', map: 'plateColor', stage: [0.02, 'Glazing stoneware plate…'] },
    { id: 'texture.fieldstone', map: 'stoneColor', bump: 'stoneBump', stage: [0.08, 'Carving fieldstone masonry…'] },
    { id: 'texture.castleStone', map: 'castleStoneColor', bump: 'castleStoneBump' },
  ],
  roofTimber: [
    { id: 'texture.slateShingle', map: 'roofColor', bump: 'roofBump', stage: [0.2, 'Weaving mossy roof shingles…'] },
    { id: 'texture.oakPlank', map: 'woodColor', bump: 'woodBump', stage: [0.28, 'Graining weathered oak timber…'] },
    { id: 'texture.beamWood', map: 'beamWoodColor', bump: 'beamWoodBump' },
  ],
  nature: [
    { id: 'texture.limestoneBlock', map: 'limestoneBlockColor', bump: 'limestoneBlockBump', stage: [0.35, 'Sculpting limestone & cliff rock…'] },
    { id: 'texture.soilSection', map: 'soilColor', bump: 'soilBump' },
    { id: 'texture.terrainDetail', map: 'terrainDetail' },
    { id: 'texture.cliffRock', map: 'rockColor', bump: 'rockBump' },
    { id: 'texture.leafCluster', map: 'leafCluster', stage: [0.46, 'Drawing forest canopy & ferns…'] },
    { id: 'texture.pineBough', map: 'pineBough' },
    { id: 'texture.spruceWhorl', map: 'spruceWhorl' },
    { id: 'texture.fernFrond', map: 'fernFrond' },
    { id: 'texture.flowerPetal', map: 'flowerPetal' },
    { id: 'texture.mushroom', map: 'mushroomAtlas' },
    { id: 'texture.bladeDetail', map: 'bladeDetail' },
    { id: 'texture.foliageAtlas', map: 'foliage3DAtlas' },
    { id: 'texture.smokePuff', map: 'smokeSprite' },
  ],
};

/** Runs one texture's generator, with the values of its atlas entry. */
export function drawTexture(id: TextureId): TextureMaps {
  const t = look(id) as unknown as ProceduralTexture<unknown>;
  return t.generator(t.params);
}

function generateCanvasPartRaw(
  part: keyof typeof TEXTURE_PARTS,
  onProgress?: (pct: number, label: string) => void
): RawTexturePart {
  const out: RawTexturePart = {};
  for (const t of TEXTURE_PARTS[part]) {
    if (t.stage) onProgress?.(...t.stage);
    const maps = drawTexture(t.id);
    out[t.map] = maps.map;
    if (t.bump) {
      if (!maps.bump) throw new Error(`${t.id}: the generator returned no bump map`);
      out[t.bump] = maps.bump;
    }
  }
  return out;
}

export function generateTexturePartRaw(
  part: TexturePart,
  onProgress?: (pct: number, label: string) => void
): RawTexturePart {
  if (part === 'pbr' || part === 'pbrWood') return generatePBRPartRaw(part === 'pbr' ? 'stone' : 'wood', onProgress);
  return generateCanvasPartRaw(part, onProgress);
}

export function generateProceduralTexturesRaw(
  onProgress?: (pct: number, label: string) => void
): RawProceduralTextureBundle {
  return {
    ...generateCanvasPartRaw('masonry', onProgress),
    ...generateCanvasPartRaw('roofTimber', onProgress),
    ...generateCanvasPartRaw('nature', onProgress),
    pbr: forgeProceduralPBRRaw((done, total, label) => onProgress?.(0.58 + (done / total) * 0.42, label)),
  } as RawProceduralTextureBundle;
}


/** 1. Ceramic stoneware plate: off-white glaze with grey kiln smudges, fine veins and specks.
 * No shading is baked in; the light rig shades the rim. */

function generatePBRPartRaw(
  half: PBRHalf,
  onProgress?: (pct: number, label: string) => void
): RawTexturePart {
  if (half === 'stone') onProgress?.(0.58, 'Forging seamless PBR stonework…');
  const pbr = forgeProceduralPBRHalfRaw(half, (done, total, label) => {
    onProgress?.(0.58 + (done / total) * 0.42, label);
  });
  return { pbr };
}

export function collectTextureBundleTransferables(bundle: RawTexturePart): Transferable[] {
  const rawMaps: (RawTextureData | undefined)[] = [
    bundle.plateColor,
    bundle.stoneColor,
    bundle.stoneBump,
    bundle.castleStoneColor,
    bundle.castleStoneBump,
    bundle.roofColor,
    bundle.roofBump,
    bundle.woodColor,
    bundle.woodBump,
    bundle.beamWoodColor,
    bundle.beamWoodBump,
    bundle.limestoneBlockColor,
    bundle.limestoneBlockBump,
    bundle.soilColor,
    bundle.soilBump,
    bundle.terrainDetail,
    bundle.rockColor,
    bundle.rockBump,
    bundle.leafCluster,
    bundle.pineBough,
    bundle.spruceWhorl,
    bundle.fernFrond,
    bundle.flowerPetal,
    bundle.mushroomAtlas,
    bundle.bladeDetail,
    bundle.foliage3DAtlas,
    bundle.smokeSprite,
  ];
  const out: Transferable[] = bundle.pbr ? collectPBRTransferables(bundle.pbr) : [];
  for (const m of rawMaps) if (m) out.push(m.data.buffer);
  return out;
}

/** Dev only (look hot swap): new bytes into a live map, so every material that samples it updates. */
export function refillTexture(tex: THREE.Texture, raw: RawTextureData): void {
  // GPU storage is sized once; a new size needs new storage.
  const img = tex.image as { width: number; height: number };
  if (img.width !== raw.width || img.height !== raw.height) tex.dispose();
  tex.image = { data: raw.data, width: raw.width, height: raw.height };
  tex.needsUpdate = true;
}

export function hydrateProceduralTextures(
  bundle: RawProceduralTextureBundle,
  maxAniso = 8
): ProceduralTextureSet {
  const created: THREE.Texture[] = [];
  const reg = (raw: RawTextureData) => {
    const tex = hydrateRawTexture(raw, maxAniso);
    created.push(tex);
    return tex;
  };

  const pbr = hydrateProceduralPBRMaterials(bundle.pbr, maxAniso);
  return {
    pbr,
    plateColor: reg(bundle.plateColor),
    stoneColor: reg(bundle.stoneColor),
    stoneBump: reg(bundle.stoneBump),
    castleStoneColor: reg(bundle.castleStoneColor),
    castleStoneBump: reg(bundle.castleStoneBump),
    roofColor: reg(bundle.roofColor),
    roofBump: reg(bundle.roofBump),
    woodColor: reg(bundle.woodColor),
    woodBump: reg(bundle.woodBump),
    beamWoodColor: reg(bundle.beamWoodColor),
    beamWoodBump: reg(bundle.beamWoodBump),
    limestoneBlockColor: reg(bundle.limestoneBlockColor),
    limestoneBlockBump: reg(bundle.limestoneBlockBump),
    soilColor: reg(bundle.soilColor),
    soilBump: reg(bundle.soilBump),
    terrainDetail: reg(bundle.terrainDetail),
    rockColor: reg(bundle.rockColor),
    rockBump: reg(bundle.rockBump),
    leafCluster: reg(bundle.leafCluster),
    pineBough: reg(bundle.pineBough),
    spruceWhorl: reg(bundle.spruceWhorl),
    fernFrond: reg(bundle.fernFrond),
    flowerPetal: reg(bundle.flowerPetal),
    mushroomAtlas: reg(bundle.mushroomAtlas),
    bladeDetail: reg(bundle.bladeDetail),
    foliage3DAtlas: reg(bundle.foliage3DAtlas),
    smokeSprite: reg(bundle.smokeSprite),
    dispose: () => {
      pbr.dispose();
      for (const t of created) t.dispose();
    },
  };
}
