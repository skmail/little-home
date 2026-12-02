import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { LAYOUT } from './layout';
import { fbm2D, mulberry32, smoothstep } from './noise';
import { getTerrainHeight } from './terrain';
import { applyTriplanarPBR, createFracturedRockGeo } from './triplanarPBR';
import type { ProceduralTextureSet } from './textures';
import { createCrossedLeafGeo } from './architecture';

export interface RocketTowerHandle {
  group: THREE.Group;
  chimneyTopWorld: THREE.Vector3;
  rocketRadiusAtY: (y: number) => number;
  update: (time: number, dt: number) => void;
  setNight: (nightE: number) => void;
}

export const ROCKET_TOTAL_HEIGHT = 5.95;

/**
 * Exact continuous retro-ogive fuselage radius profile shared by the Lathe hull,
 * collar rings, windows, hatch doors, viewing balcony, spiral staircase, fins, and ivy.
 */
export function rocketRadiusAtY(y: number): number {
  const h = ROCKET_TOTAL_HEIGHT;
  const t = Math.max(0, Math.min(1, y / h));
  if (t < 0.085) {
    // Recessed ribbed thruster nozzle skirt
    const u = t / 0.085;
    return 0.72 + u * 0.14;
  }
  if (t < 0.12) {
    // Transition step from engine skirt into lower hull flare
    const u = (t - 0.085) / 0.035;
    return 0.86 + smoothstep(0, 1, u) * 0.10;
  }
  // Smooth classic retro-rocket ogive belly peaking around t = 0.42 (r = 1.07), tapering cleanly to rounded nose tip
  const u = (t - 0.12) / 0.88; // 0..1
  if (u < 0.34) {
    const k = u / 0.34;
    return 0.96 + Math.sin(k * Math.PI * 0.5) * 0.12;
  }
  // Smooth single-formula classic vintage bullet ogive (C1 continuous all the way to the rounded dome tip!)
  const k = (u - 0.34) / 0.66; // 0..1
  const ogive = Math.pow(Math.max(0, 1 - Math.pow(k, 1.88)), 0.55);
  return Math.max(0.006, 1.08 * ogive);
}

/**
 * Generates wrap-seamless weathered retro rocket fuselage PBR textures:
 *  - Chalky off-white vintage paint with riveted hull plate seams
 *  - Heavy burnt-sienna & dark oxide rust streaks bleeding down from seams, windows & lower hull
 *  - Brushed oxidized steel nose cone cap above t = 0.80
 */
function createRocketHullTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T
): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  metalnessMap: THREE.CanvasTexture;
} {
  const W = 512;
  const H = 512;
  const makeCanvas = () => {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    return { c, ctx: c.getContext('2d')!, img: c.getContext('2d')!.createImageData(W, H) };
  };
  const col = makeCanvas();
  const bmp = makeCanvas();
  const rgh = makeCanvas();
  const mtl = makeCanvas();

  // Horizontal panel seam positions (in normalized height v = 0 bottom .. 1 top; canvas y=0 is top -> v=1!)
  const ringVs = [0.14, 0.28, 0.44, 0.60, 0.74, 0.815];
  const strakeCount = 12;

  for (let py = 0; py < H; py++) {
    // Default Three.js CanvasTexture flipY=true -> row py=0 maps to uv.y=1 (rocket tip), py=H-1 maps to uv.y=0 (base)
    const v = 1.0 - py / (H - 1);
    const isNoseCone = smoothstep(0.805, 0.822, v);

    // Distance to nearest horizontal ring seam & downward drip below each seam
    let minRingD = 1.0;
    let seamDrip = 0.0;
    for (const rv of ringVs) {
      const d = Math.abs(v - rv);
      if (d < minRingD) minRingD = d;
      if (v < rv && rv - v < 0.085) {
        seamDrip = Math.max(seamDrip, 1.0 - (rv - v) / 0.085);
      }
    }
    const hSeam = 1.0 - smoothstep(0.0, 0.0045, minRingD);

    for (let px = 0; px < W; px++) {
      const u = px / W;
      const ang = u * Math.PI * 2;
      // Seamless wrapped 3D-like noise coordinates around cylinder
      const cx = Math.cos(ang);
      const cz = Math.sin(ang);

      const nMacro = fbm2D(cx * 2.2 + 4.1, cz * 2.2 + v * 4.8 + 1.7, 4, 307);
      const nMid = fbm2D(cx * 6.5 - 2.3, cz * 6.5 + v * 11.0 + 5.2, 3, 521);
      const nStreak = fbm2D(cx * 14.0 + 7.1, cz * 14.0 + v * 3.2 - 1.4, 3, 733);
      const nFine = fbm2D(cx * 22.0 + 1.2, cz * 22.0 + v * 28.0, 2, 919);

      // Vertical riveted strake seams
      const strakePhase = (u * strakeCount) % 1.0;
      const strakeDist = Math.min(strakePhase, 1.0 - strakePhase);
      const vSeam = (1.0 - smoothstep(0.0, 0.018, strakeDist)) * (1.0 - isNoseCone * 0.75);
      const panelIdx = Math.floor(u * strakeCount) + Math.floor(v * 6) * 13;
      const panelShade = (((Math.sin(panelIdx * 23.7 + 1.9) * 43758.5453) % 1) + 1) % 1;

      // Subtle rivets near horizontal & vertical seams
      const rivetU = Math.abs(((u * strakeCount * 6) % 1) - 0.5);
      const rivetV = Math.abs(minRingD - 0.010);
      const rivetDot = (1.0 - smoothstep(0.06, 0.15, rivetU)) * (1.0 - smoothstep(0.001, 0.004, rivetV));

      // Rust coverage: heavy on lower hull (v < 0.28), streaking down from collar seams, mottled patches on hull
      const baseRust = 1.0 - smoothstep(0.08, 0.34, v);
      const collarRust = smoothstep(0.75, 0.815, v) * (1.0 - smoothstep(0.815, 0.87, v)) * 0.72;
      const streakRust = seamDrip * smoothstep(0.38, 0.72, nStreak) * 0.82;
      const patchRust = smoothstep(0.56, 0.76, nMacro * 0.68 + nMid * 0.32) * 0.85;
      const rustMask = Math.max(
        0,
        Math.min(1, baseRust * (0.72 + nMid * 0.48) + collarRust * (0.45 + nStreak * 0.8) + streakRust + patchRust * (1.0 - isNoseCone * 0.7))
      );

      // Paint base (chalky vintage warm light-grey/cream hull #b8b6ad)
      let pR = 178 + (panelShade - 0.5) * 22 + (nMacro - 0.5) * 30 + (nFine - 0.5) * 14;
      let pG = 176 + (panelShade - 0.5) * 20 + (nMacro - 0.5) * 28 + (nFine - 0.5) * 14;
      let pB = 166 + (panelShade - 0.5) * 18 + (nMacro - 0.5) * 24 + (nFine - 0.5) * 14;

      // Oxidized gunmetal steel nose cone (#787e82 with soft matte metallic sheen & subtle rust streaks)
      const nR = 132 + (nMacro - 0.5) * 28 + (nMid - 0.5) * 18;
      const nG = 136 + (nMacro - 0.5) * 28 + (nMid - 0.5) * 18;
      const nB = 138 + (nMacro - 0.5) * 26 + (nMid - 0.5) * 16;

      let r = pR * (1 - isNoseCone) + nR * isNoseCone;
      let g = pG * (1 - isNoseCone) + nG * isNoseCone;
      let b = pB * (1 - isNoseCone) + nB * isNoseCone;

      // Rich layered iron-oxide rust colors (dark crusty brown-red -> warm burnt sienna orange)
      const rustOrange = smoothstep(0.35, 0.78, nMid * 0.6 + nFine * 0.4);
      const rR = 76 + rustOrange * 68;
      const rG = 38 + rustOrange * 34;
      const rB = 22 + rustOrange * 14;

      r = r * (1 - rustMask) + rR * rustMask;
      g = g * (1 - rustMask) + rG * rustMask;
      b = b * (1 - rustMask) + rB * rustMask;

      // Darken panel seam grooves & subtle weathering streaks
      const seamDark = Math.max(hSeam, vSeam) * 0.44;
      r *= 1.0 - seamDark;
      g *= 1.0 - seamDark;
      b *= 1.0 - seamDark;
      // Subtle moss-green dampness near lower collar & shaded spots
      const damp = smoothstep(0.66, 0.85, nMacro) * (1 - isNoseCone) * (1 - rustMask * 0.5) * 0.22;
      r = r * (1 - damp) + 64 * damp;
      g = g * (1 - damp) + 84 * damp;
      b = b * (1 - damp) + 42 * damp;

      // Bump: recessed panel grooves, raised rivets, crusty rust grit
      const bumpV = 0.52 + (nFine - 0.5) * 0.16 + rustMask * (nMid - 0.4) * 0.30 - Math.max(hSeam, vSeam) * 0.40 + rivetDot * 0.28;
      // Roughness: nose cone brushed satin steel (0.52), painted hull matte (0.72), rust crusty matte (0.94)
      const roughV = (0.72 * (1 - isNoseCone) + 0.52 * isNoseCone) * (1 - rustMask) + 0.94 * rustMask + (nFine - 0.5) * 0.08;
      // Metalness: nose cone satin metal (0.50), painted hull slight metallic sheen (0.16), rust non-metallic oxide (0.06)
      const metalV = (0.16 * (1 - isNoseCone) + 0.50 * isNoseCone) * (1 - rustMask) + 0.06 * rustMask;

      const idx = (py * W + px) * 4;
      col.img.data[idx] = Math.max(0, Math.min(255, Math.round(r)));
      col.img.data[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      col.img.data[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      col.img.data[idx + 3] = 255;

      const bByte = Math.max(0, Math.min(255, Math.round(bumpV * 255)));
      bmp.img.data[idx] = bByte;
      bmp.img.data[idx + 1] = bByte;
      bmp.img.data[idx + 2] = bByte;
      bmp.img.data[idx + 3] = 255;

      const rByte = Math.max(0, Math.min(255, Math.round(roughV * 255)));
      rgh.img.data[idx] = rByte;
      rgh.img.data[idx + 1] = rByte;
      rgh.img.data[idx + 2] = rByte;
      rgh.img.data[idx + 3] = 255;

      const mByte = Math.max(0, Math.min(255, Math.round(metalV * 255)));
      mtl.img.data[idx] = mByte;
      mtl.img.data[idx + 1] = mByte;
      mtl.img.data[idx + 2] = mByte;
      mtl.img.data[idx + 3] = 255;
    }
  }

  col.ctx.putImageData(col.img, 0, 0);
  bmp.ctx.putImageData(bmp.img, 0, 0);
  rgh.ctx.putImageData(rgh.img, 0, 0);
  mtl.ctx.putImageData(mtl.img, 0, 0);

  const prep = (c: HTMLCanvasElement, srgb: boolean) => {
    const t = track(new THREE.CanvasTexture(c));
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  };

  return {
    map: prep(col.c, true),
    bumpMap: prep(bmp.c, false),
    roughnessMap: prep(rgh.c, false),
    metalnessMap: prep(mtl.c, false),
  };
}

/**
 * Generates weathered rusted sheet-metal texture for rocket fins, thruster skirt, balcony deck & awning.
 */
function createRustedIronTexture(
  track: <T extends { dispose: () => void }>(obj: T) => T
): { map: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture } {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(S, S);

  const bc = document.createElement('canvas');
  bc.width = S;
  bc.height = S;
  const bCtx = bc.getContext('2d')!;
  const bImg = bCtx.createImageData(S, S);

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const v = y / S;
      const n1 = fbm2D(Math.cos(u * Math.PI * 2) * 2.4 + 2.1, Math.sin(u * Math.PI * 2) * 2.4 + v * 5.0, 4, 419);
      const n2 = fbm2D(x * 0.14 + 3.7, y * 0.14 - 1.1, 3, 613);
      const paintLeft = smoothstep(0.44, 0.72, n1) * 0.74;
      const orange = smoothstep(0.30, 0.72, n2);
      const rR = 104 + orange * 74;
      const rG = 52 + orange * 36;
      const rB = 30 + orange * 16;
      const r = rR * (1 - paintLeft) + 178 * paintLeft;
      const g = rG * (1 - paintLeft) + 174 * paintLeft;
      const b = rB * (1 - paintLeft) + 166 * paintLeft;
      const idx = (y * S + x) * 4;
      img.data[idx] = Math.round(r);
      img.data[idx + 1] = Math.round(g);
      img.data[idx + 2] = Math.round(b);
      img.data[idx + 3] = 255;

      const bv = Math.max(0, Math.min(255, Math.round((0.5 + (n2 - 0.5) * 0.45) * 255)));
      bImg.data[idx] = bv;
      bImg.data[idx + 1] = bv;
      bImg.data[idx + 2] = bv;
      bImg.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  bCtx.putImageData(bImg, 0, 0);
  const map = track(new THREE.CanvasTexture(c));
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  map.needsUpdate = true;

  const bumpMap = track(new THREE.CanvasTexture(bc));
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.anisotropy = 8;
  bumpMap.needsUpdate = true;

  return { map, bumpMap };
}

function mergeStaticRocketMeshes(
  root: THREE.Object3D,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  exclude?: Set<THREE.Object3D>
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
    if (exclude?.has(obj)) return;
    if (obj instanceof THREE.Mesh && !(obj instanceof THREE.InstancedMesh)) {
      const mat = Array.isArray(obj.material) ? null : obj.material;
      const geo = obj.geometry;
      if (mat && geo && geo.attributes.position) {
        let mid = matIds.get(mat);
        if (mid === undefined) {
          mid = nextId++;
          matIds.set(mat, mid);
        }
        const key = `${mid}_${obj.castShadow ? 1 : 0}_${obj.receiveShadow ? 1 : 0}_${geo.attributes.uv ? 1 : 0}`;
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
    root.add(mergedMesh);
    for (const m of b.meshes) m.parent?.remove(m);
  }
}

/**
 * Builds the weathered retro-sci-fi rocket tower converted into a cozy hillside home (`?scene=modern`).
 */
export function buildRocketTower(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T
): RocketTowerHandle {
  const group = new THREE.Group();
  group.name = 'rocketTower';

  const rx = LAYOUT.rocket.x;
  const rz = LAYOUT.rocket.z;
  const baseY = LAYOUT.rocket.baseY;
  group.position.set(rx, baseY, rz);
  // Subtle charming tilt matching the settled retro rocket silhouette in reference_modern.jpg!
  group.rotation.order = 'ZYX';
  group.rotation.z = -0.036;
  group.rotation.y = LAYOUT.rocket.rotY;

  // =========================================================================
  // 1. PROCEDURAL MATERIALS
  // =========================================================================
  const hullTex = createRocketHullTextures(track);
  const hullMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: hullTex.map,
      bumpMap: hullTex.bumpMap,
      bumpScale: 0.030,
      roughnessMap: hullTex.roughnessMap,
      roughness: 1.0,
      metalnessMap: hullTex.metalnessMap,
      metalness: 1.0,
      envMapIntensity: 0.72,
    })
  );

  const rustTex = createRustedIronTexture(track);
  const rustFinMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xeae0d4,
      map: rustTex.map,
      bumpMap: rustTex.bumpMap,
      bumpScale: 0.036,
      roughness: 0.80,
      metalness: 0.28,
      envMapIntensity: 0.58,
    })
  );

  const darkIronMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x3b312b,
      roughness: 0.66,
      metalness: 0.62,
      envMapIntensity: 0.62,
    })
  );

  const deckRustMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x6e4733,
      map: rustTex.map,
      bumpMap: rustTex.bumpMap,
      bumpScale: 0.022,
      roughness: 0.86,
      metalness: 0.38,
      envMapIntensity: 0.45,
    })
  );

  const hatchSteelMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x6a6e6e,
      bumpMap: rustTex.bumpMap,
      bumpScale: 0.018,
      roughness: 0.72,
      metalness: 0.48,
      envMapIntensity: 0.55,
    })
  );

  // Warm cozy glowing cabin window glass (golden amber in day -> brighter hearth glow at night!)
  const windowGlowMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffd58a,
      emissive: new THREE.Color(0xff9c38),
      emissiveIntensity: 1.75,
      roughness: 0.20,
      metalness: 0.06,
    })
  );

  // Angular fractured charcoal-granite crag boulder material (crisp facets + restrained top moss!)
  const cragRockMat = applyTriplanarPBR(
    track(
      new THREE.MeshStandardMaterial({
        color: 0x7a7e7b,
        roughness: 0.88,
        metalness: 0.03,
        envMapIntensity: 0.36,
      })
    ),
    {
      procMode: 'rock',
      scale: 2.15,
      bumpStrength: 1.05,
      pbrNormalScale: 1.05,
      pbrGain: 1.12,
      topMoss: 0.20,
      mossSlope: 0.72,
      microGrain: 0.40,
      groundBlend: 0.44,
      groundBlendHeight: 0.12,
      pbrSet: textures.pbr.naturalStone,
    }
  );

  // =========================================================================
  // 2. RETRO OGIVE FUSELAGE + COLLAR RINGS + RIBBED ENGINE THRUSTER BELL
  // =========================================================================
  const profilePts: THREE.Vector2[] = [];
  const profileSteps = 44;
  // Close bottom underside slightly inside the engine bell so there is never a hole
  profilePts.push(new THREE.Vector2(0.01, -0.04));
  profilePts.push(new THREE.Vector2(0.70, -0.04));
  for (let i = 0; i <= profileSteps; i++) {
    const y = (i / profileSteps) * ROCKET_TOTAL_HEIGHT;
    const r = rocketRadiusAtY(y);
    profilePts.push(new THREE.Vector2(r, y));
  }
  const hullGeo = track(new THREE.LatheGeometry(profilePts, 40));
  // Ensure clean UV mapping along height [0..1] for seamless rust & nose cone banding!
  {
    const pos = hullGeo.attributes.position;
    const uv = hullGeo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const v = Math.max(0, Math.min(1, y / ROCKET_TOTAL_HEIGHT));
      uv.setY(i, v);
    }
    uv.needsUpdate = true;
  }
  const hullMesh = new THREE.Mesh(hullGeo, hullMat);
  hullMesh.name = 'rocketFuselage';
  hullMesh.castShadow = true;
  hullMesh.receiveShadow = true;
  group.add(hullMesh);

  // Raised riveted steel collar rings separating hull sections & nose cone cap
  const ringHeights = [0.54, 1.65, 2.75, 3.85, 4.82];
  for (const ry of ringHeights) {
    const rr = rocketRadiusAtY(ry);
    const tubeR = ry > 4.5 ? 0.028 : 0.022;
    const ringGeo = track(new THREE.TorusGeometry(rr + 0.004, tubeR, 7, 36));
    ringGeo.rotateX(Math.PI / 2);
    const ring = new THREE.Mesh(ringGeo, darkIronMat);
    ring.position.y = ry;
    ring.castShadow = true;
    group.add(ring);
  }

  // Ribbed rusty thruster engine nozzle skirt at the base (y = -0.06..0.52)
  const ribCount = 18;
  for (let i = 0; i < ribCount; i++) {
    const a = (i / ribCount) * Math.PI * 2;
    const rMid = 0.80;
    const ribGeo = track(new THREE.BoxGeometry(0.055, 0.56, 0.095));
    const rib = new THREE.Mesh(ribGeo, deckRustMat);
    rib.position.set(Math.sin(a) * rMid, 0.24, Math.cos(a) * rMid);
    rib.rotation.y = a;
    rib.rotation.x = -0.14;
    rib.castShadow = true;
    rib.receiveShadow = true;
    group.add(rib);
  }

  // =========================================================================
  // 3. THREE SWEPT RETRO AIRFOIL TAIL FINS + STOVE EXHAUST CHIMNEY STACK
  // =========================================================================
  // Build one classic swept vintage fin shape (in XY plane, extruded in Z)
  const finShape = new THREE.Shape();
  finShape.moveTo(0.72, 2.25); // upper hull attachment
  finShape.quadraticCurveTo(1.38, 1.55, 1.56, 0.55); // sweeping curved leading edge
  finShape.lineTo(1.58, -0.45); // foot anchored deep into crag rock
  finShape.lineTo(1.24, -0.45);
  finShape.quadraticCurveTo(1.16, 0.22, 0.82, 0.55); // lower inner cutout arch
  finShape.lineTo(0.62, 0.55);
  finShape.closePath();

  const finGeo = track(
    new THREE.ExtrudeGeometry(finShape, {
      depth: 0.14,
      bevelEnabled: true,
      bevelSegments: 2,
      steps: 1,
      bevelSize: 0.025,
      bevelThickness: 0.032,
    })
  );
  finGeo.translate(0, 0, -0.07);

  // Azimuth angles around Y (Three.js: x=cos(a), z=-sin(a) when rotating +X fin by rotY=a):
  //  - Front-left fin pointing left-front: rotY = 2.68 rad (-X, -Z/front-left) -> wait:
  //    With rotation.y = a, local +X maps to (cos(a), 0, -sin(a))!
  //    We want:
  //      Fin 1 (front-left,  visible at u=0.72): local (-0.92, 0, +0.38) -> cos(a)=-0.92, -sin(a)=+0.38 -> a = -2.75 rad (202 deg)
  //      Fin 2 (front-right, visible at u=0.81): local (+0.48, 0, +0.88) -> cos(a)=+0.48, -sin(a)=+0.88 -> a = -1.07 rad (299 deg)
  //      Fin 3 (rear-right,  peeking at u=0.85): local (+0.52, 0, -0.85) -> cos(a)=+0.52, -sin(a)=-0.85 -> a = +1.02 rad (58 deg)
  const finAngles = [-2.76, -1.06, 1.04];
  for (const ang of finAngles) {
    const fin = new THREE.Mesh(finGeo, rustFinMat);
    fin.rotation.y = ang;
    fin.castShadow = true;
    fin.receiveShadow = true;
    group.add(fin);

    // Subtle structural steel flange strip along the fin edge
    const strutGeo = track(new THREE.BoxGeometry(0.42, 0.06, 0.19));
    const strut = new THREE.Mesh(strutGeo, darkIronMat);
    const midR = 1.08;
    strut.position.set(Math.cos(ang) * midR, 0.62, -Math.sin(ang) * midR);
    strut.rotation.y = ang;
    group.add(strut);
  }

  // Rusty cylindrical stove exhaust chimney pipe standing right at the foot of the front-right fin!
  const frontRightAng = finAngles[1];
  const stackR = 1.66;
  const stackX = Math.cos(frontRightAng) * stackR;
  const stackZ = -Math.sin(frontRightAng) * stackR;
  const stackBaseY = -0.62;
  const stackH = 0.88;
  const stackGeo = track(new THREE.CylinderGeometry(0.105, 0.125, stackH, 12));
  const stackMesh = new THREE.Mesh(stackGeo, deckRustMat);
  stackMesh.position.set(stackX, stackBaseY + stackH * 0.5, stackZ);
  stackMesh.castShadow = true;
  stackMesh.receiveShadow = true;
  group.add(stackMesh);
  // Flared iron chimney rim collar + dark hollow soot throat
  const stackRim = new THREE.Mesh(track(new THREE.TorusGeometry(0.115, 0.022, 6, 14)), darkIronMat);
  stackRim.rotation.x = Math.PI / 2;
  stackRim.position.set(stackX, stackBaseY + stackH, stackZ);
  group.add(stackRim);
  const stackThroat = new THREE.Mesh(track(new THREE.CylinderGeometry(0.088, 0.088, 0.06, 10)), darkIronMat);
  stackThroat.position.set(stackX, stackBaseY + stackH - 0.02, stackZ);
  group.add(stackThroat);

  // =========================================================================
  // 4. RECESSED GLOWING CABIN WINDOWS & RIVETED STEEL HATCH DOORS
  // =========================================================================
  // Helper: orient a fixture flush against the curved ogive hull at (y, theta) where theta=0 is +Z (front)
  const mountOnHull = (y: number, theta: number, extraOut = 0.0): THREE.Group => {
    const r = rocketRadiusAtY(y) + extraOut;
    const dr = (rocketRadiusAtY(y + 0.05) - rocketRadiusAtY(y - 0.05)) / 0.10;
    const slopePitch = Math.atan2(-dr, 1.0); // positive tilts top inward toward axis
    const g = new THREE.Group();
    g.position.set(Math.sin(theta) * r, y, Math.cos(theta) * r);
    g.rotation.order = 'YXZ';
    g.rotation.y = theta;
    g.rotation.x = -slopePitch;
    group.add(g);
    return g;
  };

  // Helper: build a recessed riveted 2x2 glowing rocket cabin window
  const addRocketWindow = (y: number, theta: number, w: number, h: number) => {
    const wg = mountOnHull(y, theta, -0.02);
    const frameD = 0.16;
    const border = 0.042;
    // Heavy dark steel outer casing frame (4 bars around recessed pane)
    const topBar = new THREE.Mesh(track(new THREE.BoxGeometry(w + border * 2, border, frameD)), darkIronMat);
    topBar.position.set(0, h * 0.5 + border * 0.5, 0.02);
    const botBar = new THREE.Mesh(track(new THREE.BoxGeometry(w + border * 2.4, border * 1.15, frameD + 0.04)), darkIronMat);
    botBar.position.set(0, -h * 0.5 - border * 0.5, 0.04);
    const leftBar = new THREE.Mesh(track(new THREE.BoxGeometry(border, h, frameD)), darkIronMat);
    leftBar.position.set(-w * 0.5 - border * 0.5, 0, 0.02);
    const rightBar = new THREE.Mesh(track(new THREE.BoxGeometry(border, h, frameD)), darkIronMat);
    rightBar.position.set(w * 0.5 + border * 0.5, 0, 0.02);
    // Crisp cross mullions (2x2 paned cabin glass)
    const vMul = new THREE.Mesh(track(new THREE.BoxGeometry(0.026, h, 0.032)), darkIronMat);
    vMul.position.set(0, 0, 0.068);
    const hMul = new THREE.Mesh(track(new THREE.BoxGeometry(w, 0.026, 0.032)), darkIronMat);
    hMul.position.set(0, 0, 0.068);
    // Warm glowing interior glass pane recessed behind mullions
    const pane = new THREE.Mesh(track(new THREE.BoxGeometry(w, h, 0.03)), windowGlowMat);
    pane.position.set(0, 0, 0.032);
    wg.add(topBar, botBar, leftBar, rightBar, vMul, hMul, pane);
  };

  // Upper glowing window (matches crop_rocket.png u=0.785, v=0.155)
  addRocketWindow(4.36, -0.04, 0.34, 0.34);
  // Middle glowing window (sits cleanly ABOVE the diagonal front staircase sweep!)
  addRocketWindow(3.46, -0.14, 0.38, 0.38);

  // Helper: build a riveted steel airlock hatch door
  const addHatchDoor = (y: number, theta: number, w: number, h: number, opts: { transomGlow?: boolean; portholeGlow?: boolean; awning?: boolean } = {}) => {
    const dg = mountOnHull(y, theta, -0.02);
    const border = 0.046;
    const frameD = 0.16;
    // Frame surround
    const fTop = new THREE.Mesh(track(new THREE.BoxGeometry(w + border * 2, border, frameD)), darkIronMat);
    fTop.position.set(0, h * 0.5 + border * 0.5, 0.02);
    const fBot = new THREE.Mesh(track(new THREE.BoxGeometry(w + border * 2.2, border, frameD + 0.03)), darkIronMat);
    fBot.position.set(0, -h * 0.5 - border * 0.5, 0.03);
    const fL = new THREE.Mesh(track(new THREE.BoxGeometry(border, h, frameD)), darkIronMat);
    fL.position.set(-w * 0.5 - border * 0.5, 0, 0.02);
    const fR = new THREE.Mesh(track(new THREE.BoxGeometry(border, h, frameD)), darkIronMat);
    fR.position.set(w * 0.5 + border * 0.5, 0, 0.02);
    // Riveted steel door leaf
    const leaf = new THREE.Mesh(track(new THREE.BoxGeometry(w, h, 0.05)), hatchSteelMat);
    leaf.position.set(0, 0, 0.03);
    leaf.castShadow = true;
    // Door handle bar
    const handle = new THREE.Mesh(track(new THREE.BoxGeometry(0.03, 0.12, 0.04)), darkIronMat);
    handle.position.set(w * 0.32, -0.04, 0.075);
    dg.add(fTop, fBot, fL, fR, leaf, handle);

    if (opts.transomGlow) {
      const tw = w * 0.42, th = h * 0.16;
      const tFrame = new THREE.Mesh(track(new THREE.BoxGeometry(tw + 0.04, th + 0.04, 0.03)), darkIronMat);
      tFrame.position.set(0, h * 0.24, 0.056);
      const tPane = new THREE.Mesh(track(new THREE.BoxGeometry(tw, th, 0.025)), windowGlowMat);
      tPane.position.set(0, h * 0.24, 0.068);
      dg.add(tFrame, tPane);
    }
    if (opts.portholeGlow) {
      const ring = new THREE.Mesh(track(new THREE.TorusGeometry(0.075, 0.018, 6, 14)), darkIronMat);
      ring.position.set(0, h * 0.18, 0.065);
      const disc = new THREE.Mesh(track(new THREE.CircleGeometry(0.065, 12)), windowGlowMat);
      disc.position.set(0, h * 0.18, 0.064);
      dg.add(ring, disc);
    }
    if (opts.awning) {
      // Crisp slightly sloped corrugated-iron rain canopy visor projecting cleanly over the upper hatch door!
      const awn = new THREE.Mesh(track(new THREE.BoxGeometry(0.52, 0.036, 0.44)), deckRustMat);
      awn.position.set(0, h * 0.56, 0.24);
      awn.rotation.x = 0.24; // gentle forward rain runoff slope
      awn.castShadow = true;
      dg.add(awn);
      // Two tiny iron bracket struts under the canopy visor
      for (const bx of [-0.20, 0.20]) {
        const br = new THREE.Mesh(track(new THREE.BoxGeometry(0.022, 0.022, 0.34)), darkIronMat);
        br.position.set(bx, h * 0.44, 0.16);
        br.rotation.x = -0.45;
        dg.add(br);
      }
    }
  };

  // Lower front entry door with glowing transom peep window (matches crop_rocket.png u=0.772, v=0.38)
  addHatchDoor(1.42, -0.18, 0.44, 0.74, { transomGlow: true });
  // Mid-right hatch door opening onto the spiral staircase landing
  addHatchDoor(2.36, 0.44, 0.44, 0.68);
  // Upper-right hatch door with round glowing porthole & rain canopy visor!
  addHatchDoor(4.26, 0.88, 0.36, 0.62, { portholeGlow: true, awning: true });

  // =========================================================================
  // 5. UPPER-LEFT CANTILEVERED VIEWING BALCONY DECK + STRUTS + RAILING
  // =========================================================================
  {
    const balcY = 3.92;
    const balcAng = -1.48; // pointing cleanly left-front matching crop_rocket.png!
    const bg = new THREE.Group();
    bg.position.set(0, balcY, 0);
    bg.rotation.y = balcAng;

    const rHull = rocketRadiusAtY(balcY);
    const deckInner = rHull - 0.10;
    const deckOuter = rHull + 0.88;
    const deckLen = deckOuter - deckInner;
    const deckW = 0.96;

    // Steel/timber cantilevered balcony platform slab
    const deck = new THREE.Mesh(track(new THREE.BoxGeometry(deckW, 0.075, deckLen)), deckRustMat);
    deck.position.set(0, 0, deckInner + deckLen * 0.5);
    deck.castShadow = true;
    deck.receiveShadow = true;
    bg.add(deck);

    // Two diagonal structural steel knee-brace struts anchoring deck back into hull
    for (const sx of [-0.34, 0.34]) {
      const topP = new THREE.Vector3(sx, -0.02, deckOuter - 0.14);
      const botP = new THREE.Vector3(sx, -0.68, rHull + 0.06);
      const dir = new THREE.Vector3().subVectors(topP, botP);
      const brace = new THREE.Mesh(track(new THREE.BoxGeometry(0.055, dir.length(), 0.055)), darkIronMat);
      brace.position.copy(botP).addScaledVector(dir, 0.5);
      brace.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
      brace.castShadow = true;
      bg.add(brace);
    }

    // Industrial pipe railing posts & horizontal rails around 3 exposed edges of the deck
    const railH = 0.36;
    const postPts: Array<[number, number]> = [
      [-deckW * 0.47, deckInner + 0.14],
      [-deckW * 0.47, deckOuter - 0.04],
      [0, deckOuter - 0.04],
      [deckW * 0.47, deckOuter - 0.04],
      [deckW * 0.47, deckInner + 0.14],
    ];
    for (let i = 0; i < postPts.length; i++) {
      const [px, pz] = postPts[i];
      const post = new THREE.Mesh(track(new THREE.CylinderGeometry(0.014, 0.014, railH, 6)), darkIronMat);
      post.position.set(px, railH * 0.5 + 0.03, pz);
      bg.add(post);
      if (i < postPts.length - 1) {
        const [nx, nz] = postPts[i + 1];
        const segLen = Math.hypot(nx - px, nz - pz);
        const segAng = Math.atan2(nx - px, nz - pz);
        for (const rh of [railH, railH * 0.52]) {
          const rail = new THREE.Mesh(track(new THREE.BoxGeometry(0.018, 0.018, segLen)), darkIronMat);
          rail.position.set((px + nx) * 0.5, rh + 0.03, (pz + nz) * 0.5);
          rail.rotation.y = segAng;
          bg.add(rail);
        }
      }
    }
    // Small cylindrical exhaust vent / deck bollard sitting on the outer-left balcony corner (visible in crop_rocket.png!)
    const vent = new THREE.Mesh(track(new THREE.CylinderGeometry(0.072, 0.078, 0.28, 10)), darkIronMat);
    vent.position.set(-deckW * 0.28, 0.17, deckOuter - 0.18);
    vent.castShadow = true;
    bg.add(vent);

    // Small steel access ladder with twin side rails hugging the upper-left hull cleanly behind the balcony
    const ladderPtsL: THREE.Vector3[] = [];
    const ladderPtsR: THREE.Vector3[] = [];
    for (let rung = 0; rung < 6; rung++) {
      const ly = 0.14 + rung * 0.13;
      const lr = rocketRadiusAtY(balcY + ly) + 0.05;
      const bar = new THREE.Mesh(track(new THREE.BoxGeometry(0.22, 0.020, 0.020)), darkIronMat);
      bar.position.set(-0.20, ly, lr);
      bg.add(bar);
      ladderPtsL.push(new THREE.Vector3(-0.31, ly, lr));
      ladderPtsR.push(new THREE.Vector3(-0.09, ly, lr));
    }
    for (const pts of [ladderPtsL, ladderPtsR]) {
      const lCurve = new THREE.CatmullRomCurve3(pts);
      bg.add(new THREE.Mesh(track(new THREE.TubeGeometry(lCurve, 12, 0.012, 5, false)), darkIronMat));
    }

    group.add(bg);
  }

  // =========================================================================
  // 6. EXTERNAL HELICAL SPIRAL STAIRCASE + MID LANDING + DIAGONAL FRONT WALKWAY
  // =========================================================================
  {
    // A) Mid-right timber/steel landing deck right outside the mid-right hatch door (y = 1.96, theta = +0.46)
    const landY = 1.96;
    const landAng = 0.46;
    const rLand = rocketRadiusAtY(landY);
    const landGroup = new THREE.Group();
    landGroup.position.set(0, landY, 0);
    landGroup.rotation.y = landAng;
    const landDeck = new THREE.Mesh(track(new THREE.BoxGeometry(0.96, 0.075, 0.62)), deckRustMat);
    landDeck.position.set(0, 0, rLand + 0.22);
    landDeck.castShadow = true;
    landDeck.receiveShadow = true;
    landGroup.add(landDeck);
    // Support bracket under landing
    const landBrace = new THREE.Mesh(track(new THREE.BoxGeometry(0.07, 0.48, 0.07)), darkIronMat);
    landBrace.position.set(0, -0.22, rLand + 0.16);
    landBrace.rotation.x = 0.65;
    landGroup.add(landBrace);
    group.add(landGroup);

    const totalSteps = 56;
    const stairTreadW = 0.48;
    const outerRailPts: THREE.Vector3[] = [];
    const stringerPts: THREE.Vector3[] = [];

    // Smooth monotonic helical climb from mid-right landing (y=1.90, theta=0.55) wrapping 1.16 turns:
    //  - Crosses the front face (s=0.72, theta=-0.14) at y = 2.74 (handrail top 3.06 -> cleanly BELOW middle window at 3.46!)
    //  - Sweeps steeply up the right flank (s=0.75..1.0) right into the upper awning door landing at y=3.98!
    const stairTheta = (s: number) => 0.55 + s * (1.16 * Math.PI * 2);
    const stairY = (s: number) => {
      return 1.90 + 2.08 * (0.16 * s + 0.84 * Math.pow(s, 3.05));
    };

    for (let i = 0; i <= totalSteps; i++) {
      const s = i / totalSteps;
      const th = stairTheta(s);
      const sy = stairY(s);
      const rIn = rocketRadiusAtY(sy) + 0.02;
      const rMid = rIn + stairTreadW * 0.5;
      const rOut = rIn + stairTreadW;

      outerRailPts.push(new THREE.Vector3(Math.sin(th) * rOut, sy + 0.34, Math.cos(th) * rOut));
      stringerPts.push(new THREE.Vector3(Math.sin(th) * rOut, sy - 0.02, Math.cos(th) * rOut));

      if (i < totalSteps) {
        // Individual open iron stair tread
        const tread = new THREE.Mesh(track(new THREE.BoxGeometry(0.16, 0.032, stairTreadW)), deckRustMat);
        tread.position.set(Math.sin(th) * rMid, sy, Math.cos(th) * rMid);
        tread.rotation.y = th;
        tread.castShadow = true;
        tread.receiveShadow = true;
        group.add(tread);

        // Baluster stanchion post every 2nd tread
        if (i % 2 === 0) {
          const post = new THREE.Mesh(track(new THREE.CylinderGeometry(0.011, 0.011, 0.36, 5)), darkIronMat);
          post.position.set(Math.sin(th) * rOut, sy + 0.16, Math.cos(th) * rOut);
          group.add(post);
        }
        // Wall support bracket every 4th tread anchoring staircase solidly to fuselage
        if (i % 4 === 0) {
          const brk = new THREE.Mesh(track(new THREE.BoxGeometry(0.032, 0.032, stairTreadW * 0.82)), darkIronMat);
          brk.position.set(Math.sin(th) * (rIn + stairTreadW * 0.36), sy - 0.04, Math.cos(th) * (rIn + stairTreadW * 0.36));
          brk.rotation.y = th;
          group.add(brk);
        }
      }
    }

    // Smooth continuous curved outer handrail + mid-rail + structural outer stringer tube!
    const railCurve = new THREE.CatmullRomCurve3(outerRailPts);
    const railTube = new THREE.Mesh(track(new THREE.TubeGeometry(railCurve, 72, 0.016, 6, false)), darkIronMat);
    railTube.castShadow = true;
    group.add(railTube);

    const midRailPts = outerRailPts.map((p) => new THREE.Vector3(p.x, p.y - 0.16, p.z));
    const midRailCurve = new THREE.CatmullRomCurve3(midRailPts);
    const midRailTube = new THREE.Mesh(track(new THREE.TubeGeometry(midRailCurve, 64, 0.010, 5, false)), darkIronMat);
    group.add(midRailTube);

    const strCurve = new THREE.CatmullRomCurve3(stringerPts);
    const strTube = new THREE.Mesh(track(new THREE.TubeGeometry(strCurve, 72, 0.028, 6, false)), darkIronMat);
    strTube.castShadow = true;
    group.add(strTube);

    // Upper-right landing platform right outside the awning hatch door (theta = 0.88, y = 3.96)
    const uLand = new THREE.Group();
    uLand.position.set(0, 3.96, 0);
    uLand.rotation.y = 0.88;
    const rUL = rocketRadiusAtY(3.96);
    const uDeck = new THREE.Mesh(track(new THREE.BoxGeometry(0.68, 0.065, 0.56)), deckRustMat);
    uDeck.position.set(0, 0, rUL + 0.24);
    uDeck.castShadow = true;
    uLand.add(uDeck);
    group.add(uLand);
  }

  // =========================================================================
  // 7. MOSSY CRAG BOULDERS & CURVED STONE ENTRY STAIRS
  // =========================================================================
  scene.add(group);
  group.updateMatrixWorld(true);

  const cragGroup = new THREE.Group();
  cragGroup.name = 'rocketCragAndSteps';
  const rng = mulberry32(77319);

  // Sculpted dark fractured granite crag boulders hugging the rocket base & fins (matching crop_rocket.png!)
  // [wx, wz, rx, ry, rz, sinkY]
  const boulderSpecs: Array<[number, number, number, number, number, number]> = [
    // Prominent tall dark rocky bluff on left side of rocket base
    [5.15,  0.35, 0.72, 0.92, 0.68, 0.14],
    [5.38, -0.52, 0.76, 1.05, 0.72, 0.12],
    [4.92,  1.08, 0.56, 0.62, 0.52, 0.12],
    // Chunky mossy crag outcrops on front-right & right flank (where smoke drifts over!)
    [7.48,  0.95, 0.74, 0.88, 0.68, 0.12],
    [7.22,  1.68, 0.58, 0.64, 0.56, 0.10],
    [7.78,  0.08, 0.78, 0.96, 0.66, 0.10],
    [6.92, -1.18, 0.82, 0.95, 0.74, 0.10],
    [5.85, -1.28, 0.68, 0.82, 0.66, 0.12],
    // Smaller accent rocks tucking fins solidly into the mossy turf
    [6.15,  1.45, 0.34, 0.32, 0.32, 0.08],
    [7.42,  2.12, 0.40, 0.36, 0.38, 0.08],
    [5.42,  1.68, 0.34, 0.28, 0.32, 0.08],
  ];
  boulderSpecs.forEach(([bx, bz, sx, sy, sz, sink], i) => {
    const bGeo = track(createFracturedRockGeo(1.0, 9100 + i * 37, 3, 0.58));
    const bMesh = new THREE.Mesh(bGeo, cragRockMat);
    const by = getTerrainHeight(bx, bz) - sink;
    bMesh.position.set(bx, by + sy * 0.34, bz);
    bMesh.scale.set(sx, sy, sz);
    bMesh.rotation.set((rng() - 0.5) * 0.28, rng() * Math.PI * 2, (rng() - 0.5) * 0.28);
    bMesh.castShadow = true;
    bMesh.receiveShadow = true;
    cragGroup.add(bMesh);
  });

  // 7 hand-laid weathered stone steps curving down from the rocket base to the footpath!
  const stepMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xbcb3a2,
      bumpMap: textures.castleStoneBump,
      bumpScale: 0.022,
      roughness: 0.90,
      metalness: 0.02,
    })
  );
  const stepCount = 7;
  for (let s = 0; s < stepCount; s++) {
    const f = s / (stepCount - 1);
    // Curve gently from below the front rocket hatch (6.25, 1.05) down to the meadow path (5.65, 2.75)
    const sx = 6.22 - f * 0.62 + Math.sin(f * Math.PI) * 0.14;
    const sz = 1.08 + f * 1.62;
    const sy = getTerrainHeight(sx, sz) + 0.03;
    const sw = 0.88 + f * 0.22;
    const stGeo = track(new THREE.BoxGeometry(sw, 0.10, 0.24));
    const stMesh = new THREE.Mesh(stGeo, stepMat);
    stMesh.position.set(sx, sy, sz);
    stMesh.rotation.y = -0.34 + f * 0.18;
    stMesh.castShadow = true;
    stMesh.receiveShadow = true;
    cragGroup.add(stMesh);
  }
  scene.add(cragGroup);

  // =========================================================================
  // 8. HULL-HUGGING BOTANICAL IVY OVERGROWTH (2 draw calls: woody stems + instanced leaf clusters!)
  // =========================================================================
  {
    const ivyRng = mulberry32(61423);
    const stemMat = track(
      new THREE.MeshStandardMaterial({
        color: 0x3b3526,
        roughness: 0.92,
        metalness: 0.0,
      })
    );
    const ivyLeafGeo = track(createCrossedLeafGeo(0.155));
    const ivyLeafMat = track(
      new THREE.MeshLambertMaterial({
        color: 0xffffff,
        map: textures.leafCluster,
        alphaTest: 0.30,
        alphaToCoverage: true,
        side: THREE.FrontSide,
      })
    );

    const ivyMats: THREE.Matrix4[] = [];
    const ivyCols: THREE.Color[] = [];
    const stemGeos: THREE.BufferGeometry[] = [];
    const dummy = new THREE.Object3D();

    // Keep glowing window panes cleanly unobstructed by ivy!
    const nearWindow = (y: number, th: number): boolean => {
      const wrapD = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
      if (Math.abs(y - 4.36) < 0.28 && wrapD(th, -0.04) < 0.34) return true;
      if (Math.abs(y - 3.46) < 0.30 && wrapD(th, -0.14) < 0.32) return true;
      if (Math.abs(y - 1.42) < 0.44 && wrapD(th, -0.18) < 0.28) return true;
      return false;
    };

    interface IvyZone {
      yTop: number;
      yBot: number;
      thMin: number;
      thMax: number;
      stems: number;
      hanging?: boolean;
      outOffset?: number;
    }

    // Four natural overgrowth curtains closely matching crop_rocket.png:
    const zones: IvyZone[] = [
      // Zone A: Left nose-cone shoulder cloak crawling near tip
      { yTop: 5.58, yBot: 4.55, thMin: -1.15, thMax: -0.35, stems: 5 },
      // Zone B: Rich emerald curtain spilling from upper-right beside upper window/door down over spiral stairs
      { yTop: 4.82, yBot: 2.75, thMin: 0.14, thMax: 0.78, stems: 10 },
      // Zone C: Left-belly vines trailing down from beneath the viewing balcony onto the left fin
      { yTop: 3.88, yBot: 1.15, thMin: -1.25, thMax: -0.45, stems: 8 },
      // Zone D: Dense hanging ivy curtain cascading below the mid-right landing behind the front-right fin
      { yTop: 2.15, yBot: 0.45, thMin: 0.22, thMax: 0.92, stems: 10, hanging: true, outOffset: 0.08 },
      // Zone E: Rear-flank trailing tendrils for 360° visual completeness
      { yTop: 4.45, yBot: 1.55, thMin: 2.15, thMax: 3.35, stems: 6 },
    ];

    for (const z of zones) {
      for (let s = 0; s < z.stems; s++) {
        const frac = z.stems === 1 ? 0.5 : s / (z.stems - 1);
        const thBase = z.thMin + (z.thMax - z.thMin) * frac + (ivyRng() - 0.5) * 0.10;
        const y0 = z.yTop - ivyRng() * 0.22;
        const y1 = z.yBot + ivyRng() * 0.32;
        const pts: THREE.Vector3[] = [];
        const segs = 12;
        const swayPhase = ivyRng() * Math.PI * 2;

        for (let k = 0; k <= segs; k++) {
          const t = k / segs;
          const y = y0 + (y1 - y0) * t;
          const th = thBase + Math.sin(t * 5.2 + swayPhase) * 0.12;
          const rHull = rocketRadiusAtY(y);
          const rOut = z.hanging
            ? rHull + (z.outOffset ?? 0.04) + Math.sin(t * Math.PI) * 0.12
            : rHull + 0.032 + (ivyRng() - 0.5) * 0.014;
          const px = Math.sin(th) * rOut;
          const pz = Math.cos(th) * rOut;
          pts.push(new THREE.Vector3(px, y, pz));

          if (!nearWindow(y, th)) {
            const clusterN = z.hanging ? 3 : 2;
            for (let c = 0; c < clusterN; c++) {
              const jTh = th + (ivyRng() - 0.5) * 0.12;
              const jY = y + (ivyRng() - 0.5) * 0.10;
              const jR = rOut + 0.02 + ivyRng() * 0.045;
              dummy.position.set(Math.sin(jTh) * jR, jY, Math.cos(jTh) * jR);
              dummy.rotation.set((ivyRng() - 0.5) * 0.7, jTh + (ivyRng() - 0.5) * 1.4, (ivyRng() - 0.5) * 0.7);
              const sc = (0.68 + ivyRng() * 0.58) * (1.0 - t * 0.22);
              dummy.scale.set(sc * 1.05, sc * 1.12, sc * 1.05);
              dummy.updateMatrix();
              ivyMats.push(dummy.matrix.clone());
              // Rich natural English-ivy olive/emerald palette with sunlit top-to-bottom variation
              ivyCols.push(
                new THREE.Color().setHSL(
                  0.235 + ivyRng() * 0.045,
                  0.44 + ivyRng() * 0.18,
                  0.17 + (1 - t) * 0.10 + ivyRng() * 0.06
                )
              );
            }
          }
        }
        const curve = new THREE.CatmullRomCurve3(pts);
        const tube = new THREE.TubeGeometry(curve, 14, 0.014, 4, false);
        stemGeos.push(tube);
      }
    }

    if (stemGeos.length > 0) {
      const mergedStems = mergeGeometries(stemGeos, false);
      for (const g of stemGeos) g.dispose();
      if (mergedStems) {
        track(mergedStems);
        const stemMesh = new THREE.Mesh(mergedStems, stemMat);
        stemMesh.name = 'rocketIvyStems';
        group.add(stemMesh);
      }
    }

    const ivyInst = new THREE.InstancedMesh(ivyLeafGeo, ivyLeafMat, ivyMats.length);
    ivyInst.name = 'rocketIvyLeaves';
    ivyInst.castShadow = false;
    ivyInst.receiveShadow = true;
    for (let i = 0; i < ivyMats.length; i++) {
      ivyInst.setMatrixAt(i, ivyMats[i]);
      ivyInst.setColorAt(i, ivyCols[i]);
    }
    ivyInst.instanceMatrix.needsUpdate = true;
    if (ivyInst.instanceColor) ivyInst.instanceColor.needsUpdate = true;
    group.add(ivyInst);
  }

  // =========================================================================
  // 9. WARM MODERN GARDEN PATH BOLLARD LIGHTS (matching reference_modern.jpg!)
  // =========================================================================
  const bollardLampMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffe4aa,
      emissive: new THREE.Color(0xffb44a),
      emissiveIntensity: 2.4,
      roughness: 0.22,
    })
  );
  const bollardBodyMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x453528,
      roughness: 0.72,
      metalness: 0.35,
    })
  );
  // Placed cleanly along the right footpath (bridge -> rocket stairs -> front-right rim) + modern building steps!
  const bollardSpots: Array<[number, number]> = [
    [4.65, 2.38], // beside base of rocket stone stairs (u=0.71, v=0.52)
    [5.35, 3.68], // right meadow path bend (u=0.745, v=0.59)
    [7.25, 4.92], // outer front-right path (u=0.86, v=0.66)
    [-0.52, 2.15], // beside modern building garden steps
  ];
  const bollardLights: THREE.PointLight[] = [];
  const bollardGroup = new THREE.Group();
  bollardGroup.name = 'modernPathBollards';
  for (let i = 0; i < bollardSpots.length; i++) {
    const [bx, bz] = bollardSpots[i];
    const by = getTerrainHeight(bx, bz);
    // Cylindrical bronze/timber bollard shaft
    const post = new THREE.Mesh(track(new THREE.CylinderGeometry(0.042, 0.048, 0.34, 8)), bollardBodyMat);
    post.position.set(bx, by + 0.14, bz);
    post.castShadow = true;
    bollardGroup.add(post);
    // Warm glowing lantern glass collar
    const glow = new THREE.Mesh(track(new THREE.CylinderGeometry(0.044, 0.044, 0.095, 8)), bollardLampMat);
    glow.position.set(bx, by + 0.33, bz);
    bollardGroup.add(glow);
    // Flat cap lid
    const cap = new THREE.Mesh(track(new THREE.CylinderGeometry(0.052, 0.052, 0.028, 8)), bollardBodyMat);
    cap.position.set(bx, by + 0.39, bz);
    bollardGroup.add(cap);
    // Attach subtle warm ground-pool point lights to the 2 primary path bollards (saves fragment light cost!)
    if (i === 0 || i === 1) {
      const pt = new THREE.PointLight(0xffa642, 0.24, 2.2, 2.0);
      pt.position.set(bx, by + 0.42, bz);
      bollardGroup.add(pt);
      bollardLights.push(pt);
    }
  }
  scene.add(bollardGroup);
  mergeStaticRocketMeshes(bollardGroup, track);

  // Compute exact world position of the stove chimney exhaust top for volumetric woodsmoke!
  const chimneyTopWorld = new THREE.Vector3(stackX, stackBaseY + stackH + 0.06, stackZ).applyMatrix4(
    group.matrixWorld
  );

  // Warm interior cabin glow light (gentle during day, warm inviting lighthouse feel at night!)
  const rocketCabinLight = new THREE.PointLight(0xff9c3e, 0.35, 3.6, 2.0);
  rocketCabinLight.position.set(0.0, 2.6, 1.35);
  group.add(rocketCabinLight);

  // Static draw-call batching! Collapses ~120 spiral treads/ribs/bars/boulders into ~8 draw calls!
  mergeStaticRocketMeshes(group, track);
  mergeStaticRocketMeshes(cragGroup, track);

  let nightAmt = 0;

  return {
    group,
    chimneyTopWorld,
    rocketRadiusAtY,
    setNight: (nightE: number) => {
      nightAmt = nightE;
      windowGlowMat.emissiveIntensity = 1.75 + nightE * 2.65;
      bollardLampMat.emissiveIntensity = 2.4 + nightE * 3.8;
      rocketCabinLight.intensity = 0.35 + nightE * 3.4;
      rocketCabinLight.distance = 3.6 + nightE * 3.2;
      for (const bl of bollardLights) {
        bl.intensity = 0.24 + nightE * 2.4;
        bl.distance = 2.2 + nightE * 2.2;
      }
    },
    update: (time: number, _dt: number) => {
      const flicker = 1.0 + Math.sin(time * 2.4) * 0.03 + Math.cos(time * 4.1) * 0.015;
      rocketCabinLight.intensity = (0.35 + nightAmt * 3.4) * flicker;
    },
  };
}
