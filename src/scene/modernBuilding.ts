import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { LAYOUT } from './layout';
import { fbm2D, mulberry32, smoothstep } from './noise';
import { getTerrainHeight } from './terrain';
import { type WaterMaterial } from './water';
import type { ParticleField } from './particles';
import type { ProceduralTextureSet } from './textures';
import { createCrossedLeafGeo } from './architecture';

export interface ModernBuildingHandle {
  group: THREE.Group;
  update: (time: number, dt: number) => void;
  setNight: (nightE: number) => void;
}

/**
 * Generates procedural architectural board-formed concrete PBR textures (albedo + bump + roughness)
 * with subtle horizontal formwork plank seams, recessed tie-rod holes, limestone aggregate speckle,
 * and organic subtle tonal variation so the modern concrete feels tactile at macro zoom.
 */
function createBoardConcreteTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T
): { map: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture } {
  const size = 512;
  const colCanvas = document.createElement('canvas');
  colCanvas.width = size;
  colCanvas.height = size;
  const cCtx = colCanvas.getContext('2d')!;

  const bmpCanvas = document.createElement('canvas');
  bmpCanvas.width = size;
  bmpCanvas.height = size;
  const bCtx = bmpCanvas.getContext('2d')!;

  const rghCanvas = document.createElement('canvas');
  rghCanvas.width = size;
  rghCanvas.height = size;
  const rCtx = rghCanvas.getContext('2d')!;

  const cImg = cCtx.createImageData(size, size);
  const bImg = bCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);

  const plankCount = 8;
  const plankH = size / plankCount;

  for (let y = 0; y < size; y++) {
    const plankIdx = Math.floor(y / plankH);
    const localY = (y % plankH) / plankH;
    // Periodic-safe horizontal seam groove
    const seamDist = Math.min(localY, 1 - localY);
    const seam = 1.0 - smoothstep(0.0, 0.032, seamDist);
    const plankTone = ((Math.sin(plankIdx * 12.9898 + 4.1) * 43758.5453) % 1 + 1) % 1;

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      // Tile-seamless domain warp via sin/cos wrapping
      const nx = Math.cos(u * Math.PI * 2);
      const ny = Math.sin(u * Math.PI * 2);
      const nz = Math.cos(v * Math.PI * 2);
      const nw = Math.sin(v * Math.PI * 2);
      const macro = fbm2D(nx * 1.4 + nz * 0.7 + 3.1, ny * 1.4 + nw * 0.7 - 1.9, 3, 41);
      const mid = fbm2D(nx * 4.2 - nw * 2.1 + 7.2, ny * 4.2 + nz * 2.1 + 2.4, 3, 73);
      const fine = fbm2D(x * 0.17 + 1.3, y * 0.17 + 5.7, 2, 109);
      const streak = fbm2D(nx * 5.0 + 1.7, v * 1.6 + 8.3, 2, 131);

      // Subtle formwork tie-rod dimples (2 per plank)
      const tieU = ((u * 2.0 + (plankIdx % 2) * 0.5) % 1.0) - 0.5;
      const tieV = localY - 0.5;
      const tieR = Math.hypot(tieU * 2.0, tieV * 0.55);
      const tieHole = 1.0 - smoothstep(0.020, 0.046, tieR);

      // Warm stone-grey architectural concrete palette (#9e9688 .. #b8b0a0)
      let shade = 0.65 + (macro - 0.5) * 0.14 + (mid - 0.5) * 0.08 + (fine - 0.5) * 0.055;
      shade += (plankTone - 0.5) * 0.045;
      shade -= (streak - 0.5) * 0.035;
      shade -= seam * 0.14;
      shade -= tieHole * 0.22;

      const r = Math.max(0, Math.min(255, Math.round(shade * 238)));
      const g = Math.max(0, Math.min(255, Math.round(shade * 228)));
      const b = Math.max(0, Math.min(255, Math.round(shade * 212)));

      const bump = Math.max(
        0,
        Math.min(255, Math.round((0.55 + (mid - 0.5) * 0.24 + (fine - 0.5) * 0.22 - seam * 0.35 - tieHole * 0.45) * 255))
      );
      const rough = Math.max(
        0,
        Math.min(255, Math.round((0.83 + (macro - 0.5) * 0.10 + (fine - 0.5) * 0.08 + seam * 0.10) * 255))
      );

      const idx = (y * size + x) * 4;
      cImg.data[idx] = r;
      cImg.data[idx + 1] = g;
      cImg.data[idx + 2] = b;
      cImg.data[idx + 3] = 255;

      bImg.data[idx] = bump;
      bImg.data[idx + 1] = bump;
      bImg.data[idx + 2] = bump;
      bImg.data[idx + 3] = 255;

      rImg.data[idx] = rough;
      rImg.data[idx + 1] = rough;
      rImg.data[idx + 2] = rough;
      rImg.data[idx + 3] = 255;
    }
  }

  cCtx.putImageData(cImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const prep = (canvas: HTMLCanvasElement, srgb: boolean) => {
    const tex = track(new THREE.CanvasTexture(canvas));
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(1.35, 1.35);
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = 8;
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  return {
    map: prep(colCanvas, true),
    bumpMap: prep(bmpCanvas, false),
    roughnessMap: prep(rghCanvas, false),
  };
}

/**
 * Generates warm architectural honey-oak plank floor / interior slat texture for glowing modern rooms.
 */
function createWarmOakInteriorTexture(
  track: <T extends { dispose: () => void }>(obj: T) => T
): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);

  const planks = 10;
  const pW = size / planks;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const pIdx = Math.floor(x / pW);
      const localX = (x % pW) / pW;
      const seam = 1.0 - smoothstep(0.0, 0.05, Math.min(localX, 1 - localX));
      const grain = fbm2D(x * 0.24 + pIdx * 3.7, y * 0.035 + pIdx * 1.9, 3, 211);
      const pVar = ((Math.sin(pIdx * 19.3 + 2.7) * 43758.5453) % 1 + 1) % 1;
      const tone = 0.78 + (grain - 0.5) * 0.20 + (pVar - 0.5) * 0.12 - seam * 0.18;
      const idx = (y * size + x) * 4;
      img.data[idx] = Math.max(0, Math.min(255, Math.round(tone * 246)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.round(tone * 194)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.round(tone * 112)));
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = track(new THREE.CanvasTexture(canvas));
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2.0, 2.0);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function mergeStaticGroupByMaterial(
  root: THREE.Object3D,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  exclude: Set<THREE.Object3D>
): void {
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const relMat = new THREE.Matrix4();
  const buckets = new Map<
    string,
    { mat: THREE.Material; castShadow: boolean; receiveShadow: boolean; meshes: THREE.Mesh[] }
  >();
  const matIds = new Map<THREE.Material, number>();
  let nextId = 1;

  const walk = (obj: THREE.Object3D) => {
    if (exclude.has(obj)) return;
    if (obj instanceof THREE.Mesh && !(obj instanceof THREE.InstancedMesh)) {
      const mat = Array.isArray(obj.material) ? null : obj.material;
      const geo = obj.geometry;
      if (mat && geo && geo.attributes.position) {
        let mid = matIds.get(mat);
        if (mid === undefined) {
          mid = nextId++;
          matIds.set(mat, mid);
        }
        const key = `${mid}_${obj.castShadow ? 1 : 0}_${obj.receiveShadow ? 1 : 0}_${geo.attributes.uv ? 1 : 0}_${obj.renderOrder}`;
        let b = buckets.get(key);
        if (!b) {
          b = { mat, castShadow: obj.castShadow, receiveShadow: obj.receiveShadow, meshes: [] };
          buckets.set(key, b);
        }
        b.meshes.push(obj);
      }
      return;
    }
    for (const c of obj.children) walk(c);
  };
  walk(root);

  for (const b of buckets.values()) {
    if (b.meshes.length < 2) continue;
    const geos: THREE.BufferGeometry[] = [];
    for (const m of b.meshes) {
      const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      relMat.multiplyMatrices(invRoot, m.matrixWorld);
      g.applyMatrix4(relMat);
      if (!g.attributes.normal) g.computeVertexNormals();
      for (const attrName of Object.keys(g.attributes)) {
        if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
          g.deleteAttribute(attrName);
        }
      }
      geos.push(g);
    }
    const merged = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    if (!merged) continue;
    track(merged);
    const mergedMesh = new THREE.Mesh(merged, b.mat);
    mergedMesh.castShadow = b.castShadow;
    mergedMesh.receiveShadow = b.receiveShadow;
    mergedMesh.renderOrder = b.meshes[0].renderOrder;
    root.add(mergedMesh);
    for (const m of b.meshes) m.parent?.remove(m);
  }
}

/**
 * Builds the 3-level cantilevered architectural modern green-roof residence for `?scene=modern`.
 *
 * Local coordinate convention (group rotated by LAYOUT.modernBuilding.rotY ≈ 1.04 rad):
 *   +Z_local runs right-and-slightly-forward (front-left glazed facade toward front corner)
 *   +X_local runs right-and-back (toward the cantilevered right wing over the turquoise stream)
 *   +Y_local is vertical up from ground base y = 0
 */
export function buildModernBuilding(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  _water: WaterMaterial,
  particles: ParticleField
): ModernBuildingHandle {
  const group = new THREE.Group();
  group.name = 'modernBuilding';

  const mbX = LAYOUT.modernBuilding.x;
  const mbZ = LAYOUT.modernBuilding.z;
  const baseY = getTerrainHeight(mbX, mbZ) + 0.08;
  group.position.set(mbX, baseY, mbZ);
  group.rotation.y = LAYOUT.modernBuilding.rotY;

  // =========================================================================
  // 1. PROCEDURAL ARCHITECTURAL MATERIALS
  // =========================================================================
  const concTex = createBoardConcreteTextures(track);
  const concreteMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xd8d0c3,
      map: concTex.map,
      bumpMap: concTex.bumpMap,
      bumpScale: 0.028,
      roughnessMap: concTex.roughnessMap,
      roughness: 0.88,
      metalness: 0.03,
      envMapIntensity: 0.42,
    })
  );

  // Slightly darker weathered architectural concrete for lower foundation piers, diagonal struts & parapet inner cheeks
  const darkConcreteMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x9b9488,
      map: concTex.map,
      bumpMap: concTex.bumpMap,
      bumpScale: 0.032,
      roughnessMap: concTex.roughnessMap,
      roughness: 0.91,
      metalness: 0.03,
      envMapIntensity: 0.36,
    })
  );

  // Crisp charcoal/anthracite steel fascia, window mullions & cladding panels
  const steelMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x252826,
      roughness: 0.38,
      metalness: 0.62,
      envMapIntensity: 0.72,
    })
  );

  // Dark soil substrate inside each green roof parapet tray
  const roofSoilMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x2d2419,
      roughness: 0.96,
      metalness: 0.0,
    })
  );

  // Warm illuminated architectural honey-oak interior floor & walls (golden amber day glow -> radiant night!)
  const oakTex = createWarmOakInteriorTexture(track);
  const interiorWoodMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xf4c47a,
      map: oakTex,
      emissive: new THREE.Color(0xf0a642),
      emissiveMap: oakTex,
      emissiveIntensity: 0.92,
      roughness: 0.58,
      metalness: 0.04,
      envMapIntensity: 0.28,
    })
  );

  // Warm architectural interior plaster ceiling / back wall (creamy golden sunlight glow)
  const interiorWallMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffe0ac,
      emissive: new THREE.Color(0xf6b254),
      emissiveIntensity: 0.76,
      roughness: 0.78,
      metalness: 0.02,
    })
  );

  // Darker cool-warm shaded lower-floor studio interior (matches darker moody ground-floor glazing in reference!)
  const lowerInteriorMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x625444,
      emissive: new THREE.Color(0x885c2e),
      emissiveIntensity: 0.16,
      roughness: 0.78,
      metalness: 0.05,
    })
  );

  // Recessed warm architectural ceiling downlight discs
  const downlightMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xfff0d0,
      emissive: new THREE.Color(0xffbe68),
      emissiveIntensity: 2.2,
      roughness: 0.2,
    })
  );

  // Architectural tinted reflective curtain-wall glazing (clear view into 3D interiors + sky reflection!)
  const glassMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0x16242b,
      roughness: 0.08,
      metalness: 0.10,
      transparent: true,
      opacity: 0.24,
      reflectivity: 0.92,
      envMapIntensity: 1.45,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );

  // Smoked glass balcony balustrade panels
  const balconyGlassMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0x3b4d56,
      roughness: 0.10,
      metalness: 0.14,
      transparent: true,
      opacity: 0.28,
      reflectivity: 0.90,
      envMapIntensity: 1.35,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );

  // Helper: place an axis-aligned box in building local coordinates [x0..x1, y0..y1, z0..z1]
  // Using unique non-overlapping coordinates avoids coplanar z-fighting completely.
  const addBox = (
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    mat: THREE.Material,
    castShadow = true,
    receiveShadow = true
  ): THREE.Mesh => {
    const w = Math.abs(x1 - x0);
    const h = Math.abs(y1 - y0);
    const d = Math.abs(z1 - z0);
    const geo = track(new THREE.BoxGeometry(w, h, d));
    // Scale UVs proportionally to physical size so board-formed concrete never stretches!
    const uvAttr = geo.attributes.uv;
    const normAttr = geo.attributes.normal;
    const posAttr = geo.attributes.position;
    const uvScale = 0.55;
    for (let i = 0; i < posAttr.count; i++) {
      const nx = Math.abs(normAttr.getX(i));
      const ny = Math.abs(normAttr.getY(i));
      const px = posAttr.getX(i) + (x0 + x1) * 0.5;
      const py = posAttr.getY(i) + (y0 + y1) * 0.5;
      const pz = posAttr.getZ(i) + (z0 + z1) * 0.5;
      if (ny > 0.5) {
        uvAttr.setXY(i, px * uvScale, pz * uvScale);
      } else if (nx > 0.5) {
        uvAttr.setXY(i, pz * uvScale, py * uvScale);
      } else {
        uvAttr.setXY(i, px * uvScale, py * uvScale);
      }
    }
    uvAttr.needsUpdate = true;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set((x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    group.add(mesh);
    return mesh;
  };

  // Helper: build a recessed concrete parapet green-roof tray (4 thick coping walls + soil floor)
  // Returns bounds for green-roof vegetation scatter.
  interface GreenRoofBed {
    x0: number;
    x1: number;
    z0: number;
    z1: number;
    y: number;
    density: number;
  }
  const greenBeds: GreenRoofBed[] = [];

  const addGreenRoofTray = (
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    slabBotY: number,
    copingTopY: number,
    lipT = 0.14,
    density = 1.0
  ) => {
    const soilY = copingTopY - 0.095;
    // Solid structural roof slab beneath soil
    addBox(x0, slabBotY, z0, x1, soilY - 0.01, z1, concreteMat);
    // Four perimeter coping parapets cleanly mitered without overlap
    addBox(x0, soilY - 0.01, z0, x1, copingTopY, z0 + lipT, concreteMat);
    addBox(x0, soilY - 0.01, z1 - lipT, x1, copingTopY, z1, concreteMat);
    addBox(x0, soilY - 0.01, z0 + lipT, x0 + lipT, copingTopY, z1 - lipT, concreteMat);
    addBox(x1 - lipT, soilY - 0.01, z0 + lipT, x1, copingTopY, z1 - lipT, concreteMat);
    // Recessed dark soil bed
    addBox(x0 + lipT + 0.004, soilY - 0.01, z0 + lipT + 0.004, x1 - lipT - 0.004, soilY + 0.025, z1 - lipT - 0.004, roofSoilMat, false, true);
    greenBeds.push({
      x0: x0 + lipT + 0.05,
      x1: x1 - lipT - 0.05,
      z0: z0 + lipT + 0.05,
      z1: z1 - lipT - 0.05,
      y: soilY + 0.025,
      density,
    });
  };

  // Helper: build a curtain wall with dark steel mullions + recessed glass pane
  const addCurtainWallZ = (
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    z: number,
    bays: number,
    mullionW = 0.042
  ) => {
    // Top & bottom tracks
    addBox(x0, y0, z - 0.032, x1, y0 + 0.042, z + 0.032, steelMat);
    addBox(x0, y1 - 0.045, z - 0.032, x1, y1, z + 0.032, steelMat);
    // Vertical mullions
    for (let i = 0; i <= bays; i++) {
      const mx = x0 + ((x1 - x0) * i) / bays;
      addBox(mx - mullionW * 0.5, y0 + 0.042, z - 0.034, mx + mullionW * 0.5, y1 - 0.045, z + 0.034, steelMat);
    }
    // Single clean glass sheet centered inside track
    const gMesh = addBox(x0 + 0.02, y0 + 0.044, z - 0.008, x1 - 0.02, y1 - 0.047, z + 0.008, glassMat, false, false);
    gMesh.renderOrder = 3;
  };

  const addCurtainWallX = (
    z0: number,
    z1: number,
    y0: number,
    y1: number,
    x: number,
    bays: number,
    mullionW = 0.042
  ) => {
    addBox(x - 0.032, y0, z0, x + 0.032, y0 + 0.042, z1, steelMat);
    addBox(x - 0.032, y1 - 0.045, z0, x + 0.032, y1, z1, steelMat);
    for (let i = 0; i <= bays; i++) {
      const mz = z0 + ((z1 - z0) * i) / bays;
      addBox(x - 0.034, y0 + 0.042, mz - mullionW * 0.5, x + 0.034, y1 - 0.045, mz + mullionW * 0.5, steelMat);
    }
    const gMesh = addBox(x - 0.008, y0 + 0.044, z0 + 0.02, x + 0.008, y1 - 0.047, z1 - 0.02, glassMat, false, false);
    gMesh.renderOrder = 3;
  };

  // Helper: smoked glass balustrade with slim dark metal handrail and corner stanchions
  const addBalconyRailing = (
    pts: Array<[number, number]>,
    baseYLocal: number,
    railH = 0.36
  ) => {
    const postR = 0.018;
    for (let i = 0; i < pts.length; i++) {
      const [px, pz] = pts[i];
      addBox(px - postR, baseYLocal, pz - postR, px + postR, baseYLocal + railH, pz + postR, steelMat);
      if (i < pts.length - 1) {
        const [nx, nz] = pts[i + 1];
        const dx = nx - px;
        const dz = nz - pz;
        const len = Math.hypot(dx, dz);
        const ang = Math.atan2(dx, dz);
        // Top metal handrail bar
        const barGeo = track(new THREE.BoxGeometry(0.022, 0.020, len));
        const bar = new THREE.Mesh(barGeo, steelMat);
        bar.position.set((px + nx) * 0.5, baseYLocal + railH - 0.010, (pz + nz) * 0.5);
        bar.rotation.y = ang;
        bar.castShadow = true;
        group.add(bar);
        // Bottom metal glazing shoe
        const shoeGeo = track(new THREE.BoxGeometry(0.022, 0.018, len));
        const shoe = new THREE.Mesh(shoeGeo, steelMat);
        shoe.position.set((px + nx) * 0.5, baseYLocal + 0.014, (pz + nz) * 0.5);
        shoe.rotation.y = ang;
        group.add(shoe);
        // Smoked glass panel
        const panelGeo = track(new THREE.BoxGeometry(0.014, railH - 0.056, Math.max(0.04, len - 0.03)));
        const panel = new THREE.Mesh(panelGeo, balconyGlassMat);
        panel.position.set((px + nx) * 0.5, baseYLocal + railH * 0.5, (pz + nz) * 0.5);
        panel.rotation.y = ang;
        panel.renderOrder = 4;
        group.add(panel);
      }
    }
  };

  // =========================================================================
  // 2. LOWER-LEFT GROUND FLOOR VOLUME + FOUNDATION PLINTH + ARCHED WATER CULVERT
  //    Local bounds: x ∈ [-2.05, 0.35], z ∈ [-1.60, 0.96], y ∈ [0.18, 1.38]
  // =========================================================================
  // Deep foundation plinth anchoring cleanly into the hillside (zero floating!)
  addBox(-1.95, -0.85, -1.45, 0.25, 0.20, 0.84, darkConcreteMat);
  // Thick cantilevered lower-floor concrete floor slab
  addBox(-2.12, 0.16, -1.64, 0.38, 0.34, 1.00, concreteMat);
  // Signature thick vertical concrete structural corner pier at front-center corner (-X / +Z)
  addBox(-2.12, 0.34, 0.62, -1.72, 1.38, 1.00, concreteMat);
  // Heavy foundation stub pier directly below front corner pier
  addBox(-2.08, -0.75, 0.64, -1.74, 0.16, 0.96, darkConcreteMat);
  // Rear concrete shear wall on back-left (-Z) and interior divider wall
  addBox(-2.02, 0.34, -1.60, -1.72, 1.38, -1.32, concreteMat);
  addBox(-1.72, 0.34, -1.58, 0.32, 1.38, -1.36, darkConcreteMat);
  // Recessed lower-floor studio interior (floor, back walls, desk/bench silhouette)
  addBox(-1.70, 0.342, -1.35, 0.28, 0.39, 0.62, lowerInteriorMat, false, true);
  addBox(-0.65, 0.39, -1.15, 0.22, 1.34, -0.35, lowerInteriorMat); // inner stairwell core wall
  addBox(-1.35, 0.39, -0.65, -0.82, 0.68, -0.25, interiorWoodMat); // minimalist low oak studio bench
  // Lower-floor recessed dark-framed glazing: front-left (-X) & front-right (+Z)
  addCurtainWallX(-1.32, 0.62, 0.34, 1.38, -1.86, 3, 0.040);
  addCurtainWallZ(-1.72, 0.28, 0.34, 1.38, 0.80, 3, 0.040);

  // Small arched ribbed concrete drainage culvert & subtle water veil tucked under the lower slab!
  const waterExcl = new Set<THREE.Object3D>();
  {
    const culvGroup = new THREE.Group();
    culvGroup.position.set(-1.18, 0.12, 0.82);
    // Dark recessed culvert shadow throat
    const throatGeo = track(new THREE.CylinderGeometry(0.24, 0.24, 0.42, 14, 1, false, 0, Math.PI));
    throatGeo.rotateZ(Math.PI / 2);
    throatGeo.rotateY(Math.PI / 2);
    const throat = new THREE.Mesh(throatGeo, steelMat);
    throat.position.set(0, -0.18, 0.02);
    culvGroup.add(throat);
    // Corrugated ribbed stone/concrete culvert arch shell
    for (let r = 0; r < 5; r++) {
      const archGeo = track(new THREE.TorusGeometry(0.29 - r * 0.008, 0.036, 7, 16, Math.PI));
      const archMesh = new THREE.Mesh(archGeo, darkConcreteMat);
      archMesh.position.set(0, -0.18, 0.16 - r * 0.068);
      archMesh.castShadow = true;
      archMesh.receiveShadow = true;
      culvGroup.add(archMesh);
    }
    // Delicate semi-transparent aerated water streaks over the arch culvert (never an opaque blue blob!)
    const trickleMat = track(
      new THREE.MeshStandardMaterial({
        color: 0xdbe6e8,
        roughness: 0.28,
        metalness: 0.05,
        transparent: true,
        opacity: 0.36,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    const fallGeo = track(new THREE.PlaneGeometry(0.36, 0.44, 6, 10));
    const fp = fallGeo.attributes.position;
    for (let i = 0; i < fp.count; i++) {
      const px = fp.getX(i);
      const py = fp.getY(i);
      const t = (0.22 - py) / 0.44;
      const archCurve = Math.cos((px / 0.18) * (Math.PI * 0.44)) * 0.11;
      fp.setXYZ(i, px, 0.04 - t * t * 0.36 + archCurve * (1 - t * 0.5), 0.12 + t * 0.24 + archCurve * 0.4);
    }
    fallGeo.computeVertexNormals();
    const fallMesh = new THREE.Mesh(fallGeo, trickleMat);
    fallMesh.name = 'modernBuildingWaterfall';
    fallMesh.renderOrder = 2;
    culvGroup.add(fallMesh);
    waterExcl.add(fallMesh);
    group.add(culvGroup);
  }

  // =========================================================================
  // 3. MAIN SECOND-FLOOR CANTILEVERED LEFT VOLUME (WARM GLAZED LIVING ROOM + BALCONY + GREEN ROOF)
  //    Local bounds: x ∈ [-2.32, 0.58], z ∈ [-1.96, 1.18], y ∈ [1.38, 2.74]
  // =========================================================================
  // Thick cantilevered concrete floor slab projecting out over lower floor
  addBox(-2.34, 1.38, -1.96, 0.58, 1.56, 1.18, concreteMat);
  // Dark anthracite corner structural steel column at (-2.16, 1.00) matching reference
  addBox(-2.22, 1.56, 0.90, -2.02, 2.52, 1.10, steelMat);
  // Recessed warm honey-oak living-room floor + warm glowing interior back/side walls + ceiling!
  addBox(-2.06, 1.562, -1.78, 0.44, 1.60, 0.92, interiorWoodMat, false, true);
  // Warm interior walls (rear -Z, inner +X divider, warm ceiling soffit)
  addBox(-2.06, 1.60, -1.80, 0.44, 2.48, -1.66, interiorWallMat);
  addBox(0.32, 1.60, -1.66, 0.46, 2.48, 0.72, interiorWallMat);
  addBox(-2.14, 2.42, -1.82, 0.48, 2.49, 0.96, interiorWallMat, false, false);
  // Subtle interior architectural timber slat accent & warm living-room dining table silhouette
  addBox(-1.28, 1.60, -1.10, -0.38, 1.88, -0.58, interiorWoodMat);
  addBox(-1.82, 1.60, -1.58, -1.25, 2.28, -1.44, darkConcreteMat);
  // Warm ceiling downlight discs visible through the glazing
  for (const [lx, lz] of [[-1.45, -0.85], [-0.55, -0.85], [-1.45, 0.18], [-0.55, 0.18]]) {
    const dl = new THREE.Mesh(track(new THREE.CylinderGeometry(0.06, 0.06, 0.02, 10)), downlightMat);
    dl.position.set(lx, 2.415, lz);
    group.add(dl);
  }
  // Floor-to-ceiling dark-mullion glass curtain walls (inset from balcony edge!)
  addCurtainWallX(-1.74, 0.90, 1.56, 2.48, -2.04, 3, 0.030);
  addCurtainWallZ(-2.02, 0.34, 1.56, 2.48, 0.90, 3, 0.030);
  // Wrap-around cantilevered smoked-glass balustrade along front-left (-X) and corner (+Z)
  addBalconyRailing(
    [
      [-2.30, -1.86],
      [-2.30, 1.14],
      [-1.58, 1.14],
    ],
    1.56,
    0.36
  );
  // Concrete planter box ledge along the front-right edge of level 2 (holds cascading lower vines!)
  addBox(-1.58, 1.56, 0.94, 0.25, 1.76, 1.18, concreteMat);
  addBox(-1.50, 1.70, 0.98, 0.18, 1.78, 1.14, roofSoilMat, false, true);
  // Bold dark charcoal fascia band beneath the green-roof concrete coping
  addBox(-2.36, 2.46, -2.00, 0.62, 2.60, 1.22, steelMat);
  // Thick concrete green-roof parapet tray on level 2!
  addGreenRoofTray(-2.34, -1.98, 0.60, 1.20, 2.58, 2.84, 0.15, 1.15);

  // =========================================================================
  // 4. CENTRAL RECESSED ENTRY CORE + DARK CLADDING + FLOATING GARDEN STEPS
  // =========================================================================
  // Upper dark anthracite cladding connector between Left Volume and Right Wing
  addBox(0.38, 1.48, -1.25, 1.14, 2.68, 0.98, steelMat);
  // Recessed warm-lit ground-floor entry foyer right between Lower-Left and Right-Wing struts!
  addBox(0.24, 0.16, -0.95, 1.28, 0.30, 1.22, concreteMat); // entry landing slab
  addBox(0.32, 0.30, -0.88, 1.18, 1.48, -0.72, interiorWallMat); // warm lit rear entry wall
  addBox(0.32, 0.30, -0.72, 0.44, 1.48, 0.85, interiorWallMat); // warm left foyer cheek wall
  addBox(0.34, 1.40, -0.82, 1.18, 1.48, 0.92, interiorWallMat, false, false);
  addCurtainWallZ(0.38, 1.12, 0.30, 1.46, 0.82, 2, 0.040);

  // 6 wide floating pale-concrete garden steps anchored cleanly along terrain down toward the stone bridge!
  group.updateMatrixWorld(true);
  const stepCount = 6;
  const stepPositions: Array<{ sx: number; sy: number; sz: number; sw: number }> = [];
  for (let s = 0; s < stepCount; s++) {
    const f = s / (stepCount - 1);
    const sx = 0.72 + f * 0.12;
    const sz = 1.24 + s * 0.28;
    const sw = 0.96 + f * 0.18;
    const wp = new THREE.Vector3(sx, 0, sz).applyMatrix4(group.matrixWorld);
    const groundLocalY = getTerrainHeight(wp.x, wp.z) - baseY;
    const sy = Math.max(groundLocalY + 0.09, 0.20 - f * 0.36);
    stepPositions.push({ sx, sy, sz, sw });
    addBox(sx - sw * 0.5, sy - 0.075, sz - 0.115, sx + sw * 0.5, sy, sz + 0.115, concreteMat);
    // Dark recessed riser shadow under each floating step
    addBox(sx - sw * 0.44, sy - 0.18, sz - 0.08, sx + sw * 0.44, sy - 0.075, sz + 0.05, darkConcreteMat);
  }

  // =========================================================================
  // 5. RIGHT CANTILEVERED WING OVERHANGING THE STREAM + DIAGONAL CONCRETE STRUTS
  //    Local bounds: x ∈ [0.96, 2.52], z ∈ [-0.15, 2.58], y ∈ [1.58, 2.94]
  // =========================================================================
  // Two sculptural angled diagonal concrete V-pillars anchoring the cantilevered wing into the riverbank!
  const addDiagonalStrut = (topX: number, topZ: number, botX: number, botZ: number, w: number, d: number) => {
    const topP = new THREE.Vector3(topX, 1.62, topZ);
    const botP = new THREE.Vector3(botX, -0.78, botZ);
    const dir = new THREE.Vector3().subVectors(topP, botP);
    const len = dir.length();
    const strutGeo = track(new THREE.BoxGeometry(w, len, d));
    const strut = new THREE.Mesh(strutGeo, darkConcreteMat);
    strut.position.copy(botP).addScaledVector(dir, 0.5);
    strut.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
    strut.castShadow = true;
    strut.receiveShadow = true;
    group.add(strut);
  };
  addDiagonalStrut(1.52, 1.72, 1.12, 1.34, 0.44, 0.34);
  addDiagonalStrut(2.12, 1.68, 1.62, 1.26, 0.38, 0.30);

  // Cantilevered concrete floor deck extending forward into balcony (+Z)
  addBox(0.96, 1.56, -0.22, 2.54, 1.74, 2.74, concreteMat);
  // Thick monolithic board-formed concrete front-left cheek wall facing the viewer
  addBox(0.96, 1.74, -0.18, 1.18, 2.66, 2.02, concreteMat);
  // Rear concrete/dark wall of right wing
  addBox(1.18, 1.74, -0.22, 2.50, 2.66, -0.04, darkConcreteMat);
  // Warm-lit oak floor & glowing interior plaster walls + ceiling of right wing!
  addBox(1.18, 1.742, -0.02, 2.46, 1.78, 2.08, interiorWoodMat, false, true);
  addBox(1.182, 1.78, -0.02, 1.26, 2.62, 1.98, interiorWallMat);
  addBox(1.18, 1.78, -0.04, 2.46, 2.62, 0.08, interiorWallMat);
  addBox(1.18, 2.58, -0.02, 2.48, 2.66, 2.12, interiorWallMat, false, false);
  // Right-wing warm ceiling downlights
  for (const [lx, lz] of [[1.62, 1.05], [2.14, 1.05]]) {
    const dl = new THREE.Mesh(track(new THREE.CylinderGeometry(0.055, 0.055, 0.02, 10)), downlightMat);
    dl.position.set(lx, 2.575, lz);
    group.add(dl);
  }
  // Right-wing floor-to-ceiling glazed front (+Z) & river-side (+X) curtain walls
  addCurtainWallZ(1.18, 2.44, 1.74, 2.64, 2.02, 2, 0.028);
  addCurtainWallX(-0.04, 2.02, 1.74, 2.64, 2.44, 2, 0.028);
  // Cantilevered balcony smoked-glass railing wrapping front (+Z) and river-side (+X)
  addBalconyRailing(
    [
      [1.04, 2.06],
      [1.04, 2.70],
      [2.50, 2.70],
      [2.50, 2.06],
    ],
    1.74,
    0.34
  );
  // Crisp overhanging charcoal steel eaves / fascia above right wing
  addBox(0.94, 2.64, -0.26, 2.66, 2.75, 2.52, steelMat);
  // Second lush concrete green-roof parapet tray atop right wing!
  addGreenRoofTray(0.96, -0.24, 2.58, 2.38, 2.74, 2.98, 0.14, 1.1);

  // =========================================================================
  // 6. TOP PENTHOUSE CLERESTORY PAVILION + THIRD GREEN ROOF
  //    Local bounds: x ∈ [-0.15, 2.05], z ∈ [-2.42, -0.26], y ∈ [2.80, 3.68]
  // =========================================================================
  // Dark recessed structural core & warm clerestory corner glazing
  addBox(-0.05, 2.80, -2.28, 1.88, 3.42, -1.68, steelMat);
  addBox(-0.05, 2.80, -1.68, 0.35, 3.42, -0.42, steelMat);
  // Warm interior floor & back walls of penthouse visible through clerestory glass
  addBox(0.32, 2.802, -1.68, 1.86, 2.84, -0.42, interiorWoodMat, false, true);
  addBox(0.32, 2.84, -1.68, 1.86, 3.40, -1.56, interiorWallMat);
  addBox(0.32, 2.84, -1.56, 0.42, 3.40, -0.44, interiorWallMat);
  addBox(0.32, 3.35, -1.68, 1.86, 3.42, -0.42, interiorWallMat, false, false);
  // Clerestory glass bands on +Z (front-right) and +X (right)
  addCurtainWallZ(0.35, 1.86, 2.80, 3.42, -0.44, 3, 0.036);
  addCurtainWallX(-1.68, -0.44, 2.80, 3.42, 1.86, 2, 0.036);
  // Bold overhanging white-grey concrete parapet roof tray + lush third green roof meadow!
  addGreenRoofTray(-0.28, -2.54, 2.18, -0.18, 3.42, 3.70, 0.15, 1.25);

  // Subtle rear upper terrace parapet step behind the right wing (matches crop_building.png back-right)
  addGreenRoofTray(1.52, -1.78, 2.52, -0.24, 2.98, 3.24, 0.12, 0.8);

  // =========================================================================
  // 7. LUSH GREEN ROOF MEADOWS + CASCADING TRAILING VINES (1 instanced draw call!)
  // =========================================================================
  const rng = mulberry32(44091);
  const foliageGeo = track(createCrossedLeafGeo(0.145));
  const foliageMat = track(
    new THREE.MeshLambertMaterial({
      color: 0xffffff,
      map: textures.leafCluster,
      alphaTest: 0.30,
      alphaToCoverage: true,
      side: THREE.FrontSide,
    })
  );

  const tuftMatrices: THREE.Matrix4[] = [];
  const tuftColors: THREE.Color[] = [];
  const dummy = new THREE.Object3D();

  // Populate all green roof parapet trays with fine velvety sedum, wild grass & natural rooftop herbs
  for (const bed of greenBeds) {
    const area = (bed.x1 - bed.x0) * (bed.z1 - bed.z0);
    const count = Math.round(area * 115 * bed.density);
    for (let i = 0; i < count; i++) {
      const gx = bed.x0 + rng() * (bed.x1 - bed.x0);
      const gz = bed.z0 + rng() * (bed.z1 - bed.z0);
      const edgeDist = Math.min(gx - bed.x0, bed.x1 - gx, gz - bed.z0, bed.z1 - gz);
      const isAccent = rng() < 0.13;
      const sc = isAccent ? 0.95 + rng() * 0.65 : 0.56 + rng() * 0.48;
      const yOff = isAccent ? 0.060 : 0.024 + Math.min(0.032, edgeDist * 0.06);
      dummy.position.set(gx, bed.y + yOff, gz);
      dummy.rotation.set((rng() - 0.5) * 0.32, rng() * Math.PI * 2, (rng() - 0.5) * 0.32);
      dummy.scale.set(sc * 1.18, sc * (isAccent ? 1.05 : 0.58), sc * 1.18);
      dummy.updateMatrix();
      tuftMatrices.push(dummy.matrix.clone());

      // Natural olive-moss green-roof meadow palette matched closely to crop_building.png (#57642c)
      const h = 0.205 + rng() * 0.055;
      const s = 0.36 + rng() * 0.18;
      const l = (isAccent ? 0.23 : 0.19) + rng() * 0.11;
      tuftColors.push(new THREE.Color().setHSL(h, s, l));
    }
  }

  // Lush trailing cascading hanging vines spilling over concrete parapets & level-2 planter!
  // Matches the signature delicate cascading garlands in crop_building.png!
  const addVineCurtain = (
    x0: number,
    x1: number,
    zFront: number,
    yTop: number,
    dropMin: number,
    dropMax: number,
    strands: number,
    outDirZ = 1
  ) => {
    for (let s = 0; s < strands; s++) {
      const frac = strands === 1 ? 0.5 : s / (strands - 1);
      const sx = x0 + (x1 - x0) * frac + (rng() - 0.5) * 0.06;
      const bell = 0.50 + 0.50 * Math.sin(frac * Math.PI);
      const drop = (dropMin + rng() * (dropMax - dropMin)) * bell;
      const segs = Math.max(5, Math.round(drop * 15));
      for (let k = 0; k <= segs; k++) {
        const t = k / segs;
        const vy = yTop - t * drop;
        const vz = zFront + outDirZ * (0.03 + Math.sin(t * Math.PI) * 0.055 + rng() * 0.025);
        const vx = sx + Math.sin(t * 8.5 + s * 1.7) * 0.035;
        const sc = (0.68 - t * 0.26) * (0.82 + rng() * 0.38);
        dummy.position.set(vx, vy, vz);
        dummy.rotation.set((rng() - 0.5) * 0.6, rng() * Math.PI * 2, (rng() - 0.5) * 0.6);
        dummy.scale.set(sc * 0.95, sc * 1.25, sc * 0.95);
        dummy.updateMatrix();
        tuftMatrices.push(dummy.matrix.clone());
        tuftColors.push(new THREE.Color().setHSL(0.22 + rng() * 0.038, 0.50 + rng() * 0.14, 0.27 + (1 - t) * 0.11 + rng() * 0.06));
      }
    }
  };

  // Curtain A: Lush sunlit cascade over the front-right roof parapet of Level 2 (between left corner and center core)
  addVineCurtain(-0.92, 0.72, 1.21, 2.88, 0.42, 0.96, 24, 1);
  // Curtain B: Lush bright cascade spilling over the Level-2 concrete planter box onto the lower floor glazing!
  addVineCurtain(-1.52, 0.22, 1.18, 1.82, 0.30, 0.68, 20, 1);
  // Curtain C: Trailing vines spilling over the inner cheek of the Right Wing roof parapet
  for (let s = 0; s < 12; s++) {
    const sz = 0.05 + (s / 11) * 1.55;
    const drop = 0.22 + rng() * 0.52;
    const segs = Math.max(5, Math.round(drop * 14));
    for (let k = 0; k <= segs; k++) {
      const t = k / segs;
      dummy.position.set(0.93 - Math.sin(t * Math.PI) * 0.04, 2.98 - t * drop, sz + (rng() - 0.5) * 0.05);
      dummy.rotation.set((rng() - 0.5) * 0.5, rng() * Math.PI * 2, (rng() - 0.5) * 0.5);
      const sc = (0.64 - t * 0.24) * (0.82 + rng() * 0.35);
      dummy.scale.set(sc, sc * 1.15, sc);
      dummy.updateMatrix();
      tuftMatrices.push(dummy.matrix.clone());
      tuftColors.push(new THREE.Color().setHSL(0.225 + rng() * 0.038, 0.44 + rng() * 0.14, 0.22 + (1 - t) * 0.09));
    }
  }
  // Small moss/grass tufts tucked organically along the sides of the floating concrete garden steps
  for (const st of stepPositions) {
    for (const side of [-1, 1]) {
      dummy.position.set(st.sx + side * (st.sw * 0.52 + rng() * 0.08), st.sy - 0.05, st.sz + (rng() - 0.5) * 0.10);
      dummy.rotation.set(0, rng() * Math.PI * 2, 0);
      const sc = 0.52 + rng() * 0.38;
      dummy.scale.set(sc, sc * 0.68, sc);
      dummy.updateMatrix();
      tuftMatrices.push(dummy.matrix.clone());
      tuftColors.push(new THREE.Color().setHSL(0.225 + rng() * 0.04, 0.44, 0.21 + rng() * 0.07));
    }
  }

  const greenRoofInst = new THREE.InstancedMesh(foliageGeo, foliageMat, tuftMatrices.length);
  greenRoofInst.name = 'modernGreenRoofFoliage';
  greenRoofInst.castShadow = true;
  greenRoofInst.receiveShadow = true;
  for (let i = 0; i < tuftMatrices.length; i++) {
    greenRoofInst.setMatrixAt(i, tuftMatrices[i]);
    greenRoofInst.setColorAt(i, tuftColors[i]);
  }
  greenRoofInst.instanceMatrix.needsUpdate = true;
  if (greenRoofInst.instanceColor) greenRoofInst.instanceColor.needsUpdate = true;
  group.add(greenRoofInst);

  // =========================================================================
  // 8. WARM ARCHITECTURAL INTERIOR PRACTICAL LIGHTS (cozy day warmth -> glowing night showpiece!)
  // =========================================================================
  const livingLight = new THREE.PointLight(0xff9f45, 0.65, 4.2, 2.0);
  livingLight.position.set(-1.15, 2.15, -0.35);
  group.add(livingLight);

  const rightWingLight = new THREE.PointLight(0xffa44c, 0.55, 3.8, 2.0);
  rightWingLight.position.set(1.82, 2.25, 1.15);
  group.add(rightWingLight);

  const foyerLight = new THREE.PointLight(0xff9a3e, 0.22, 3.0, 2.0);
  foyerLight.position.set(0.76, 1.10, 0.35);
  group.add(foyerLight);

  // Static mesh batching by material (collapses ~70 architectural concrete/steel/interior parts into ~7 draw calls!)
  scene.add(group);
  group.updateMatrixWorld(true);
  mergeStaticGroupByMaterial(group, track, waterExcl);

  // Subtle mist puffs at the base of the arched culvert waterfall
  const mistWorld = new THREE.Vector3(-1.12, -0.20, 1.32).applyMatrix4(group.matrixWorld);
  particles.addMist(mistWorld.x, mistWorld.y, mistWorld.z, 0.22, 6, 0.08, 0.14);

  let nightAmt = 0;

  return {
    group,
    setNight: (nightE: number) => {
      nightAmt = nightE;
      interiorWoodMat.emissiveIntensity = 0.78 + nightE * 1.45;
      interiorWallMat.emissiveIntensity = 0.62 + nightE * 1.30;
      lowerInteriorMat.emissiveIntensity = 0.14 + nightE * 0.65;
      downlightMat.emissiveIntensity = 2.2 + nightE * 2.8;
      livingLight.intensity = 0.65 + nightE * 3.8;
      livingLight.distance = 4.2 + nightE * 3.2;
      rightWingLight.intensity = 0.55 + nightE * 3.4;
      rightWingLight.distance = 3.8 + nightE * 2.8;
      foyerLight.intensity = 0.22 + nightE * 2.4;
      foyerLight.distance = 3.0 + nightE * 2.4;
    },
    update: (time: number, _dt: number) => {
      const breathe = 1.0 + Math.sin(time * 1.6) * 0.015;
      livingLight.intensity = (0.65 + nightAmt * 3.8) * breathe;
      rightWingLight.intensity = (0.55 + nightAmt * 3.4) * breathe;
    },
  };
}
