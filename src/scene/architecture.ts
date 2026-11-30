import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { distanceToPolyline, fbm2D, mulberry32, smoothstep } from './noise';
import { getTailraceWaterY, getTerrainHeight } from './terrain';
import { LAYOUT, TAILRACE, TAILRACE_HALF_WIDTH } from './layout';
import { addWaterAttributes, type WaterMaterial } from './water';
import type { ParticleField } from './particles';
import { applyTriplanarPBR, createFracturedRockGeo } from './triplanarPBR';
import {
  createChiseledStoneBlockGeo,
  createSculptedArchBridgeGeometry,
  createSculptedArchWall,
  createSculptedMasonryBox,
  createShingledMossRoofSlab,
} from './masonrySculpt';
import { buildCastleBotanicalIvy } from './botanicalIvy';
import type { ProceduralTextureSet } from './textures';

export interface ArchitectureRefs {
  waterwheel: THREE.Object3D;
  chimney1Top: THREE.Vector3;
  chimney2Top: THREE.Vector3;
  update: (time: number, dt: number) => void;
  getBridgeDeckY: (wx: number, wz: number) => number | null;
}

// Reusable 3-plane crossed sprig geometry with EXPLICIT double-sided faces all sharing upward (0,1,0) normals
// so Three.js DoubleSide NEVER flips normals downward into pitch-black shading!
export function createCrossedLeafGeo(size = 0.28): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const h = size * 0.5;

  const planes: Array<[number, number]> = [
    [0, 0.25],
    [Math.PI / 3, -0.2],
    [(2 * Math.PI) / 3, 0.15],
  ];

  let vBase = 0;
  for (let p = 0; p < planes.length; p++) {
    const [rotY, tiltX] = planes[p];
    const cosY = Math.cos(rotY), sinY = Math.sin(rotY);
    const cosX = Math.cos(tiltX), sinX = Math.sin(tiltX);
    const corners: Array<[number, number]> = [
      [-h, -h],
      [h, -h],
      [h, h],
      [-h, h],
    ];
    // Emit front side and back side explicitly, BOTH with upward-biased normals (0, 1, 0)!
    for (const flip of [false, true]) {
      for (const [cx, cy] of corners) {
        const y1 = cy * cosX;
        const z1 = cy * sinX;
        const x2 = cx * cosY + z1 * sinY;
        const z2 = -cx * sinY + z1 * cosY;
        positions.push(x2, y1, z2);
        normals.push(0.18, 0.96, 0.12); // soft sunlit upward normal
      }
      uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
      if (!flip) {
        indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
      } else {
        indices.push(vBase, vBase + 2, vBase + 1, vBase, vBase + 3, vBase + 2);
      }
      vBase += 4;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/**
 * Merges static non-instanced meshes sharing the same material inside a building/prop group
 * into a single draw call while keeping transforms local to `root` so object-local triplanar
 * masonry/wood coordinates stay 100% intact.
 */
function mergeStaticMeshesByMaterial(
  root: THREE.Object3D,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  exclude?: Set<THREE.Object3D>
): void {
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const relMat = new THREE.Matrix4();
  const buckets = new Map<
    string,
    {
      mat: THREE.Material;
      castShadow: boolean;
      receiveShadow: boolean;
      meshes: THREE.Mesh[];
    }
  >();
  const matIds = new Map<THREE.Material, number>();
  let nextMatId = 1;

  const walk = (obj: THREE.Object3D) => {
    if (exclude?.has(obj)) return;
    if (obj instanceof THREE.Mesh && !(obj instanceof THREE.InstancedMesh)) {
      const mat = Array.isArray(obj.material) ? null : obj.material;
      const geo = obj.geometry;
      if (mat && geo && geo.attributes.position) {
        let mid = matIds.get(mat);
        if (mid === undefined) {
          mid = nextMatId++;
          matIds.set(mat, mid);
        }
        const hasUv = !!geo.attributes.uv;
        const hasCol = !!geo.attributes.color;
        const key = `${mid}_${obj.castShadow ? 1 : 0}_${obj.receiveShadow ? 1 : 0}_${hasUv ? 1 : 0}_${hasCol ? 1 : 0}`;
        let b = buckets.get(key);
        if (!b) {
          b = { mat, castShadow: obj.castShadow, receiveShadow: obj.receiveShadow, meshes: [] };
          buckets.set(key, b);
        }
        b.meshes.push(obj);
      }
    }
    for (const child of [...obj.children]) walk(child);
  };
  walk(root);

  for (const b of buckets.values()) {
    if (b.meshes.length < 2) continue;
    const geos: THREE.BufferGeometry[] = [];
    for (const m of b.meshes) {
      const src = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      // Keep only consistent standard attributes so mergeGeometries never rejects mismatched extra attrs
      for (const attrName of Object.keys(src.attributes)) {
        if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv' && attrName !== 'color') {
          src.deleteAttribute(attrName);
        }
      }
      if (!src.attributes.normal) src.computeVertexNormals();
      relMat.multiplyMatrices(invRoot, m.matrixWorld);
      src.applyMatrix4(relMat);
      geos.push(src);
      m.parent?.remove(m);
    }
    const merged = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    if (merged) {
      track(merged);
      const mergedMesh = new THREE.Mesh(merged, b.mat);
      mergedMesh.name = `${root.name || 'group'}_merged`;
      mergedMesh.castShadow = b.castShadow;
      mergedMesh.receiveShadow = b.receiveShadow;
      root.add(mergedMesh);
    }
  }
}

export function buildArchitecture(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  water: WaterMaterial,
  particles: ParticleField
): ArchitectureRefs {
  // Pure GPU infinite-resolution coursed European fieldstone masonry (finer weathered limestone, object-local aligned!)
  const stoneMat = applyTriplanarPBR(
    track(new THREE.MeshStandardMaterial({
      color: 0xd0cabd,
      roughness: 0.82,
      metalness: 0.02,
      envMapIntensity: 0.40,
    })),
    { procMode: 'masonry', scale: 1.25, stoneRows: 19.5, masonryMood: 0.18, bumpStrength: 1.05, topMoss: 0.18, mossSlope: 0.62, microGrain: 0.32 }
  );

  const castleStoneMat = applyTriplanarPBR(
    track(new THREE.MeshStandardMaterial({
      color: 0xdad7ce,
      roughness: 0.90,
      metalness: 0.02,
    })),
    { procMode: 'masonry', scale: 1.05, stoneRows: 22.0, masonryMood: 0.42, bumpStrength: 0.92, topMoss: 0.50, mossSlope: 0.50, microGrain: 0.34, mossColor: [0.16, 0.24, 0.06] }
  );

  const roofMat = applyTriplanarPBR(
    track(new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: textures.roofColor,
      bumpMap: textures.roofBump,
      bumpScale: 0.14,
      roughness: 0.91,
      metalness: 0.0,
    })),
    { procMode: 'roof', scale: 0.95, bumpStrength: 0.92, topMoss: 0.14, mossSlope: 0.50, microGrain: 0.32, mossColor: [0.22, 0.27, 0.05] }
  );

  const darkRoofMat = applyTriplanarPBR(
    track(new THREE.MeshStandardMaterial({
      color: 0xdedbd2,
      vertexColors: true,
      map: textures.roofColor,
      bumpMap: textures.roofBump,
      bumpScale: 0.14,
      roughness: 0.92,
      metalness: 0.0,
    })),
    { procMode: 'roof', scale: 0.95, bumpStrength: 0.92, topMoss: 0.12, mossSlope: 0.50, microGrain: 0.32, mossColor: [0.14, 0.20, 0.04] }
  );

  // Continuous solid driftwood timber beams enhanced with infinite-zoom procedural wood fibers & micro-splits!
  const woodMat = track(new THREE.MeshStandardMaterial({
    map: textures.beamWoodColor,
    bumpMap: textures.beamWoodBump,
    bumpScale: 0.06,
    roughness: 0.87,
    metalness: 0.02,
  }));
  woodMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vBeamWp;`)
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 bWp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          bWp = instanceMatrix * bWp;
        #endif
        vBeamWp = (modelMatrix * bWp).xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vBeamWp;
        float bHash(vec2 p){ p=fract(p*vec2(127.1,311.7)); p+=dot(p,p+34.53); return fract(p.x*p.y); }
        float bNoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f); return mix(mix(bHash(i),bHash(i+vec2(1,0)),f.x),mix(bHash(i+vec2(0,1)),bHash(i+vec2(1,1)),f.x),f.y); }`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        float bPix = max(length(fwidth(vBeamWp)), 1e-5);
        float bW1 = 1.0 - smoothstep(0.07, 0.22, bPix * 45.0);
        float bW2 = 1.0 - smoothstep(0.07, 0.22, bPix * 140.0);
        vec2 bCoord = vec2(vBeamWp.x + vBeamWp.z, vBeamWp.y) * 18.0;
        float bFib1 = bNoise(vec2(bCoord.x * 1.4, bCoord.y * 9.5));
        float bFib2 = bNoise(vec2(bCoord.x * 4.5, bCoord.y * 28.0));
        diffuseColor.rgb *= (1.0 + (bFib1 - 0.5) * 0.16 * bW1 + (bFib2 - 0.5) * 0.14 * bW2);`
      );
  };
  woodMat.customProgramCacheKey = () => 'beam_wood_micro_v1';

  // Pure GPU infinite-resolution weathered vertical driftwood oak plank siding for gables!
  // Weathered mid-brown, as in the reference: the old near-white tint made the gable the brightest
  // surface of each house.
  const gableWoodMat = applyTriplanarPBR(
    track(new THREE.MeshStandardMaterial({
      color: 0x8a8272,
      roughness: 0.88,
      metalness: 0.01,
    })),
    { procMode: 'wood', scale: 1.15, bumpStrength: 0.90, topMoss: 0.14, mossSlope: 0.52, microGrain: 0.28, mossColor: [0.19, 0.26, 0.07] }
  );

  // Rich warm hearth-lit amber-orange window glass (subtle interior glow gradient + cozy hearth flicker!)
  const windowGlowUniforms = { uTime: { value: 0 } };
  const windowGlowMat = track(new THREE.ShaderMaterial({
    uniforms: windowGlowUniforms,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          wp = instanceMatrix * wp;
        #endif
        wp = modelMatrix * wp;
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vec2 c = (vUv - 0.5) * 2.0;
        float r2 = dot(c, c);
        float flicker = 1.0 + 0.055 * sin(uTime * 5.2 + vWorldPos.x * 3.1) * cos(uTime * 3.7 + vWorldPos.z * 2.7);
        // Rich cozy amber-orange hearth glow deepening toward window jambs (matches reference windows!)
        vec3 centerCol = vec3(1.58, 0.80, 0.22);
        vec3 edgeCol = vec3(0.84, 0.24, 0.03);
        float grad = clamp(1.0 - r2 * 0.62 - max(0.0, -c.y) * 0.18, 0.0, 1.0);
        vec3 col = mix(edgeCol, centerCol, smoothstep(0.05, 0.95, grad)) * flicker;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  }));

  const darkRecessMat = track(new THREE.MeshStandardMaterial({
    color: 0x100e0a,
    roughness: 0.98,
  }));

  const ironMat = track(new THREE.MeshStandardMaterial({
    color: 0x222325,
    roughness: 0.45,
    metalness: 0.78,
  }));

  const trimStoneMat = applyTriplanarPBR(
    track(new THREE.MeshStandardMaterial({
      color: 0xeeeae0,
      roughness: 0.88,
      metalness: 0.02,
    })),
    { procMode: 'rock', scale: 1.85, bumpStrength: 0.82, topMoss: 0.22, mossSlope: 0.62, microGrain: 0.30 }
  );

  // Tightly beveled individual 3D dressed limestone block (subtly chamfered edges -> snug hairline mortar joints, ZERO wide black trenches!)
  const chippedStoneGeo = (() => {
    const g = track(new THREE.BoxGeometry(1, 1, 1, 2, 2, 2));
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
      const corner = (ax > 0.42 && ay > 0.42 ? 0.032 : 0) + (ax > 0.42 && az > 0.42 ? 0.032 : 0) + (ay > 0.42 && az > 0.42 ? 0.032 : 0);
      const chip = Math.sin(x * 13.7 + y * 9.3 + z * 11.1) * 0.016;
      const k = 1.0 - corner * 0.48 + chip;
      p.setXYZ(i, x * k, y * k, z * k);
    }
    g.computeVertexNormals();
    return g;
  })();

  // Delicate velvety micro-moss leaf sprigs (0.065) hugging roof moss patches in slab-local space (ZERO cauliflower balls!)
  const roofFlockGeo = track(createCrossedLeafGeo(0.068));
  const roofFlockMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.leafCluster,
    alphaTest: 0.34,
    alphaToCoverage: true,
    side: THREE.FrontSide,
    roughness: 0.95,
  }));

  function buildPitchedRoof(
    width: number,
    depth: number,
    ridgeH: number,
    mat: THREE.Material,
    gableMat: THREE.Material = gableWoodMat,
    mossStyle: 'golden' | 'emerald' | 'none' = 'none',
    mossSeed = 101
  ): THREE.Group {
    const g = new THREE.Group();
    const halfD = depth * 0.5 + 0.14;
    const slopeLen = Math.hypot(halfD, ridgeH) + 0.14;
    const slopeAng = Math.atan2(ridgeH, halfD);
    const thickness = 0.078;
    const mStyle: 'golden' | 'emerald' = mossStyle === 'golden' ? 'golden' : 'emerald';

    // Real high-subdivision 3D stepped-shingle roof slabs with sculpted low-profile velvety moss blankets!
    // The roof runs 0.10 past each gable wall (was 0.05): the verge shades the gable, as in the reference.
    const roofW = width + 0.20;
    const slabGeo1 = track(createShingledMossRoofSlab(roofW, thickness, slopeLen, mStyle, mossSeed));
    const slabGeo2 = track(createShingledMossRoofSlab(roofW - 0.012, thickness, slopeLen, mStyle, mossSeed + 41));
    const s1 = new THREE.Mesh(slabGeo1, mat);
    s1.position.set(0, ridgeH * 0.5, halfD * 0.5);
    s1.rotation.x = slopeAng;
    s1.castShadow = true;
    s1.receiveShadow = true;

    const s2 = new THREE.Mesh(slabGeo2, mat);
    s2.position.set(0, ridgeH * 0.5, -halfD * 0.5);
    s2.rotation.x = -slopeAng;
    s2.castShadow = true;
    s2.receiveShadow = true;

    // Attach ultra-fine velvety micro-moss flock directly in each slab's local space (y = +thickness*0.5 -> NEVER floats!)
    if (mossStyle !== 'none') {
      const mRng = mulberry32(mossSeed + 99);
      const isGolden = mossStyle === 'golden';
      const attachFlock = (slab: THREE.Mesh, slabW: number, seedOff: number) => {
        const fDummy = new THREE.Object3D();
        const pts: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
        for (let i = 0; i < 160; i++) {
          const u = 0.05 + mRng() * 0.90;
          const v = 0.06 + mRng() * 0.88;
          const mBroad = fbm2D(u * 3.8 + (mossSeed + seedOff) * 0.13, v * 3.2 - (mossSeed + seedOff) * 0.07, 4, mossSeed + seedOff);
          const eaveBoost = isGolden ? (0.14 - Math.abs(v - 0.48) * 0.18) : (0.12 * v + 0.04);
          if (mBroad * 0.85 + eaveBoost < (isGolden ? 0.44 : 0.50)) continue;
          const lx = (u - 0.5) * slabW;
          const lz = (v - 0.5) * slopeLen;
          const sc = 0.72 + mRng() * 0.58;
          fDummy.position.set(lx, thickness * 0.5 + 0.022, lz);
          fDummy.rotation.set((mRng() - 0.5) * 0.25, mRng() * Math.PI * 2, (mRng() - 0.5) * 0.25);
          fDummy.scale.set(sc, sc * 0.42, sc);
          fDummy.updateMatrix();
          const hue = isGolden ? (0.19 + mRng() * 0.04) : (0.23 + mRng() * 0.05);
          const sat = isGolden ? (0.48 + mRng() * 0.18) : (0.42 + mRng() * 0.16);
          const lum = isGolden ? (0.24 + mRng() * 0.15) : (0.13 + mRng() * 0.11);
          pts.push({ mat: fDummy.matrix.clone(), col: new THREE.Color().setHSL(hue, sat, lum) });
        }
        if (pts.length > 0) {
          const inst = new THREE.InstancedMesh(roofFlockGeo, roofFlockMat, pts.length);
          inst.receiveShadow = true;
          pts.forEach((p, idx) => {
            inst.setMatrixAt(idx, p.mat);
            inst.setColorAt(idx, p.col);
          });
          inst.instanceMatrix.needsUpdate = true;
          if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
          slab.add(inst);
        }
      };
      attachFlock(s1, roofW, 0);
      attachFlock(s2, roofW - 0.014, 41);
    }

    // Watertight pentagon gable wall whose sloped top edges match the EXACT roof slope (slopeAng) and embed
    // 38mm solidly into BOTH the stone wall below (-0.035) AND the roof slabs above -> ZERO triangular daylight gap!
    // Recessed 12mm on ±Z eave sides (hidden under roof overhang) so side faces are never coplanar with stone walls.
    const gableW = Math.max(0.1, width - 0.016);
    const gableHalfD = depth * 0.5 - 0.012;
    const wallRoofY = ridgeH * (1 - gableHalfD / halfD);
    const gableShape = new THREE.Shape();
    gableShape.moveTo(-gableHalfD, -0.035);
    gableShape.lineTo(gableHalfD, -0.035);
    gableShape.lineTo(gableHalfD, wallRoofY + 0.038);
    gableShape.lineTo(0, ridgeH + 0.038);
    gableShape.lineTo(-gableHalfD, wallRoofY + 0.038);
    gableShape.closePath();
    const gableGeo = track(new THREE.ExtrudeGeometry(gableShape, { depth: gableW, bevelEnabled: false }));
    gableGeo.rotateY(Math.PI / 2);
    gableGeo.translate(-gableW * 0.5, 0, 0);
    const gableMesh = new THREE.Mesh(gableGeo, gableMat);
    gableMesh.castShadow = true;
    gableMesh.receiveShadow = true;

    // Horizontal weathered solid timber tie-beam across the stone-to-gable seam (continuous lengthwise grain!)
    const beamGeo = track(new THREE.BoxGeometry(0.068, 0.064, depth + 0.04));
    for (const sideX of [-width * 0.5 - 0.004, width * 0.5 + 0.004]) {
      const beam = new THREE.Mesh(beamGeo, woodMat);
      beam.position.set(sideX, 0.018, 0);
      beam.castShadow = true;
      beam.receiveShadow = true;
      g.add(beam);
    }

    // ONE unified mitered chevron bargeboard timber frame per gable end:
    // - Square-cut eave ends perpendicular to the roof slope (never hanging vertical tails!)
    // - Slope-aligned longitudinal UVs so continuous solid wood grain flows along EACH roof leg (ONE plate!)
    // - Embedded solidly into the roof overhang & flush over the gable planks (ZERO gap, ZERO coplanar overlap!)
    const eaveReach = halfD + 0.044;
    const eaveY = ridgeH - (ridgeH / halfD) * eaveReach;
    const bargeTopOff = (thickness * 0.5) / Math.cos(slopeAng) - 0.004;
    const bargeH = 0.068;
    const tz = Math.cos(slopeAng);
    const ty = -Math.sin(slopeAng);
    const nz = -Math.sin(slopeAng);
    const ny = -Math.cos(slopeAng);
    const ridgeTopY = ridgeH + bargeTopOff;
    const eaveTopY = eaveY + bargeTopOff;
    const innerApexY = ridgeTopY - bargeH / Math.cos(slopeAng);

    const bargeShape = new THREE.Shape();
    bargeShape.moveTo(-eaveReach, eaveTopY);
    bargeShape.lineTo(0, ridgeTopY);
    bargeShape.lineTo(eaveReach, eaveTopY);
    bargeShape.lineTo(eaveReach + nz * bargeH, eaveTopY + ny * bargeH);
    bargeShape.lineTo(0, innerApexY);
    bargeShape.lineTo(-(eaveReach + nz * bargeH), eaveTopY + ny * bargeH);
    bargeShape.closePath();

    const bargeThick = 0.056;
    const bargeGeo = track(new THREE.ExtrudeGeometry(bargeShape, { depth: bargeThick, bevelEnabled: false }));
    bargeGeo.rotateY(Math.PI / 2);
    bargeGeo.translate(-bargeThick * 0.5, 0, 0);
    // Re-project UVs along each sloped timber leg so continuous wood grain runs parallel to the beam!
    {
      const bPos = bargeGeo.attributes.position;
      const bUv = bargeGeo.attributes.uv;
      for (let i = 0; i < bPos.count; i++) {
        const bx = bPos.getX(i);
        const by = bPos.getY(i);
        const bz = bPos.getZ(i);
        const sZ = Math.abs(bz);
        const along = sZ * tz + (by - ridgeTopY) * ty;
        const across = sZ * nz + (by - ridgeTopY) * ny;
        bUv.setXY(i, along * 1.15, (across + bx * 0.85) * 4.5);
      }
      bUv.needsUpdate = true;
    }
    for (const sign of [-1, 1]) {
      const barge = new THREE.Mesh(bargeGeo, woodMat);
      barge.position.set(sign * (roofW * 0.5 - 0.002), 0, 0);
      barge.castShadow = true;
      barge.receiveShadow = true;
      g.add(barge);
    }

    // Solid weathered ridge timber beam capping the mitered bargeboard peak & projecting subtly at each gable
    // (matches the miniature cottage reference — ONE clean wooden ridge beam with zero overlapping tiles!)
    const ridgeBeamGeo = track(new THREE.BoxGeometry(roofW + 0.088, 0.068, 0.072));
    const ridgeBeam = new THREE.Mesh(ridgeBeamGeo, woodMat);
    ridgeBeam.position.set(0, ridgeH + bargeTopOff + 0.008, 0);
    ridgeBeam.castShadow = true;
    ridgeBeam.receiveShadow = true;
    g.add(ridgeBeam);

    g.add(gableMesh, s1, s2);
    return g;
  }

  // Batched handcrafted 3D architectural details (windows, doors, ironwork, stone trim & quoins -> 4 draw calls!)
  const unitBoxGeo = track(new THREE.BoxGeometry(1, 1, 1));
  const woodFrameMats: THREE.Matrix4[] = [];
  const glowPaneMats: THREE.Matrix4[] = [];
  const stoneTrimMats: THREE.Matrix4[] = [];
  const ironMats: THREE.Matrix4[] = [];
  const helperObj = new THREE.Object3D();

  const pushLocalBox = (
    list: THREE.Matrix4[],
    parent: THREE.Group,
    lx: number, ly: number, lz: number,
    rotY: number,
    offX: number, offY: number, offZ: number,
    sx: number, sy: number, sz: number,
    rotZ = 0
  ) => {
    const c = Math.cos(rotY), s = Math.sin(rotY);
    helperObj.position.set(
      lx + offX * c + offZ * s,
      ly + offY,
      lz - offX * s + offZ * c
    );
    helperObj.rotation.set(0, rotY, rotZ);
    helperObj.scale.set(sx, sy, sz);
    helperObj.updateMatrix();
    list.push(new THREE.Matrix4().multiplyMatrices(parent.matrixWorld, helperObj.matrix));
  };

  function addWindow(
    parent: THREE.Group,
    x: number, y: number, z: number,
    rotY: number,
    w = 0.21, h = 0.23,
    shutters = false
  ) {
    parent.updateMatrixWorld(true);
    const frameT = 0.028;
    const frameD = 0.072;
    // Deep recessed weathered timber sill & thick projecting lintel (matching detailed window reference!)
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, 0, -h * 0.5 - 0.028, 0.032, w + 0.10, 0.036, 0.105);
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, 0, h * 0.5 + 0.030, 0.024, w + 0.11, 0.044, 0.088);
    // Deep 4-piece recessed oak window casing casting authentic interior shadow around the glowing glass!
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, -w * 0.5, 0, 0.018, frameT, h + frameT, frameD);
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, w * 0.5, 0, 0.018, frameT, h + frameT, frameD);
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, 0, h * 0.5, 0.018, w + frameT, frameT, frameD);
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, 0, -h * 0.5, 0.018, w + frameT, frameT, frameD);
    // Deeply recessed warm glowing hearth-lit glass pane
    pushLocalBox(glowPaneMats, parent, x, y, z, rotY, 0, 0, 0.008, w - 0.018, h - 0.018, 0.020);
    // Crisp slender 6-pane leaded dark-wood mullions (1 vertical + 2 horizontal bars!)
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, 0, 0, 0.026, 0.014, h - 0.01, 0.020);
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, 0, h * 0.17, 0.026, w - 0.01, 0.012, 0.020);
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, 0, -h * 0.17, 0.026, w - 0.01, 0.012, 0.020);
    // Open flanking recessed-panel weathered wooden shutters solidly embedded into stone facade (ZERO air gap!)
    if (shutters) {
      const shW = w * 0.48;
      const shH = h + 0.024;
      for (const sSide of [-1, 1]) {
        const sx = sSide * (w * 0.5 + frameT * 0.42 + shW * 0.50);
        // Back shutter panel embeds 6mm INTO stone wall (z = -0.006 .. +0.022)
        pushLocalBox(woodFrameMats, parent, x, y, z, rotY, sx, 0, 0.008, shW, shH, 0.028);
        // Raised outer frame stiles & rails embedded 6mm INTO shutter panel
        pushLocalBox(woodFrameMats, parent, x, y, z, rotY, sx, shH * 0.42, 0.024, shW, 0.026, 0.016);
        pushLocalBox(woodFrameMats, parent, x, y, z, rotY, sx, -shH * 0.42, 0.024, shW, 0.026, 0.016);
        pushLocalBox(woodFrameMats, parent, x, y, z, rotY, sx - shW * 0.38, 0, 0.024, 0.020, shH * 0.76, 0.016);
        pushLocalBox(woodFrameMats, parent, x, y, z, rotY, sx + shW * 0.38, 0, 0.024, 0.020, shH * 0.76, 0.016);
        pushLocalBox(ironMats, parent, x, y, z, rotY, sSide * (w * 0.5 + 0.024), shH * 0.30, 0.034, 0.044, 0.011, 0.010);
        pushLocalBox(ironMats, parent, x, y, z, rotY, sSide * (w * 0.5 + 0.024), -shH * 0.30, 0.034, 0.044, 0.011, 0.010);
      }
    }
  }

  function addDoor(parent: THREE.Group, x: number, y: number, z: number, rotY: number, w = 0.32, h = 0.56) {
    parent.updateMatrixWorld(true);
    const jambW = 0.055;
    // 3-piece chunky chiseled stone surround (left jamb, right jamb, lintel + stone threshold step — ZERO box behind door!)
    pushLocalBox(stoneTrimMats, parent, x, y, z, rotY, -w * 0.5 - jambW * 0.48, 0, 0.016, jambW, h + 0.04, 0.078);
    pushLocalBox(stoneTrimMats, parent, x, y, z, rotY, w * 0.5 + jambW * 0.48, 0, 0.016, jambW, h + 0.04, 0.078);
    pushLocalBox(stoneTrimMats, parent, x, y, z, rotY, 0, h * 0.5 + 0.038, 0.020, w + jambW * 2.2, 0.068, 0.092);
    pushLocalBox(stoneTrimMats, parent, x, y, z, rotY, 0, -h * 0.5 - 0.022, 0.052, w + 0.14, 0.048, 0.14);
    // Recessed weathered oak plank door leaf
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, 0, 0, 0.012, w, h, 0.036);
    // Horizontal cross-ledges & diagonal wooden brace (authentic medieval plank door!)
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, 0, h * 0.30, 0.034, w * 0.92, 0.038, 0.022);
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, 0, -h * 0.28, 0.034, w * 0.92, 0.038, 0.022);
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, 0, 0.01, 0.032, 0.032, h * 0.62, 0.018, 0.46);
    // Forged dark iron strap hinges + iron door ring handle!
    pushLocalBox(ironMats, parent, x, y, z, rotY, -w * 0.26, h * 0.30, 0.048, w * 0.42, 0.018, 0.012);
    pushLocalBox(ironMats, parent, x, y, z, rotY, -w * 0.26, -h * 0.28, 0.048, w * 0.42, 0.018, 0.012);
    pushLocalBox(ironMats, parent, x, y, z, rotY, w * 0.32, -0.02, 0.046, 0.032, 0.044, 0.022);
  }

  function addCornerQuoins(parent: THREE.Group, w: number, h: number, d: number, seed: number) {
    parent.updateMatrixWorld(true);
    const qRng = mulberry32(seed);
    const rows = Math.max(4, Math.round(h / 0.13));
    const rowH = h / rows;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        for (let r = 0; r < rows; r++) {
          const longX = r % 2 === 0;
          const qW = longX ? 0.17 : 0.10;
          const qD = longX ? 0.10 : 0.17;
          const qH = rowH * (0.86 + qRng() * 0.10);
          helperObj.position.set(
            sx * (w * 0.5 - qW * 0.42 + 0.014),
            (r + 0.5) * rowH,
            sz * (d * 0.5 - qD * 0.42 + 0.014)
          );
          helperObj.rotation.set(0, (qRng() - 0.5) * 0.04, 0);
          helperObj.scale.set(qW, qH, qD);
          helperObj.updateMatrix();
          stoneTrimMats.push(new THREE.Matrix4().multiplyMatrices(parent.matrixWorld, helperObj.matrix));
        }
      }
    }
  }

  // Shared continuous sculpted stone material: bright sunlit weathered medieval limestone + aligned flagstone tops!
  const sculptedMasonryMat = applyTriplanarPBR(
    track(new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.78,
      metalness: 0.02,
      envMapIntensity: 0.45,
    })),
    { procMode: 'masonry', scale: 1.55, stoneRows: 22.5, masonryMood: 0.14, bumpStrength: 1.05, topMoss: 0.24, mossSlope: 0.62, microGrain: 0.32, mossColor: [0.15, 0.25, 0.04] }
  );

  // Helper: continuous sculpted 3D displaced-stone chimney tier with fine stacked dry-stone blocks (matches chimney reference!)
  function addStoneChimneyTier(
    parent: THREE.Group,
    cx: number, cy: number, cz: number,
    w: number, h: number, d: number,
    seed: number,
    addFlueTop = false
  ) {
    const bodyGeo = track(createSculptedMasonryBox(w, h, d, {
      courseH: 0.044,
      stoneW: 0.075,
      relief: 0.015,
      mossTop: 0.24,
      seed,
      stepDens: 0.032,
    }));
    const body = new THREE.Mesh(bodyGeo, sculptedMasonryMat);
    body.position.set(cx, cy, cz);
    body.castShadow = true;
    body.receiveShadow = true;
    parent.add(body);

    if (addFlueTop) {
      // Genuine hollow stone chimney crown (outer stone rim + recessed interior soot pit — ZERO raised black lid!)
      const ow = (w + 0.068) * 0.5;
      const od = (d + 0.068) * 0.5;
      const iw = Math.max(0.055, w * 0.5 - 0.055);
      const id = Math.max(0.055, d * 0.5 - 0.055);
      const rimShape = new THREE.Shape();
      rimShape.moveTo(-ow, -od);
      rimShape.lineTo(ow, -od);
      rimShape.lineTo(ow, od);
      rimShape.lineTo(-ow, od);
      rimShape.closePath();
      const hole = new THREE.Path();
      hole.moveTo(-iw, -id);
      hole.lineTo(-iw, id);
      hole.lineTo(iw, id);
      hole.lineTo(iw, -id);
      hole.closePath();
      rimShape.holes.push(hole);

      const rimH = 0.095;
      const rimGeo = track(new THREE.ExtrudeGeometry(rimShape, {
        depth: rimH,
        bevelEnabled: true,
        bevelThickness: 0.010,
        bevelSize: 0.008,
        bevelSegments: 2,
      }));
      rimGeo.rotateX(-Math.PI / 2);
      const rim = new THREE.Mesh(rimGeo, castleStoneMat);
      rim.position.set(cx, cy + h * 0.5 - 0.018, cz);
      rim.castShadow = true;
      rim.receiveShadow = true;
      parent.add(rim);

      // Recessed dark soot flue floor tucked deeply inside the hollow stone rim
      const flue = new THREE.Mesh(
        track(new THREE.BoxGeometry(iw * 1.92, 0.024, id * 1.92)),
        darkRecessMat
      );
      flue.position.set(cx, cy + h * 0.5 + 0.016, cz);
      parent.add(flue);
    }
  }

  // =========================================================================
  // 1. MAIN TWO-STORY STONE COTTAGE
  // =========================================================================
  const mainHouse = new THREE.Group();
  const mhX = LAYOUT.mainHouse.x, mhZ = LAYOUT.mainHouse.z;
  const mhY = getTerrainHeight(mhX, mhZ) - 0.12;
  mainHouse.position.set(mhX, mhY, mhZ);
  mainHouse.rotation.y = LAYOUT.mainHouse.rotY;

  const mhW = 2.02, mhH = 1.26, mhD = 1.36;
  const mhBody = new THREE.Mesh(track(new THREE.BoxGeometry(mhW, mhH, mhD)), stoneMat);
  mhBody.position.y = mhH * 0.5;
  mhBody.castShadow = true;
  mhBody.receiveShadow = true;
  mainHouse.add(mhBody);

  const mhRoof = buildPitchedRoof(mhW, mhD, 0.90, roofMat, gableWoodMat, 'golden', 411);
  mhRoof.position.y = mhH;
  mainHouse.add(mhRoof);

  // Horizontal weathered timber stringcourse cornice beam between 1st & 2nd floor (matching cottage reference!)
  const mhBand = new THREE.Mesh(track(new THREE.BoxGeometry(mhW + 0.08, 0.068, 0.068)), woodMat);
  mhBand.position.set(0, 0.67, mhD * 0.5 + 0.018);
  mhBand.castShadow = true;
  mhBand.receiveShadow = true;
  mainHouse.add(mhBand);

  // Handcrafted stepped 3D stone-block chimney flush with left gable wall!
  addStoneChimneyTier(mainHouse, -mhW * 0.5 - 0.04, 0.68, 0.0, 0.48, 1.38, 0.58, 701, false);
  addStoneChimneyTier(mainHouse, -mhW * 0.5 - 0.02, 1.80, 0.0, 0.36, 0.88, 0.40, 702, true);

  addWindow(mainHouse, -0.52, 0.91, mhD * 0.5, 0, 0.21, 0.22, true);
  addWindow(mainHouse, 0.12, 0.91, mhD * 0.5, 0, 0.21, 0.22, true);
  addWindow(mainHouse, 0.66, 0.91, mhD * 0.5, 0, 0.19, 0.20, true);
  addWindow(mainHouse, -0.52, 0.39, mhD * 0.5, 0, 0.20, 0.23, false);
  addDoor(mainHouse, 0.14, 0.33, mhD * 0.5, 0, 0.30, 0.56);
  addWindow(mainHouse, 0.66, 0.40, mhD * 0.5, 0, 0.19, 0.21, false);
  addCornerQuoins(mainHouse, mhW, mhH, mhD, 101);

  scene.add(mainHouse);
  mainHouse.updateMatrixWorld(true);
  const chimney1Top = new THREE.Vector3(-mhW * 0.5 - 0.02, 2.25, 0.0).applyMatrix4(mainHouse.matrixWorld);

  // =========================================================================
  // 2. FRONT-LEFT SMALLER COTTAGE (weathered algae-stained timber gable + 3D roof moss!)
  // =========================================================================
  const frontHouse = new THREE.Group();
  const fhX = LAYOUT.cottage.x, fhZ = LAYOUT.cottage.z;
  const fhY = getTerrainHeight(fhX, fhZ) - 0.10;
  frontHouse.position.set(fhX, fhY, fhZ);
  frontHouse.rotation.y = LAYOUT.cottage.rotY;

  const fhW = 1.54, fhH = 0.80, fhD = 1.14;
  const fhBody = new THREE.Mesh(track(new THREE.BoxGeometry(fhW, fhH, fhD)), stoneMat);
  fhBody.position.y = fhH * 0.5;
  fhBody.castShadow = true;
  fhBody.receiveShadow = true;
  frontHouse.add(fhBody);

  // Weathered algae-stained vertical timber gable + dark shingle roof with 3D emerald moss blanket!
  const fhRoof = buildPitchedRoof(fhW, fhD, 0.73, darkRoofMat, gableWoodMat, 'emerald', 522);
  fhRoof.position.y = fhH;
  frontHouse.add(fhRoof);

  // Handcrafted 3D stone-block chimney on front cottage!
  addStoneChimneyTier(frontHouse, -fhW * 0.36, 0.86, -0.14, 0.28, 1.54, 0.30, 703, true);

  addDoor(frontHouse, fhW * 0.5, 0.31, 0.06, Math.PI / 2, 0.28, 0.52);
  addWindow(frontHouse, -0.24, 0.38, fhD * 0.5, 0, 0.19, 0.20, false);
  addCornerQuoins(frontHouse, fhW, fhH, fhD, 202);

  scene.add(frontHouse);
  frontHouse.updateMatrixWorld(true);
  const chimney2Top = new THREE.Vector3(-fhW * 0.36, 1.66, -0.14).applyMatrix4(frontHouse.matrixWorld);

  // Instanced wooden fence posts & rails (1 draw call for all fence pieces!)
  const fencePts: Array<[number, number]> = [
    [-5.25, 3.25],
    [-4.35, 3.9],
    [-3.5, 4.05],
    [-2.95, 3.4],
    [-2.7, 2.75],
    // Millrace fence near waterwheel
    [-0.25, 0.55],
    [0.2, -0.75],
    [0.45, -1.5],
  ];
  const dummy = new THREE.Object3D();
  const fenceMatrices: THREE.Matrix4[] = [];

  for (let i = 0; i < fencePts.length; i++) {
    const [fx, fz] = fencePts[i];
    const fy = getTerrainHeight(fx, fz);
    dummy.position.set(fx, fy + 0.18, fz);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(0.06, 0.42, 0.06);
    dummy.updateMatrix();
    fenceMatrices.push(dummy.matrix.clone());

    if (i < fencePts.length - 1 && i !== 4) {
      const [nx, nz] = fencePts[i + 1];
      const ny = getTerrainHeight(nx, nz);
      const len = Math.hypot(nx - fx, nz - fz);
      const ang = Math.atan2(nz - fz, nx - fx);
      for (const hOff of [0.15, 0.29]) {
        dummy.position.set((fx + nx) * 0.5, (fy + ny) * 0.5 + hOff, (fz + nz) * 0.5);
        dummy.rotation.set(0, -ang, 0);
        dummy.scale.set(len, 0.035, 0.032);
        dummy.updateMatrix();
        fenceMatrices.push(dummy.matrix.clone());
      }
    }
  }
  const fenceInst = new THREE.InstancedMesh(unitBoxGeo, woodMat, fenceMatrices.length);
  fenceInst.castShadow = true;
  fenceMatrices.forEach((m, i) => fenceInst.setMatrixAt(i, m));
  fenceInst.instanceMatrix.needsUpdate = true;
  scene.add(fenceInst);

  // =========================================================================
  // 3. WATERMILL + DETAILED SPOKED WOODEN WATERWHEEL
  // =========================================================================
  const mill = new THREE.Group();
  const wmX = LAYOUT.mill.x, wmZ = LAYOUT.mill.z;
  const wmY = getTerrainHeight(wmX, wmZ) - 0.12;
  mill.position.set(wmX, wmY, wmZ);
  mill.rotation.y = LAYOUT.mill.rotY;

  const wmW = 1.70, wmH = 0.94, wmD = 1.22;
  const wmBody = new THREE.Mesh(track(new THREE.BoxGeometry(wmW, wmH, wmD)), stoneMat);
  wmBody.position.y = wmH * 0.5;
  wmBody.castShadow = true;
  wmBody.receiveShadow = true;
  mill.add(wmBody);

  // Timber plank gable end triangle + 3D emerald roof moss blanket on watermill!
  const wmRoof = buildPitchedRoof(wmW, wmD, 0.76, darkRoofMat, gableWoodMat, 'emerald', 633);
  wmRoof.position.y = wmH;
  mill.add(wmRoof);

  addWindow(mill, 0.18, 0.42, wmD * 0.5, 0, 0.21, 0.21);
  addDoor(mill, -0.42, 0.31, wmD * 0.5, 0, 0.28, 0.52);
  addCornerQuoins(mill, wmW, wmH, wmD, 303);

  // Waterwheel on right (+X) gable wall (cleanly aligned with overshot flume, clear of roof bargeboard!)
  const wheelGroup = new THREE.Group();
  wheelGroup.position.set(wmW * 0.5 + 0.195, 0.52, 0.06);
  const wheelR = 0.52;
  const wheelRimGeo = track(new THREE.TorusGeometry(wheelR, 0.036, 7, 20));
  wheelRimGeo.rotateY(Math.PI / 2);
  const rim1 = new THREE.Mesh(wheelRimGeo, woodMat);
  rim1.position.x = -0.07;
  const rim2 = new THREE.Mesh(wheelRimGeo, woodMat);
  rim2.position.x = 0.07;
  wheelGroup.add(rim1, rim2);

  // Instanced spokes + paddles + axle in 1 draw call!
  const wheelBits: THREE.Matrix4[] = [];
  dummy.position.set(0, 0, 0);
  dummy.rotation.set(0, 0, 0);
  dummy.scale.set(0.42, 0.11, 0.11);
  dummy.updateMatrix();
  wheelBits.push(dummy.matrix.clone());
  for (let i = 0; i < 4; i++) {
    dummy.position.set(0, 0, 0);
    dummy.rotation.set((i / 4) * Math.PI, 0, 0);
    dummy.scale.set(0.035, wheelR * 1.94, 0.035);
    dummy.updateMatrix();
    wheelBits.push(dummy.matrix.clone());
  }
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    dummy.position.set(0, Math.cos(a) * wheelR, Math.sin(a) * wheelR);
    dummy.rotation.set(-a, 0, 0);
    dummy.scale.set(0.18, 0.028, 0.11);
    dummy.updateMatrix();
    wheelBits.push(dummy.matrix.clone());
  }
  const wheelInst = new THREE.InstancedMesh(unitBoxGeo, woodMat, wheelBits.length);
  wheelInst.castShadow = true;
  wheelBits.forEach((m, i) => wheelInst.setMatrixAt(i, m));
  wheelInst.instanceMatrix.needsUpdate = true;
  wheelGroup.add(wheelInst);
  mill.add(wheelGroup);

  // =========================================================================
  // 3b. OVERSHOT MILLRACE AQUEDUCT FLUME + FALLING WATER STREAM + STONE TAILRACE TO RIVER!
  // =========================================================================
  // Makes the watermill 100% physically believable: timber flume delivers hillside water over the
  // top wheel buckets -> pouring water curtain splashes into stone wheel pit -> tailrace flows into river!
  const flumeX = wmW * 0.5 + 0.195;
  const flumeY = 1.08;
  const flumeLen = 1.55;
  const flumeZCenter = -0.74;
  // ONE unified watertight U-shaped wooden aqueduct trough (clear of gable bargeboard, ZERO air gaps or coplanar overlap!)
  const flumeShape = new THREE.Shape();
  flumeShape.moveTo(-0.11, -0.02);
  flumeShape.lineTo(0.11, -0.02);
  flumeShape.lineTo(0.11, 0.11);
  flumeShape.lineTo(0.082, 0.11);
  flumeShape.lineTo(0.082, 0.02);
  flumeShape.lineTo(-0.082, 0.02);
  flumeShape.lineTo(-0.082, 0.11);
  flumeShape.lineTo(-0.11, 0.11);
  flumeShape.closePath();
  const flumeGeo = track(new THREE.ExtrudeGeometry(flumeShape, { depth: flumeLen, bevelEnabled: false }));
  flumeGeo.translate(0, 0, -flumeLen * 0.5);
  const flumeTrough = new THREE.Mesh(flumeGeo, woodMat);
  flumeTrough.name = 'millAqueductTrough';
  flumeTrough.position.set(flumeX, flumeY, flumeZCenter);
  flumeTrough.rotation.x = 0.055;
  flumeTrough.castShadow = true;
  flumeTrough.receiveShadow = true;

  // Timber trestle cross-cap + legs solidly embedded INTO trough underside (no floating gap, non-coplanar faces!)
  const trestleCap = new THREE.Mesh(track(new THREE.BoxGeometry(0.30, 0.064, 0.088)), woodMat);
  trestleCap.position.set(flumeX, flumeY - 0.044, -0.82);
  trestleCap.castShadow = true;
  const trestleA = new THREE.Mesh(track(new THREE.BoxGeometry(0.064, 1.08, 0.064)), woodMat);
  trestleA.position.set(flumeX - 0.108, 0.49, -0.82);
  trestleA.castShadow = true;
  const trestleB = new THREE.Mesh(track(new THREE.BoxGeometry(0.064, 1.08, 0.064)), woodMat);
  trestleB.position.set(flumeX + 0.108, 0.49, -0.82);
  trestleB.castShadow = true;
  const trestleCross = new THREE.Mesh(track(new THREE.BoxGeometry(0.24, 0.052, 0.044)), woodMat);
  trestleCross.position.set(flumeX, 0.58, -0.82);

  // Mossy sculpted stone springhead culvert pier grounding the uphill rear end of the aqueduct flume!
  const intakePier = new THREE.Mesh(
    track(createSculptedMasonryBox(0.46, 1.38, 0.44, { courseH: 0.085, stoneW: 0.14, relief: 0.018, mossTop: 0.75, seed: 809 })),
    castleStoneMat
  );
  intakePier.name = 'millAqueductIntakePier';
  intakePier.position.set(flumeX, 0.62, flumeZCenter - flumeLen * 0.5 - 0.12);
  intakePier.castShadow = true;
  intakePier.receiveShadow = true;

  mill.add(flumeTrough, trestleCap, trestleA, trestleB, trestleCross, intakePier);

  // The mill water is the river's water: same material, so the colour and foam always match.
  const millWaterMat = water.material;

  // Flowing water inside overhead trough
  const flumeWaterGeo = track(new THREE.PlaneGeometry(0.156, flumeLen - 0.04, 4, 16));
  // The plane's uv.y = 1 edge is the intake end, so the water runs from 1 to 0.
  addWaterAttributes(flumeWaterGeo, { turb: 0.3, depth: 0.25, width: 0.156, length: flumeLen, reversed: true });
  const flumeWater = new THREE.Mesh(flumeWaterGeo, millWaterMat);
  flumeWater.rotation.x = -Math.PI / 2 + 0.055;
  flumeWater.position.set(flumeX, flumeY + 0.046, flumeZCenter);
  mill.add(flumeWater);

  // Curved falling waterfall arc pouring from flume lip onto wheel buckets & down into the pit!
  const pourGeo = track(new THREE.PlaneGeometry(0.16, 1.05, 6, 18));
  const pp = pourGeo.attributes.position;
  for (let i = 0; i < pp.count; i++) {
    const py = pp.getY(i); // +0.525 top -> -0.525 bottom
    const t = (0.525 - py) / 1.05; // 0 at spout lip -> 1 at wheel pit
    const arcZ = 0.02 + Math.sin(t * Math.PI * 0.72) * 0.52;
    const arcY = 1.08 - t * t * 1.04;
    pp.setXYZ(i, pp.getX(i), arcY, arcZ);
  }
  pourGeo.computeVertexNormals();
  // A falling sheet, not a white band: clear at the flume lip, breaking into white strands on the way down.
  // The pattern width is wider than the strip so that several strands fit across it.
  addWaterAttributes(pourGeo, { turb: (along) => 0.2 + 0.7 * along * along, fall: 1, depth: 0.2, width: 0.5, length: 1.05, reversed: true });
  const pourMesh = new THREE.Mesh(pourGeo, millWaterMat);
  pourMesh.name = 'millracePourCurtain';
  pourMesh.position.set(flumeX, 0.0, 0.0);
  mill.add(pourMesh);

  // Mossy stone wheel-pit curb along mill foundation side (leaving outer river-exit side completely open to tailrace!)
  const pitWallGeo = track(createSculptedMasonryBox(0.08, 0.20, 1.05, { courseH: 0.06, stoneW: 0.11, relief: 0.012, mossTop: 0.55, seed: 641 }));
  const pitWallL = new THREE.Mesh(pitWallGeo, sculptedMasonryMat);
  pitWallL.position.set(flumeX - 0.17, 0.05, 0.10);
  mill.add(pitWallL);

  scene.add(mill);
  mill.updateMatrixWorld(true);

  // Droplets where the pour hits the wheel pit, thrown toward the tailrace.
  {
    const pit = mill.localToWorld(new THREE.Vector3(flumeX, 0.1, 0.42));
    const out = new THREE.Vector3(TAILRACE[1][0] - TAILRACE[0][0], 0, TAILRACE[1][1] - TAILRACE[0][1]).normalize();
    particles.addSplash(pit.x, pit.y, pit.z, 0.14, 90, 0.75, out.x, out.z);
  }

  // Curved mossy stone-lined TAILRACE STREAM carrying splashing wheel water straight into the main river!
  const tailPts = [
    ...TAILRACE.map(([px, pz]) => new THREE.Vector3(px, 0, pz)),
  ];
  const tailCurve = new THREE.CatmullRomCurve3(tailPts);
  const tailSegs = 28;
  const tailPos: number[] = [];
  const tailUvs: number[] = [];
  const tailIdx: number[] = [];
  const tp = new THREE.Vector3();
  const tt = new THREE.Vector3();
  const ts = new THREE.Vector3();
  const tailStoneGeo = track(createFracturedRockGeo(0.11, 653, 3, 0.62));
  const tailStoneMats: THREE.Matrix4[] = [];
  for (let i = 0; i <= tailSegs; i++) {
    const f = i / tailSegs;
    tailCurve.getPoint(f, tp);
    tailCurve.getTangent(f, tt);
    tt.y = 0;
    tt.normalize();
    ts.set(-tt.z, 0, tt.x);
    // The ribbon is level across and subdivided so exact signed depth feathers smoothly into both banks!
    const hw = TAILRACE_HALF_WIDTH;
    const wy = getTailraceWaterY(distanceToPolyline(tp.x, tp.z, TAILRACE).t);
    const stoneOff = 0.23 + f * 0.1;
    const tailCols = 6;
    for (let j = 0; j <= tailCols; j++) {
      const u = j / tailCols;
      const across = u * 2 - 1;
      tailPos.push(tp.x + ts.x * across * hw, wy, tp.z + ts.z * across * hw);
      tailUvs.push(u, f * 3.0);
    }
    if (i < tailSegs) {
      const st = tailCols + 1;
      for (let j = 0; j < tailCols; j++) {
        const a = i * st + j;
        tailIdx.push(a, a + 1, a + st, a + 1, a + st + 1, a + st);
      }
    }
    if (i % 2 === 1 && i < tailSegs - 1) {
      for (const sSign of [-1, 1]) {
        const jitt = Math.sin(i * 4.7 + sSign * 2.1) * 0.045;
        const sx = tp.x + ts.x * sSign * (stoneOff + jitt);
        const sz = tp.z + ts.z * sSign * (stoneOff + jitt);
        dummy.position.set(sx, getTerrainHeight(sx, sz) - 0.015, sz);
        dummy.rotation.set(0.18 * sSign, i * 1.37 + sSign * 2.1, 0.15);
        const scR = 0.72 + ((i * 7 + (sSign > 0 ? 3 : 0)) % 5) * 0.16;
        dummy.scale.set(scR * 1.05, scR * 0.62, scR * 0.92);
        dummy.updateMatrix();
        tailStoneMats.push(dummy.matrix.clone());
      }
    }
  }
  const tailGeo = track(new THREE.BufferGeometry());
  tailGeo.setAttribute('position', new THREE.Float32BufferAttribute(tailPos, 3));
  tailGeo.setAttribute('uv', new THREE.Float32BufferAttribute(tailUvs, 2));
  tailGeo.setIndex(tailIdx);
  tailGeo.computeVertexNormals();
  // The stream goes calm before the mouth: foam that reached the join would be cut by the river's edge.
  // (uv.y runs 0..3 along the strip.)
  addWaterAttributes(tailGeo, {
    turb: (along) => 0.34 * (1 - smoothstep(0.6, 0.85, along / 3)),
    depth: 0.2,
    width: TAILRACE_HALF_WIDTH * 2,
    length: tailCurve.getLength() / 3,
  });
  // Exact signed depth above channel bed so the tailrace feathers softly into its mossy pebble banks
  // and blends seamlessly into the main river without a sharp confluence cut!
  {
    const tPosAttr = tailGeo.attributes.position;
    const tUvAttr = tailGeo.attributes.uv;
    const tDepthAttr = tailGeo.attributes.aDepth as THREE.BufferAttribute;
    for (let k = 0; k < tPosAttr.count; k++) {
      const tx = tPosAttr.getX(k);
      const ty = tPosAttr.getY(k);
      const tz = tPosAttr.getZ(k);
      const along = tUvAttr.getY(k) / 3.0;
      const bed = getTerrainHeight(tx, tz);
      const dRaw = Math.max(-0.18, ty - bed);
      const mouthFade = 1.0 - smoothstep(0.86, 1.0, along);
      tDepthAttr.setX(k, dRaw > 0 ? dRaw * mouthFade : dRaw);
    }
    tDepthAttr.needsUpdate = true;
  }
  const tailMesh = new THREE.Mesh(tailGeo, millWaterMat);
  tailMesh.name = 'millTailraceStream';
  tailMesh.receiveShadow = true;
  tailMesh.renderOrder = 0;
  scene.add(tailMesh);

  // Natural mossy stream granite pebbles lining the mill tailrace (NEVER brick masonry!)
  const tailStonesInst = new THREE.InstancedMesh(tailStoneGeo, trimStoneMat, tailStoneMats.length);
  tailStonesInst.name = 'millTailraceRocks';
  tailStonesInst.castShadow = false;
  tailStonesInst.receiveShadow = true;
  tailStoneMats.forEach((m, idx) => tailStonesInst.setMatrixAt(idx, m));
  tailStonesInst.instanceMatrix.needsUpdate = true;
  scene.add(tailStonesInst);

  // Animated waterwheel splash mist & droplets bursting off the spinning paddles!
  const wheelWorldPos = new THREE.Vector3(flumeX, 0.22, 0.28).applyMatrix4(mill.matrixWorld);
  const splashCount = 18;
  const splashPos = new Float32Array(splashCount * 3);
  const splashSize = new Float32Array(splashCount);
  const splashAlpha = new Float32Array(splashCount);
  const splashGeo = track(new THREE.BufferGeometry());
  const splashPosAttr = new THREE.BufferAttribute(splashPos, 3);
  const splashSizeAttr = new THREE.BufferAttribute(splashSize, 1);
  const splashAlphaAttr = new THREE.BufferAttribute(splashAlpha, 1);
  splashGeo.setAttribute('position', splashPosAttr);
  splashGeo.setAttribute('aSize', splashSizeAttr);
  splashGeo.setAttribute('aAlpha', splashAlphaAttr);
  const splashMat = track(new THREE.ShaderMaterial({
    uniforms: { uMap: { value: textures.smokeSprite } },
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      attribute float aSize;
      attribute float aAlpha;
      varying float vAlpha;
      void main() {
        vAlpha = aAlpha;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = aSize * (920.0 / max(1.0, -mv.z));
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      varying float vAlpha;
      void main() {
        vec4 t = texture2D(uMap, gl_PointCoord);
        float a = t.a * vAlpha;
        if (a < 0.02) discard;
        gl_FragColor = vec4(mix(vec3(0.84, 0.94, 0.96), vec3(1.0), t.a), a);
      }
    `,
  }));
  const splashPoints = new THREE.Points(splashGeo, splashMat);
  splashPoints.name = 'millwheelSplash';
  splashPoints.renderOrder = 5;
  scene.add(splashPoints);

  function updateMillSplash(time: number) {
    for (let i = 0; i < splashCount; i++) {
      const ph = (time * 1.15 + i / splashCount) % 1.0;
      const spread = ((i * 7) % 11) / 11 - 0.5;
      splashPos[i * 3] = wheelWorldPos.x + spread * 0.20 + ph * 0.24;
      splashPos[i * 3 + 1] = wheelWorldPos.y + 0.11 * Math.sin(ph * Math.PI) - ph * 0.09;
      splashPos[i * 3 + 2] = wheelWorldPos.z + ph * 0.28 + spread * 0.14;
      splashSize[i] = 0.09 + ph * 0.13;
      splashAlpha[i] = Math.sin(ph * Math.PI) * 0.42;
    }
    splashPosAttr.needsUpdate = true;
    splashSizeAttr.needsUpdate = true;
    splashAlphaAttr.needsUpdate = true;
  }
  updateMillSplash(0);

  // True bulged coopered wooden barrels (LatheGeometry curved stave belly + recessed top lid + 3 forged iron hoops!)
  const barrelProfile = [
    new THREE.Vector2(0.001, -0.115),
    new THREE.Vector2(0.082, -0.115),
    new THREE.Vector2(0.098, -0.065),
    new THREE.Vector2(0.106, 0.0),
    new THREE.Vector2(0.098, 0.065),
    new THREE.Vector2(0.084, 0.115),
    new THREE.Vector2(0.075, 0.115),
    new THREE.Vector2(0.075, 0.098),
    new THREE.Vector2(0.001, 0.098),
  ];
  const barrelGeo = track(new THREE.LatheGeometry(barrelProfile, 16));
  const hoopGeo = track(new THREE.TorusGeometry(1.0, 0.048, 6, 18));
  hoopGeo.rotateX(Math.PI / 2);

  const barrelSpots: Array<[number, number]> = [
    [-2.45, -0.05],
    [-2.3, -0.16],
    [-1.25, 0.32],
    [-3.3, 2.75],
  ];
  const barrelInst = new THREE.InstancedMesh(barrelGeo, woodMat, barrelSpots.length);
  barrelInst.name = 'cooperedBarrels';
  barrelInst.castShadow = true;
  barrelInst.receiveShadow = true;
  const hoopMatrices: THREE.Matrix4[] = [];
  barrelSpots.forEach(([bx, bz], i) => {
    const by = getTerrainHeight(bx, bz) + 0.11;
    dummy.position.set(bx, by, bz);
    dummy.rotation.set(0, i * 1.1, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    barrelInst.setMatrixAt(i, dummy.matrix);
    // 3 forged dark iron hoops hugging each barrel's curved stave profile!
    for (const [hy, hr] of [[-0.082, 0.093], [0.0, 0.106], [0.082, 0.093]]) {
      dummy.position.set(bx, by + hy, bz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(hr, 0.095, hr);
      dummy.updateMatrix();
      hoopMatrices.push(dummy.matrix.clone());
    }
  });
  barrelInst.instanceMatrix.needsUpdate = true;
  const hoopInst = new THREE.InstancedMesh(hoopGeo, ironMat, hoopMatrices.length);
  hoopInst.name = 'barrelIronHoops';
  hoopMatrices.forEach((m, i) => hoopInst.setMatrixAt(i, m));
  hoopInst.instanceMatrix.needsUpdate = true;
  scene.add(barrelInst, hoopInst);

  // Village courtyard detail: scattered weathered stepping flagstones + split firewood stack (breaks up flat dirt yard!)
  const yardRng = mulberry32(3319);
  const flagstoneGeo = track(createFracturedRockGeo(0.14, 3321, 2, 0.24));
  const flagstonePts: Array<[number, number, number]> = [];
  for (let i = 0; i < 28; i++) {
    const fx = -2.9 + yardRng() * 2.75;
    const fz = -0.1 + yardRng() * 1.9;
    if (Math.hypot(fx + 2.6, fz - 0.3) < 0.35) continue; // keep rocking chair area clear
    flagstonePts.push([fx, fz, 0.55 + yardRng() * 0.65]);
  }
  const flagInst = new THREE.InstancedMesh(flagstoneGeo, trimStoneMat, flagstonePts.length);
  flagInst.name = 'villageYardFlagstones';
  flagInst.receiveShadow = true;
  flagstonePts.forEach(([fx, fz, sc], i) => {
    dummy.position.set(fx, getTerrainHeight(fx, fz) + 0.012, fz);
    dummy.rotation.set((yardRng() - 0.5) * 0.08, yardRng() * Math.PI * 2, (yardRng() - 0.5) * 0.08);
    dummy.scale.set(sc * 1.15, sc * 0.65, sc * 0.92);
    dummy.updateMatrix();
    flagInst.setMatrixAt(i, dummy.matrix);
  });
  flagInst.instanceMatrix.needsUpdate = true;
  scene.add(flagInst);

  // Neat stacked split firewood logs tucked beside the front cottage wall!
  const logGeo = track(new THREE.CylinderGeometry(0.026, 0.028, 0.24, 7));
  logGeo.rotateZ(Math.PI / 2);
  const logCount = 12;
  const logInst = new THREE.InstancedMesh(logGeo, woodMat, logCount);
  logInst.name = 'firewoodStack';
  logInst.castShadow = false;
  const lwX = -3.62, lwZ = 1.55;
  const lwY = getTerrainHeight(lwX, lwZ) + 0.025;
  let li = 0;
  for (let row = 0; row < 3 && li < logCount; row++) {
    const nInRow = 5 - row;
    for (let k = 0; k < nInRow && li < logCount; k++) {
      dummy.position.set(lwX + (k - (nInRow - 1) * 0.5) * 0.052, lwY + row * 0.044, lwZ);
      dummy.rotation.set(0, 0.45 + (yardRng() - 0.5) * 0.06, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      logInst.setMatrixAt(li++, dummy.matrix);
    }
  }
  logInst.instanceMatrix.needsUpdate = true;
  scene.add(logInst);

  // Subtle warm village window glow (cozy accent, no orange wash across the courtyard!)
  const villageGlow = new THREE.PointLight(0xffa442, 0.28, 2.8, 2);
  villageGlow.position.set(-2.5, 1.5, 0.4);
  scene.add(villageGlow);

  // =========================================================================
  // 4. CONTINUOUS SCULPTED 3D STONE-ARCH BRIDGE (watertight displaced masonry — ZERO brick gaps or black voids!)
  // =========================================================================
  const bridge = new THREE.Group();
  bridge.name = 'bridge';
  const brX = LAYOUT.bridge.x, brZ = LAYOUT.bridge.z;
  const brBaseY = LAYOUT.bridge.baseY;
  bridge.position.set(brX, brBaseY, brZ);
  bridge.rotation.y = LAYOUT.bridge.rotY;

  const span = 3.74;
  const halfSpan = span * 0.5;
  const archW = 1.08;
  const archRise = 0.58;
  const deckBase = 0.22;
  const deckAt = (u: number) => deckBase + Math.pow(Math.sin(u * Math.PI), 1.05) * archRise;
  const archInnerW = 1.24;
  const soffitAt = (u: number) => -0.26 + Math.pow(Math.sin(u * Math.PI), 0.82) * (archRise + 0.24);
  const paraTopAt = (u: number) => {
    const endFlare = Math.pow(Math.abs(u - 0.5) * 2, 4.2) * 0.14;
    return deckAt(u) + 0.27 + endFlare;
  };

  const bridgeGeo = track(createSculptedArchBridgeGeometry({
    span,
    width: archW,
    archInnerW,
    deckAt,
    soffitAt,
    paraTopAt,
  }));
  const bridgeMesh = new THREE.Mesh(bridgeGeo, sculptedMasonryMat);
  bridgeMesh.name = 'sculptedArchBridge';
  bridgeMesh.castShadow = true;
  bridgeMesh.receiveShadow = true;
  bridge.add(bridgeMesh);

  // 4 sculpted flared stone abutment corner piers framing both bridge entrances!
  const pierGeo = track(createSculptedMasonryBox(0.24, 0.72, 0.24, {
    courseH: 0.082,
    stoneW: 0.13,
    relief: 0.018,
    mossTop: 0.65,
    seed: 517,
    stepDens: 0.036,
  }));
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const pier = new THREE.Mesh(pierGeo, sculptedMasonryMat);
      pier.position.set(sx * (halfSpan + 0.04), 0.30, sz * (archW * 0.5 - 0.075));
      pier.castShadow = true;
      pier.receiveShadow = true;
      bridge.add(pier);
    }
  }

  // Dense fine clinging moss flecks draping across bridge parapet crests & spandrel flanks (matching bridge reference!)
  const brRng = mulberry32(4412);
  const brMossGeo = track(createCrossedLeafGeo(0.11));
  const brMossMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.leafCluster,
    alphaTest: 0.32,
    alphaToCoverage: true,
    side: THREE.FrontSide,
    roughness: 0.94,
  }));
  const brMossPts: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  for (let i = 0; i < 240; i++) {
    const u = brRng();
    const x = -halfSpan + u * span;
    const onFront = brRng() > 0.34;
    const zBase = onFront ? (archW * 0.5 + 0.006) : (-archW * 0.5 - 0.006);
    const onCrest = brRng() > 0.45;
    const yBase = onCrest
      ? (paraTopAt(u) + 0.018)
      : (paraTopAt(u) - 0.05 - brRng() * (Math.abs(u - 0.5) > 0.22 ? 0.48 : 0.24));
    const sc = 0.45 + brRng() * 0.58;
    dummy.position.set(x, yBase, zBase + (onCrest ? (onFront ? -0.08 : 0.08) : 0) + (brRng() - 0.5) * 0.06);
    dummy.rotation.set((brRng() - 0.5) * 0.5, brRng() * Math.PI * 2, (brRng() - 0.5) * 0.5);
    dummy.scale.set(sc, sc * 0.58, sc);
    dummy.updateMatrix();
    brMossPts.push({
      mat: dummy.matrix.clone(),
      col: new THREE.Color().setHSL(0.21 + brRng() * 0.05, 0.44 + brRng() * 0.18, onCrest ? (0.22 + brRng() * 0.15) : (0.14 + brRng() * 0.14)),
    });
  }
  const brMossInst = new THREE.InstancedMesh(brMossGeo, brMossMat, brMossPts.length);
  brMossInst.name = 'bridgeMoss';
  brMossInst.receiveShadow = true;
  brMossPts.forEach((mp, i) => {
    brMossInst.setMatrixAt(i, mp.mat);
    brMossInst.setColorAt(i, mp.col);
  });
  brMossInst.instanceMatrix.needsUpdate = true;
  if (brMossInst.instanceColor) brMossInst.instanceColor.needsUpdate = true;
  bridge.add(brMossInst);

  scene.add(bridge);

  // =========================================================================
  // 5. CONTINUOUS SCULPTED 3D STONE RUINED CASTLE + OPEN COBBLED COURTYARD + MOSSY CRAG
  // =========================================================================
  // Watertight displaced stone masonry walls, hollow arched gateway, open sky-lit mossy flagstone keep
  // & courtyard floors with fallen stone rubble (ZERO brown filler boxes, ZERO brick gaps!)
  const castle = new THREE.Group();
  castle.name = 'castle';
  const cX = LAYOUT.castle.x, cZ = LAYOUT.castle.z;
  const cBaseY = LAYOUT.castle.baseY;
  castle.position.set(cX, cBaseY, cZ);
  castle.rotation.y = LAYOUT.castle.rotY;
  castle.scale.setScalar(LAYOUT.castle.scale);

  const cRng = mulberry32(9317);
  let wallSeed = 800;
  const addSculptedWall = (
    cx: number, cy: number, cz: number,
    w: number, h: number, d: number,
    opts: { ruinTop?: boolean; courseH?: number; mossTop?: number; relief?: number } = {}
  ) => {
    const geo = track(createSculptedMasonryBox(w, h, d, {
      courseH: opts.courseH ?? 0.095,
      stoneW: 0.165,
      relief: opts.relief ?? 0.022,
      ruinTop: opts.ruinTop ?? false,
      mossTop: opts.mossTop ?? 0.50,
      seed: wallSeed++,
      stepDens: 0.044,
    }));
    const mesh = new THREE.Mesh(geo, sculptedMasonryMat);
    mesh.position.set(cx, cy, cz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    castle.add(mesh);
    return mesh;
  };

  // Sculpted weathered stone foundation plinth + open courtyard floor (flush with front gate wall, no sticking-out porch slab!)
  addSculptedWall(0.0, -0.34, -0.02, 2.24, 0.72, 1.88, { courseH: 0.085, mossTop: 0.58, relief: 0.016 });

  // === 1. TALL CENTRAL SQUARE KEEP TOWER (TRUE HOLLOW ARCHED WINDOWS + OVERHANGING CORNICE + STEPPED MERLONS!) ===
  const keepX = 0.04, keepZ = -0.38;
  const keepW = 1.14, keepH = 2.16, keepD = 1.08;
  const kt = 0.22;
  // Front keep wall: hollow arched courtyard doorway + REAL HOLLOW ARCHED LANCET WINDOW cut right through the 22cm stone!
  const keepFrontGeo = track(createSculptedArchWall(
    keepW, keepH, kt, 0.20, 0.44, 831, undefined,
    [{ x: -0.16, y: 1.54, w: 0.145, h: 0.29 }]
  ));
  const keepFrontMesh = new THREE.Mesh(keepFrontGeo, sculptedMasonryMat);
  keepFrontMesh.position.set(keepX, 0.0, keepZ + keepD * 0.5 - kt * 0.5);
  keepFrontMesh.castShadow = true;
  keepFrontMesh.receiveShadow = true;
  castle.add(keepFrontMesh);
  // Right keep wall: REAL HOLLOW ARCHED LANCET WINDOW so golden sunlight pours INSIDE the upper keep chamber!
  const keepRightGeo = track(createSculptedArchWall(
    keepD - kt * 1.9, keepH, kt, 0, 0, 837, undefined,
    [{ x: -0.06, y: 1.54, w: 0.14, h: 0.28 }]
  ));
  keepRightGeo.rotateY(Math.PI / 2);
  const keepRightMesh = new THREE.Mesh(keepRightGeo, sculptedMasonryMat);
  keepRightMesh.position.set(keepX + keepW * 0.5 - kt * 0.5, 0.0, keepZ);
  keepRightMesh.castShadow = true;
  keepRightMesh.receiveShadow = true;
  castle.add(keepRightMesh);
  // Rear & left keep walls (full height, forming a hollow sunlit upper chamber behind the lancet windows!)
  addSculptedWall(keepX, keepH * 0.5, keepZ - keepD * 0.5 + kt * 0.5, keepW, keepH, kt, { courseH: 0.072, mossTop: 0.42, relief: 0.016 });
  addSculptedWall(keepX - keepW * 0.5 + kt * 0.5, keepH * 0.5, keepZ, kt, keepH, keepD - kt * 1.9, { courseH: 0.072, mossTop: 0.42, relief: 0.016 });
  // Interior stone floor inside upper keep chamber (y = 1.24) so light entering through the right window bounces warmly inside!
  addSculptedWall(keepX, 1.20, keepZ, keepW - kt * 1.92, 0.10, keepD - kt * 1.92, { courseH: 0.072, mossTop: 0.0, relief: 0.010 });

  // Recessed paved flat stone keep roof terrace (matching reference where flat stone roof sits just inside battlements!)
  addSculptedWall(keepX, keepH - 0.14, keepZ, keepW - kt * 1.82, 0.16, keepD - kt * 1.82, { courseH: 0.072, mossTop: 0.18, relief: 0.012 });
  // Dark shadowed lower keep chamber ONLY behind the lower arched doorway (leaves upper window chamber 100% hollow & sunlit!)
  const keepInteriorDark = new THREE.Mesh(
    track(new THREE.BoxGeometry(keepW - kt * 2.08, 0.82, keepD - kt * 2.08)),
    darkRecessMat
  );
  keepInteriorDark.position.set(keepX, 0.41, keepZ - 0.04);
  castle.add(keepInteriorDark);

  // === CONTINUOUS OVERHANGING STONE PARAPET CORNICE BELT (matches reference keep overhang casting deep shadow band!) ===
  const ov = 0.068; // parapet steps outward 6.8cm past the lower keep shaft on all 4 sides!
  const beltH = 0.16;
  const beltY = keepH - beltH * 0.5 + 0.02;
  const beltT = kt + ov;
  addSculptedWall(keepX, beltY, keepZ + keepD * 0.5 + ov - beltT * 0.5, keepW + ov * 2, beltH, beltT, { courseH: 0.064, mossTop: 0.22, relief: 0.016 });
  addSculptedWall(keepX, beltY, keepZ - keepD * 0.5 - ov + beltT * 0.5, keepW + ov * 2, beltH, beltT, { courseH: 0.064, mossTop: 0.22, relief: 0.016 });
  addSculptedWall(keepX - keepW * 0.5 - ov + beltT * 0.5, beltY, keepZ, beltT, beltH, keepD - kt * 1.7, { courseH: 0.064, mossTop: 0.22, relief: 0.016 });
  addSculptedWall(keepX + keepW * 0.5 + ov - beltT * 0.5, beltY, keepZ, beltT, beltH, keepD - kt * 1.7, { courseH: 0.064, mossTop: 0.22, relief: 0.016 });

  // Warm weathered limestone trim material for coping stones, quoins & sills (warm limestone, NEVER smooth green jade!)
  const copingStoneMat = applyTriplanarPBR(
    track(new THREE.MeshStandardMaterial({
      color: 0xe6dfd0,
      roughness: 0.86,
      metalness: 0.02,
      envMapIntensity: 0.34,
    })),
    { procMode: 'rock', scale: 3.1, bumpStrength: 1.05, topMoss: 0.14, mossSlope: 0.78, microGrain: 0.44, mossColor: [0.16, 0.23, 0.05] }
  );
  // 3 distinct sculpted 3D chiseled, beveled & physically cracked stone block templates (ZERO razor-sharp 90° cubes!)
  const stoneBlockA = track(createChiseledStoneBlockGeo({ bevel: 0.18, crack: false, chipCorner: 0, seed: 501 }));
  const stoneBlockB = track(createChiseledStoneBlockGeo({ bevel: 0.20, crack: true,  chipCorner: 1, seed: 617 }));
  const stoneBlockC = track(createChiseledStoneBlockGeo({ bevel: 0.22, crack: true,  chipCorner: 3, seed: 733 }));
  const stoneBlockPool = [stoneBlockA, stoneBlockB, stoneBlockC];
  let copingSeed = 613;
  const addCopingCap = (cx: number, cy: number, cz: number, w: number, h: number, d: number, tiltX = 0, tiltZ = 0) => {
    const s = copingSeed++;
    const capGeo = track(createChiseledStoneBlockGeo({
      w, h, d,
      bevel: 0.22,
      crack: s % 2 === 0,
      chipCorner: s % 3 === 0 ? ((s % 4) + 1) : 0,
      seed: s,
    }));
    const cap = new THREE.Mesh(capGeo, copingStoneMat);
    cap.position.set(cx, cy, cz);
    cap.rotation.set(tiltX, 0, tiltZ);
    cap.castShadow = true;
    cap.receiveShadow = true;
    castle.add(cap);
  };

  // === STEPPED L-SHAPED MEDIEVAL KEEP BATTLEMENTS (aligned flush with overhanging parapet belt, matching reference!) ===
  // Uses rough sculpted weathered stone courses (NO flat smooth green lids!), with corner merlons stepping down cleanly!
  const pX = keepW * 0.5 + ov - 0.13;
  const pZ = keepD * 0.5 + ov - 0.13;
  const keepMerlons: Array<[number, number, number, number, number, boolean]> = [
    // Front-left corner (stepped high outer tooth + lower inner shoulder)
    [-pX,        0.30,  pZ,        0.26, 0.24, false],
    [-pX + 0.18, 0.17,  pZ,        0.18, 0.22, false],
    // Front-right L-corner merlon (prominent stepped twin corner matching reference!)
    [ pX,        0.34,  pZ,        0.27, 0.25, false],
    [ pX - 0.18, 0.20,  pZ,        0.18, 0.23, false],
    [ pX,        0.22,  pZ - 0.18, 0.23, 0.18, false],
    // Back-left crumbled high corner + decaying inner tail (draped in ivy!)
    [-pX,        0.38, -pZ,        0.28, 0.25, false],
    [-pX + 0.20, 0.22, -pZ,        0.20, 0.22, false],
    // Back-center merlon
    [ 0.04,      0.24, -pZ,        0.25, 0.22, false],
    // Back-right tall corner merlon + stepped inner wing
    [ pX,        0.36, -pZ,        0.28, 0.25, false],
    [ pX,        0.20, -pZ + 0.20, 0.24, 0.18, false],
    // Mid-left & mid-right parapet teeth
    [-pX,        0.24,  0.02,      0.23, 0.24, false],
    [ pX,        0.22,  0.02,      0.23, 0.22, false],
  ];
  for (const [mx, mh, mz, mw, md] of keepMerlons) {
    addSculptedWall(keepX + mx, keepH + mh * 0.5, keepZ + mz, mw, mh, md, { courseH: 0.062, ruinTop: true, mossTop: 0.22, relief: 0.015 });
  }
  // Subtle weathered coping capstones seated cleanly above the 2 intact back merlon crowns (zero top-face overlap!)
  addCopingCap(keepX + pX,   keepH + 0.378, keepZ - pZ, 0.29, 0.036, 0.26, -0.02, 0.02);
  addCopingCap(keepX + 0.04, keepH + 0.258, keepZ - pZ, 0.26, 0.034, 0.23,  0.02, -0.02);

  // Subtle weathered keep rooftop details (aged dark stairwell hatch, subtle corner rubble & parapet moss -> authentic ruined look!)
  const roofY = keepH - 0.06;
  const hatchX = keepX - 0.16, hatchZ = keepZ - 0.14;
  const curbH = 0.056;
  const curbMesh = new THREE.Mesh(stoneBlockB, copingStoneMat);
  curbMesh.position.set(hatchX, roofY + curbH * 0.5 - 0.012, hatchZ);
  curbMesh.scale.set(0.28, curbH, 0.24);
  curbMesh.castShadow = true;
  curbMesh.receiveShadow = true;
  castle.add(curbMesh);
  const darkAgedWoodMat = track(new THREE.MeshStandardMaterial({
    map: textures.beamWoodColor,
    bumpMap: textures.beamWoodBump,
    bumpScale: 0.07,
    color: 0x5c5346,
    roughness: 0.92,
  }));
  const curbTopY = roofY + curbH - 0.012;
  for (let p = 0; p < 4; p++) {
    const plank = new THREE.Mesh(track(new THREE.BoxGeometry(0.245, 0.022, 0.046)), darkAgedWoodMat);
    plank.position.set(hatchX, curbTopY + 0.007, hatchZ + (p - 1.5) * 0.050);
    plank.castShadow = true;
    plank.receiveShadow = true;
    castle.add(plank);
  }
  for (const bx of [-0.082, 0.082]) {
    const strap = new THREE.Mesh(track(new THREE.BoxGeometry(0.016, 0.012, 0.20)), ironMat);
    strap.position.set(hatchX + bx, curbTopY + 0.018, hatchZ);
    castle.add(strap);
  }
  const hatchRing = new THREE.Mesh(track(new THREE.TorusGeometry(0.018, 0.004, 6, 12)), ironMat);
  hatchRing.rotation.x = Math.PI / 2;
  hatchRing.position.set(hatchX, curbTopY + 0.022, hatchZ + 0.065);
  castle.add(hatchRing);

  // Subtle wrought-iron signal brazier (dark charred wood + faint deep coal ash, tucked unobtrusively on roof!)
  const brazX = keepX + 0.18, brazZ = keepZ + 0.12;
  for (let leg = 0; leg < 3; leg++) {
    const a = (leg / 3) * Math.PI * 2 + 0.4;
    const legMesh = new THREE.Mesh(track(new THREE.CylinderGeometry(0.006, 0.008, 0.135, 6)), ironMat);
    legMesh.position.set(brazX + Math.cos(a) * 0.036, roofY + 0.056, brazZ + Math.sin(a) * 0.036);
    legMesh.rotation.set(Math.sin(a) * 0.26, 0, -Math.cos(a) * 0.26);
    legMesh.castShadow = true;
    castle.add(legMesh);
  }
  const bowlMesh = new THREE.Mesh(track(new THREE.CylinderGeometry(0.076, 0.048, 0.062, 8)), ironMat);
  bowlMesh.position.set(brazX, roofY + 0.122, brazZ);
  bowlMesh.castShadow = true;
  bowlMesh.receiveShadow = true;
  castle.add(bowlMesh);
  const rimRing = new THREE.Mesh(track(new THREE.TorusGeometry(0.077, 0.007, 6, 14)), ironMat);
  rimRing.rotation.x = Math.PI / 2;
  rimRing.position.set(brazX, roofY + 0.152, brazZ);
  castle.add(rimRing);
  const ashMound = new THREE.Mesh(track(new THREE.DodecahedronGeometry(0.052, 1)), darkRecessMat);
  ashMound.scale.set(1.0, 0.42, 1.0);
  ashMound.position.set(brazX, roofY + 0.136, brazZ);
  castle.add(ashMound);
  for (let lg = 0; lg < 3; lg++) {
    const a = lg * 1.05 + 0.3;
    const billet = new THREE.Mesh(track(new THREE.CylinderGeometry(0.009, 0.011, 0.105, 6)), darkAgedWoodMat);
    billet.position.set(brazX + Math.cos(a) * 0.014, roofY + 0.150, brazZ + Math.sin(a) * 0.014);
    billet.rotation.set(0.36 * Math.cos(a), a, Math.PI / 2 + 0.25 * Math.sin(a));
    castle.add(billet);
  }

  // Carved limestone rainwater drainage spouts projecting under the overhanging parapet cornice!
  const scuppers: Array<[number, number, number, number]> = [
    [keepX - 0.24, keepH - 0.13, keepZ + keepD * 0.5 + ov + 0.03, 0],
    [keepX + 0.24, keepH - 0.13, keepZ + keepD * 0.5 + ov + 0.03, 0],
    [keepX + keepW * 0.5 + ov + 0.03, keepH - 0.13, keepZ - 0.18, Math.PI / 2],
    [keepX - keepW * 0.5 - ov - 0.03, keepH - 0.13, keepZ + 0.16, -Math.PI / 2],
  ];
  scuppers.forEach(([sx, sy, sz, sRot], si) => {
    const spout = new THREE.Mesh(stoneBlockPool[si % 3], copingStoneMat);
    spout.position.set(sx, sy, sz);
    spout.scale.set(0.058, 0.044, 0.11);
    spout.rotation.y = sRot;
    spout.castShadow = true;
    spout.receiveShadow = true;
    castle.add(spout);
  });

  // Fallen weathered masonry rubble chunks resting in the shadowed keep roof corners!
  const roofRubbleGeo = track(createFracturedRockGeo(0.048, 977, 2, 0.62));
  const roofRubbleSpots: Array<[number, number, number, number]> = [
    [keepX + 0.24, roofY + 0.016, keepZ - 0.24, 1.05],
    [keepX + 0.16, roofY + 0.014, keepZ - 0.28, 0.78],
    [keepX - 0.04, roofY + 0.014, keepZ + 0.25, 0.86],
    [keepX - 0.26, roofY + 0.016, keepZ - 0.25, 0.92],
  ];
  for (const [rx, ry, rz, sc] of roofRubbleSpots) {
    const chunk = new THREE.Mesh(roofRubbleGeo, copingStoneMat);
    chunk.position.set(rx, ry, rz);
    chunk.rotation.set(cRng() * 2, cRng() * 6, cRng() * 2);
    chunk.scale.set(sc * 1.15, sc * 0.72, sc);
    chunk.castShadow = true;
    chunk.receiveShadow = true;
    castle.add(chunk);
  }

  // Velvety parapet-corner moss clusters rooted organically along damp inner stone crevices!
  const roofMossPts: Array<[number, number, number, number]> = [
    [keepX + 0.28, roofY + 0.012, keepZ - 0.28, 1.05],
    [keepX + 0.22, roofY + 0.012, keepZ - 0.30, 0.85],
    [keepX - 0.30, roofY + 0.012, keepZ - 0.26, 1.00],
    [keepX - 0.28, roofY + 0.012, keepZ + 0.26, 0.92],
    [keepX - 0.06, roofY + 0.012, keepZ + 0.27, 0.78],
  ];
  const roofMossInst = new THREE.InstancedMesh(roofFlockGeo, roofFlockMat, roofMossPts.length);
  roofMossInst.name = 'castleRoofMoss';
  roofMossInst.receiveShadow = true;
  roofMossPts.forEach(([mx, my, mz, sc], i) => {
    dummy.position.set(mx, my, mz);
    dummy.rotation.set((cRng() - 0.5) * 0.2, cRng() * Math.PI * 2, (cRng() - 0.5) * 0.2);
    dummy.scale.set(sc * 1.1, sc * 0.55, sc * 1.1);
    dummy.updateMatrix();
    roofMossInst.setMatrixAt(i, dummy.matrix);
    roofMossInst.setColorAt(i, new THREE.Color().setHSL(0.215 + cRng() * 0.04, 0.46, 0.14 + cRng() * 0.08));
  });
  roofMossInst.instanceMatrix.needsUpdate = true;
  if (roofMossInst.instanceColor) roofMossInst.instanceColor.needsUpdate = true;
  castle.add(roofMossInst);

  // === 2. OUTER RUINED CURTAIN WALLS & VISIBLE INNER STONE STAIRCASE ===
  addSculptedWall(-0.96, 0.62, 0.06, 0.28, 1.28, 1.48, { courseH: 0.072, mossTop: 0.52, relief: 0.014 });
  addSculptedWall(-0.96, 1.38, -0.48, 0.28, 0.34, 0.36, { courseH: 0.068, ruinTop: false, mossTop: 0.50, relief: 0.012 });
  addCopingCap(-0.96, 1.56, -0.48, 0.31, 0.042, 0.39, 0.015, -0.02);
  addSculptedWall(-0.96, 1.32, -0.06, 0.26, 0.20, 0.26, { courseH: 0.068, ruinTop: true, mossTop: 0.55, relief: 0.012 });
  addSculptedWall(-0.96, 1.18, 0.46, 0.28, 0.24, 0.30, { courseH: 0.068, ruinTop: false, mossTop: 0.50, relief: 0.012 });
  addCopingCap(-0.96, 1.31, 0.46, 0.31, 0.040, 0.33, -0.02, 0.015);
  // Upper stone wall-walk landing behind left curtain parapet
  addSculptedWall(-0.68, 0.58, -0.42, 0.34, 0.96, 0.44, { courseH: 0.072, mossTop: 0.46, relief: 0.012 });

  // Visible flight of 7 stone courtyard stairs climbing up along the left curtain wall toward the keep! (Exact reference feature!)
  const innerStairGeo = track(createSculptedMasonryBox(0.36, 0.11, 0.18, { courseH: 0.07, stoneW: 0.12, relief: 0.010, mossTop: 0.36, seed: 941 }));
  for (let st = 0; st < 7; st++) {
    const stair = new THREE.Mesh(innerStairGeo, sculptedMasonryMat);
    stair.position.set(-0.66, 0.14 + st * 0.125, 0.42 - st * 0.125);
    stair.castShadow = true;
    stair.receiveShadow = true;
    castle.add(stair);
  }

  // Front curtain wall with REAL HOLLOW ARCHED STONE GATEWAY & JAGGED STEPPED MEDIEVAL RUIN BREACH!
  // Crumbles organically from tall corner bastions down into a jagged stepped V-breach right above the arched gateway!
  const frontRuinProfile: ReadonlyArray<[number, number]> = [
    [ 0.89, 1.38],
    [ 0.72, 1.38],
    [ 0.69, 1.24],
    [ 0.54, 1.21],
    [ 0.50, 1.06],
    [ 0.36, 1.04],
    [ 0.31, 0.89],
    [ 0.17, 0.85],
    [ 0.12, 0.78],
    [-0.10, 0.77], // lowest crumbled breach notch directly above the gateway keystone!
    [-0.16, 0.86],
    [-0.30, 0.89],
    [-0.36, 1.01],
    [-0.54, 1.03],
    [-0.60, 1.14],
    [-0.76, 1.16],
    [-0.81, 1.25],
    [-0.89, 1.25],
  ];
  const frontGateGeo = track(createSculptedArchWall(1.78, 1.38, 0.30, 0.22, 0.42, 881, frontRuinProfile));
  const frontGateMesh = new THREE.Mesh(frontGateGeo, sculptedMasonryMat);
  frontGateMesh.name = 'castleArchedGatewayWall';
  frontGateMesh.position.set(-0.08, 0.0, 0.78);
  frontGateMesh.castShadow = true;
  frontGateMesh.receiveShadow = true;
  castle.add(frontGateMesh);

  // Partial broken limestone coping caps clinging to the two high ruined front bastion shoulders
  addCopingCap(-0.88, 1.26, 0.78, 0.20, 0.038, 0.32, 0.03, 0.04);
  addCopingCap(0.72, 1.39, 0.78, 0.22, 0.040, 0.32, -0.02, -0.05);

  // Radial chiseled, beveled & cracked 3D limestone arch voussoirs + proud chipped central keystone!
  const archCX = -0.08, archCY = 0.42, archCZ = 0.78;
  const voussoirCount = 9;
  for (let vi = 0; vi < voussoirCount; vi++) {
    const t = vi / (voussoirCount - 1);
    const ang = Math.PI * (0.06 + t * 0.88);
    const isKeystone = vi === 4;
    const rad = 0.258 + (isKeystone ? 0.014 : 0);
    const vW = isKeystone ? 0.076 : 0.062;
    const vH = isKeystone ? 0.106 : 0.082;
    const vD = isKeystone ? 0.352 : 0.336;
    const voussoir = new THREE.Mesh(stoneBlockPool[vi % 3], copingStoneMat);
    voussoir.position.set(
      archCX + Math.cos(ang) * rad,
      archCY + Math.sin(ang) * rad,
      archCZ
    );
    voussoir.scale.set(vW, vH, vD);
    voussoir.rotation.set((cRng() - 0.5) * 0.05, 0, ang - Math.PI * 0.5);
    voussoir.castShadow = true;
    voussoir.receiveShadow = true;
    castle.add(voussoir);
  }
  // Stacked 5-course interlocking 3D beveled stone jamb quoins flanking both sides of the arched gateway!
  for (const sSide of [-1, 1]) {
    for (let jb = 0; jb < 5; jb++) {
      const longB = jb % 2 === 0;
      const bw = longB ? 0.095 : 0.068;
      const bh = 0.082;
      const bd = 0.338 + (longB ? 0.014 : 0.0);
      const jStone = new THREE.Mesh(stoneBlockPool[(jb + (sSide > 0 ? 1 : 0)) % 3], copingStoneMat);
      jStone.position.set(archCX + sSide * (0.215 + bw * 0.45), 0.042 + jb * 0.081, archCZ);
      jStone.scale.set(bw, bh, bd);
      jStone.rotation.set(0, (cRng() - 0.5) * 0.05, (cRng() - 0.5) * 0.04);
      jStone.castShadow = true;
      jStone.receiveShadow = true;
      castle.add(jStone);
    }
  }

  // === 2B. TRUE 3D STACKED ARCHITECTURAL STONEWORK: CORNER QUOINS, CORBEL BRACKETS & RUINED BREACH TEETH! ===
  // Breaks EVERY sharp vertical 90° castle corner & flat breach edge with real protruding beveled/cracked 3D stones!
  const addCastleCornerQuoins = (
    cx: number, cz: number, yStart: number, yEnd: number,
    signX: number, signZ: number, skipProb = 0.14
  ) => {
    const stepH = 0.112;
    const rows = Math.floor((yEnd - yStart) / stepH);
    for (let r = 0; r < rows; r++) {
      if (cRng() < skipProb) continue; // occasional missing/crumbled corner stone tooth!
      const longX = r % 2 === 0;
      const qw = longX ? 0.155 : 0.095;
      const qd = longX ? 0.095 : 0.155;
      const qh = stepH * (0.90 + cRng() * 0.14);
      const outPush = 0.014 + cRng() * 0.010;
      const qMesh = new THREE.Mesh(stoneBlockPool[(r + Math.abs(Math.round(cx * 7))) % 3], copingStoneMat);
      qMesh.position.set(
        cx - signX * (qw * 0.5 - outPush),
        yStart + (r + 0.5) * stepH,
        cz - signZ * (qd * 0.5 - outPush)
      );
      qMesh.scale.set(qw, qh, qd);
      qMesh.rotation.set((cRng() - 0.5) * 0.04, (cRng() - 0.5) * 0.05, (cRng() - 0.5) * 0.04);
      qMesh.castShadow = true;
      qMesh.receiveShadow = true;
      castle.add(qMesh);
    }
  };
  // Wrap all 4 corners of the central keep tower in interlocking beveled 3D stone quoins!
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addCastleCornerQuoins(
        keepX + sx * keepW * 0.5,
        keepZ + sz * keepD * 0.5,
        0.55, keepH - 0.10, sx, sz, 0.12
      );
    }
  }
  // Wrap outer ruined curtain corners (front-left, front-right, back-left, back-right) with weathered 3D quoins!
  addCastleCornerQuoins(-1.10,  0.93, 0.04, 1.20, -1,  1, 0.18);
  addCastleCornerQuoins( 1.06,  0.93, 0.04, 1.34,  1,  1, 0.16);
  addCastleCornerQuoins(-1.10, -0.68, 0.08, 1.24, -1, -1, 0.18);
  addCastleCornerQuoins( 1.06, -0.53, 0.08, 1.18,  1, -1, 0.18);

  // Medieval 3D corbelled stone parapet brackets stepping out directly underneath the overhanging keep cornice!
  const addCorbelRow = (x0: number, z0: number, alongX: boolean, spanLen: number, count: number, outSign: number) => {
    for (let i = 0; i < count; i++) {
      const f = count > 1 ? (i / (count - 1) - 0.5) : 0;
      const corbel = new THREE.Mesh(stoneBlockPool[i % 3], copingStoneMat);
      corbel.position.set(
        alongX ? x0 + f * spanLen : x0 + outSign * 0.036,
        keepH - beltH - 0.015,
        alongX ? z0 + outSign * 0.036 : z0 + f * spanLen
      );
      corbel.scale.set(alongX ? 0.078 : 0.092, 0.072, alongX ? 0.092 : 0.078);
      corbel.castShadow = true;
      corbel.receiveShadow = true;
      castle.add(corbel);
    }
  };
  addCorbelRow(keepX, keepZ + keepD * 0.5, true,  0.76, 5,  1);
  addCorbelRow(keepX, keepZ - keepD * 0.5, true,  0.76, 5, -1);
  addCorbelRow(keepX + keepW * 0.5, keepZ, false, 0.72, 5,  1);
  addCorbelRow(keepX - keepW * 0.5, keepZ, false, 0.72, 5, -1);

  // Stacked 3D irregular beveled & cracked broken masonry teeth crowning the entire front ruined V-breach!
  // Replaces the sharp flat zigzag edge with real overlapping 3D ruined stones casting shadow crevices!
  const breachTeeth: Array<[number, number, number, number, number, number, number, number]> = [
    // [x, y, z, w, h, d, rotX, rotZ]
    [-0.70, 1.18, 0.78, 0.17, 0.082, 0.31,  0.04,  0.06],
    [-0.54, 1.07, 0.79, 0.18, 0.086, 0.30, -0.05, -0.09],
    [-0.44, 1.03, 0.77, 0.14, 0.072, 0.28,  0.06,  0.14],
    [-0.31, 0.92, 0.78, 0.16, 0.078, 0.31, -0.04, -0.11],
    [-0.19, 0.87, 0.79, 0.14, 0.068, 0.27,  0.07,  0.09],
    [-0.08, 0.80, 0.78, 0.15, 0.066, 0.29, -0.05, -0.08],
    [ 0.05, 0.82, 0.77, 0.14, 0.068, 0.26,  0.06,  0.12],
    [ 0.18, 0.89, 0.78, 0.17, 0.078, 0.31, -0.06,  0.11],
    [ 0.32, 0.99, 0.79, 0.16, 0.082, 0.29,  0.05, -0.10],
    [ 0.44, 1.09, 0.77, 0.18, 0.084, 0.31, -0.04,  0.08],
    [ 0.58, 1.24, 0.78, 0.17, 0.086, 0.32,  0.05, -0.07],
    // Secondary upper perched loose ruined blocks stacked asymmetrically on breach ledges
    [-0.64, 1.25, 0.76, 0.12, 0.064, 0.20,  0.08, -0.14],
    [ 0.50, 1.17, 0.80, 0.13, 0.066, 0.21, -0.09,  0.16],
    [ 0.23, 0.95, 0.76, 0.11, 0.058, 0.19,  0.06, -0.15],
  ];
  breachTeeth.forEach(([bx, by, bz, bw, bh, bd, rx, rz], bi) => {
    const tooth = new THREE.Mesh(stoneBlockPool[bi % 3], copingStoneMat);
    tooth.position.set(bx, by, bz);
    tooth.scale.set(bw, bh, bd);
    tooth.rotation.set(rx, (cRng() - 0.5) * 0.12, rz);
    tooth.castShadow = true;
    tooth.receiveShadow = true;
    castle.add(tooth);
  });

  // Rusted wrought-iron portcullis grate jammed crooked/half-raised in the upper ruined gateway arch!
  const portGroup = new THREE.Group();
  portGroup.position.set(archCX, 0.48, archCZ + 0.02);
  portGroup.rotation.z = -0.055; // slightly jammed/tilted from centuries of ruin!
  for (const px of [-0.15, -0.075, 0.0, 0.075, 0.15]) {
    const barH = 0.22 - Math.abs(px) * 0.25;
    const vSpike = new THREE.Mesh(track(new THREE.CylinderGeometry(0.006, 0.004, barH, 5)), ironMat);
    vSpike.position.set(px, 0.03, 0);
    portGroup.add(vSpike);
  }
  for (const py of [0.00, 0.085]) {
    const hRail = new THREE.Mesh(track(new THREE.BoxGeometry(0.38, 0.014, 0.014)), ironMat);
    hRail.position.set(0, py, 0);
    portGroup.add(hRail);
  }
  castle.add(portGroup);

  // Organic asymmetric tumbled front ruins flanking the gateway approach (beveled & cracked 3D blocks, ZERO sharp cubes!)
  const frontRubbleGeo = track(createFracturedRockGeo(0.085, 983, 2, 0.68));
  const frontFallenSlabs: Array<[number, number, number, number, number, number, number, number, number]> = [
    // Crumbled asymmetric left buttress ruin & spilled wall stones
    [-0.64, 0.14, 1.02, 0.25, 0.24, 0.20,  0.04,  0.14,  0.12], // leaning broken buttress base
    [-0.61, 0.28, 1.00, 0.18, 0.11, 0.16, -0.08, -0.18,  0.16], // upper stacked fractured buttress stone
    [-0.50, 0.04, 1.12, 0.21, 0.090, 0.15, 0.22,  0.48, -0.28], // cracked fallen lintel block left of gate
    [-0.76, 0.02, 1.18, 0.18, 0.095, 0.15, 0.28,  0.82,  0.18], // tumbled corner merlon stone
    // Asymmetric lower tumbled masonry rubble on right flank of gate
    [ 0.50, 0.06, 1.04, 0.23, 0.125, 0.17, -0.18, -0.34, 0.22], // weathered collapsed stone block
    [ 0.66, 0.03, 1.12, 0.19, 0.085, 0.15,  0.16,  0.52, -0.24], // tilted broken coping slab
    [ 0.42, 0.02, 1.16, 0.15, 0.070, 0.12, -0.24, -0.62, 0.15], // half-buried fallen stone
    // Fallen keystone rubble inside front courtyard
    [ 0.18, 0.04, 0.56, 0.21, 0.072, 0.14,  0.12, -0.35, 0.16],
  ];
  frontFallenSlabs.forEach(([fx, fy, fz, fw, fh, fd, rx, ry, rz], si) => {
    const slab = new THREE.Mesh(stoneBlockPool[(si + 1) % 3], copingStoneMat);
    slab.position.set(fx, fy, fz);
    slab.scale.set(fw, fh, fd);
    slab.rotation.set(rx, ry, rz);
    slab.castShadow = true;
    slab.receiveShadow = true;
    castle.add(slab);
  });
  const frontRubblePiles: Array<[number, number, number, number]> = [
    [-0.58, 0.05, 1.16, 1.15],
    [-0.72, 0.04, 1.06, 0.92],
    [-0.42, 0.03, 1.02, 0.75],
    [ 0.58, 0.04, 1.14, 1.08],
    [ 0.44, 0.03, 1.04, 0.82],
    [ 0.72, 0.03, 1.02, 0.95],
  ];
  for (const [rx, ry, rz, sc] of frontRubblePiles) {
    const chunk = new THREE.Mesh(frontRubbleGeo, copingStoneMat);
    chunk.position.set(rx, ry, rz);
    chunk.rotation.set(cRng() * 2, cRng() * 6, cRng() * 2);
    chunk.scale.set(sc * 1.15, sc * 0.72, sc);
    chunk.castShadow = true;
    chunk.receiveShadow = true;
    castle.add(chunk);
  }

  // Mossy tufts rooted naturally along the jagged ruined front-wall breach ledges & fallen front ruins!
  const breachMossPts: Array<[number, number, number, number]> = [
    [-0.08, 0.82, 0.78, 1.15],
    [ 0.18, 0.90, 0.79, 1.05],
    [-0.31, 0.94, 0.77, 1.10],
    [ 0.42, 1.10, 0.78, 1.00],
    [-0.56, 1.06, 0.79, 0.95],
    [-0.64, 0.28, 1.02, 1.20],
    [ 0.50, 0.13, 1.05, 1.15],
  ];
  const breachMossInst = new THREE.InstancedMesh(roofFlockGeo, roofFlockMat, breachMossPts.length);
  breachMossInst.name = 'castleFrontBreachMoss';
  breachMossInst.receiveShadow = true;
  breachMossPts.forEach(([mx, my, mz, sc], i) => {
    dummy.position.set(mx, my, mz);
    dummy.rotation.set((cRng() - 0.5) * 0.25, cRng() * Math.PI * 2, (cRng() - 0.5) * 0.25);
    dummy.scale.set(sc * 1.2, sc * 0.62, sc * 1.2);
    dummy.updateMatrix();
    breachMossInst.setMatrixAt(i, dummy.matrix);
    breachMossInst.setColorAt(i, new THREE.Color().setHSL(0.21 + cRng() * 0.04, 0.48, 0.13 + cRng() * 0.09));
  });
  breachMossInst.instanceMatrix.needsUpdate = true;
  if (breachMossInst.instanceColor) breachMossInst.instanceColor.needsUpdate = true;
  castle.add(breachMossInst);

  // Right ruined curtain wall with REAL HOLLOW ARCHED WINDOW cut through the 28cm thick stone wall!
  const rightCurtainGeo = track(createSculptedArchWall(
    1.38, 1.16, 0.28, 0, 0, 887, undefined,
    [{ x: -0.08, y: 0.72, w: 0.13, h: 0.25 }]
  ));
  rightCurtainGeo.rotateY(Math.PI / 2);
  const rightCurtainMesh = new THREE.Mesh(rightCurtainGeo, sculptedMasonryMat);
  rightCurtainMesh.position.set(0.92, -0.02, 0.16);
  rightCurtainMesh.castShadow = true;
  rightCurtainMesh.receiveShadow = true;
  castle.add(rightCurtainMesh);
  addSculptedWall(0.92, 1.28, -0.34, 0.28, 0.34, 0.38, { courseH: 0.068, ruinTop: false, mossTop: 0.42, relief: 0.014 });
  addCopingCap(0.92, 1.46, -0.34, 0.31, 0.042, 0.41, 0.01, -0.018);
  addSculptedWall(0.92, 1.22, 0.12, 0.26, 0.22, 0.28, { courseH: 0.068, ruinTop: true, mossTop: 0.48, relief: 0.014 });
  addSculptedWall(0.92, 1.28, 0.58, 0.28, 0.36, 0.34, { courseH: 0.068, ruinTop: false, mossTop: 0.42, relief: 0.014 });
  addCopingCap(0.92, 1.47, 0.58, 0.31, 0.042, 0.37, -0.015, 0.015);

  // Sculpted fallen stone rubble blocks scattered inside the open ruined courtyard!
  const rubbleGeo = track(createFracturedRockGeo(0.10, 955, 2, 0.68));
  const rubbleSpots: Array<[number, number, number, number]> = [
    [-0.36, 0.06, 0.36, 0.85],
    [0.40, 0.06, 0.38, 0.78],
    [0.14, 0.05, 0.44, 0.65],
    [-0.14, 0.05, 0.28, 0.72],
    [0.52, 0.06, 0.18, 0.82],
  ];
  const rubbleInst = new THREE.InstancedMesh(rubbleGeo, trimStoneMat, rubbleSpots.length);
  rubbleInst.name = 'castleRubble';
  rubbleInst.castShadow = false;
  rubbleInst.receiveShadow = true;
  rubbleSpots.forEach(([rx, ry, rz, sc], i) => {
    dummy.position.set(rx, ry, rz);
    dummy.rotation.set(cRng() * 2, cRng() * 6, cRng() * 2);
    dummy.scale.set(sc * 1.1, sc * 0.75, sc);
    dummy.updateMatrix();
    rubbleInst.setMatrixAt(i, dummy.matrix);
  });
  rubbleInst.instanceMatrix.needsUpdate = true;
  castle.add(rubbleInst);

  // Sunlit stone sills & subtle deep-reveal framing for the 3 REAL HOLLOW ARCHED LANCET WINDOWS (ZERO flat black stickers!)
  const addHollowWindowSill = (sx: number, sy: number, sz: number, facingX: boolean, w = 0.14, h = 0.28, wallThick = 0.22) => {
    // Deep sunlit stone windowsill spanning the full wall thickness + projecting subtly outside!
    const sill = new THREE.Mesh(stoneBlockA, copingStoneMat);
    sill.position.set(
      sx - (facingX ? wallThick * 0.44 : 0),
      sy - h * 0.5 - 0.016,
      sz - (facingX ? 0 : wallThick * 0.44)
    );
    sill.scale.set(
      facingX ? (wallThick + 0.045) : (w + 0.065),
      0.042,
      facingX ? (w + 0.065) : (wallThick + 0.045)
    );
    sill.castShadow = true;
    sill.receiveShadow = true;
    castle.add(sill);
  };
  addHollowWindowSill(keepX - 0.16, 1.54, keepZ + keepD * 0.5 + 0.004, false, 0.145, 0.29, kt);
  addHollowWindowSill(keepX + keepW * 0.5 + 0.004, 1.54, keepZ + 0.06, true, 0.14, 0.28, kt);
  addHollowWindowSill(0.92 + 0.144, 0.70, 0.24, true, 0.13, 0.25, 0.28);

  // === 3. TRUE 3D BOTANICAL ENGLISH IVY (gnarled woody stems + sculpted 3-lobed glossy leaves, 2 draw calls!) ===
  const rng = mulberry32(8831);
  const castleIvy = buildCastleBotanicalIvy(
    [
      // 1. Thick ivy blanket cascading over back-left corner & left flank of Keep Tower (front arched window clear!)
      { x0: keepX - keepW * 0.50, yTop: keepH + 0.24, yBot: 0.78, z0: keepZ - 0.14, nx: -1, nz: 0, spreadX: 0.04, spreadZ: 0.62, stems: 14, spillTop: true },
      { x0: keepX - keepW * 0.44, yTop: keepH + 0.16, yBot: 1.38, z0: keepZ + keepD * 0.50, nx: 0, nz: 1, spreadX: 0.20, spreadZ: 0.02, stems: 6, spillTop: true },
      // 2. Diagonal bright-olive vine cascade tumbling across front-right corner of Keep Tower!
      { x0: keepX + keepW * 0.42, yTop: keepH + 0.08, yBot: 0.96, z0: keepZ + keepD * 0.50, nx: 0, nz: 1, spreadX: 0.32, spreadZ: 0.02, stems: 11, diagX: -0.16, spillTop: true },
      { x0: keepX + keepW * 0.50, yTop: keepH + 0.06, yBot: 0.85, z0: keepZ + 0.14, nx: 1, nz: 0, spreadX: 0.02, spreadZ: 0.54, stems: 12, spillTop: true },
      // 3. Lush ivy cloak draping down front-left curtain wall beside the open arched gateway!
      { x0: -0.72, yTop: 1.08, yBot: 0.02, z0: 0.93, nx: 0, nz: 1, spreadX: 0.48, spreadZ: 0.02, stems: 15, spillTop: true },
      { x0: -1.10, yTop: 1.36, yBot: 0.04, z0: 0.10, nx: -1, nz: 0, spreadX: 0.02, spreadZ: 1.24, stems: 20, spillTop: true },
      // 4. Dense glossy emerald ivy carpeting the front-right bastion & entire right curtain wall corner!
      { x0: 0.52, yTop: 1.16, yBot: 0.02, z0: 0.93, nx: 0, nz: 1, spreadX: 0.58, spreadZ: 0.02, stems: 18, spillTop: true },
      { x0: 1.06, yTop: 1.32, yBot: 0.02, z0: 0.16, nx: 1, nz: 0, spreadX: 0.02, spreadZ: 1.30, stems: 22, spillTop: true },
      // 5. Inner courtyard climbing ivy creeping up the keep base next to the stone stairs!
      { x0: -0.34, yTop: 1.08, yBot: 0.18, z0: 0.17, nx: 0, nz: 1, spreadX: 0.28, spreadZ: 0.02, stems: 8 },
      // 6. Subtle trailing mossy ivy sprigs spilling over rear-right keep parapet & right crag edge!
      { x0: keepX + 0.04, yTop: keepH + 0.18, yBot: 1.45, z0: keepZ - keepD * 0.50, nx: 0, nz: -1, spreadX: 0.72, spreadZ: 0.02, stems: 10, spillTop: true },
    ],
    track,
    8831
  );
  castle.add(castleIvy);

  // === 4. SHARP ANGULAR COOL-GREY GRANITE CLIFF OUTCROPS FLANKING THE GATEWAY TRAIL (detail=3 welded -> crisp & fast!) ===
  const cragGeo = track(createFracturedRockGeo(0.50, 404, 3, 0.86));
  const cragMat = applyTriplanarPBR(
    track(new THREE.MeshStandardMaterial({
      color: 0xaab0b8,
      roughness: 0.72,
      metalness: 0.03,
      envMapIntensity: 0.55,
    })),
    { procMode: 'rock', scale: 1.45, bumpStrength: 1.25, topMoss: 0.44, mossSlope: 0.65, microGrain: 0.44, mossColor: [0.13, 0.24, 0.04] }
  );
  // Flanking angular grey granite cliff shoulders on LEFT & RIGHT of the castle gateway path (center path cleft stays 100% open!)
  const cragSpecs: Array<[number, number, number, number, number, number, number]> = [
    // Right granite cliff shoulder (prominent faceted grey crags under right curtain wall!)
    [0.98, -0.06, 1.22, 1.16, 0.92, 1.02, 0.94],
    [1.38, -0.22, 0.92, 1.08, 0.88, 0.98, 0.88],
    [0.82, -0.34, 1.72, 1.06, 0.78, 0.92, 0.86],
    [1.32, -0.44, 1.62, 1.10, 0.76, 0.96, 0.82],
    [1.58, -0.20, 0.16, 1.08, 0.88, 1.02, 0.78],
    [1.46, -0.38, -0.68, 1.02, 0.82, 0.98, 0.74],
    [1.04, -0.58, 2.15, 0.96, 0.62, 0.86, 0.80],
    // Left granite cliff shoulder (overlooking river & bridge, flanking left of stone steps!)
    [-1.02, -0.08, 1.18, 1.14, 0.90, 0.98, 0.84],
    [-1.44, -0.10, 0.76, 1.22, 0.92, 1.04, 0.78],
    [-1.68, -0.24, 0.12, 1.14, 0.86, 1.02, 0.74],
    [-1.62, -0.42, 1.08, 1.08, 0.78, 0.94, 0.72],
    [-1.18, -0.44, 1.74, 1.02, 0.68, 0.88, 0.76],
    [-0.84, -0.54, 1.98, 0.86, 0.56, 0.80, 0.78],
    [-1.92, -0.48, -0.38, 0.96, 0.76, 0.90, 0.66],
    [-1.52, -0.32, -0.94, 1.02, 0.80, 0.96, 0.68],
    // Deep lower granite plinth boulders anchoring back & sides
    [0.08, -0.36, -1.24, 1.15, 0.82, 0.92, 0.70],
    [0.88, -0.34, -1.08, 1.05, 0.78, 0.92, 0.72],
    [-0.82, -0.34, -1.16, 1.08, 0.80, 0.94, 0.70],
  ];
  const cragInst = new THREE.InstancedMesh(cragGeo, cragMat, cragSpecs.length);
  cragInst.castShadow = true;
  cragInst.receiveShadow = true;
  cragSpecs.forEach(([x, y, z, sx, sy, sz, lum], i) => {
    dummy.position.set(x, y, z);
    dummy.rotation.set(rng() * 0.5, rng() * 6, rng() * 0.5);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    cragInst.setMatrixAt(i, dummy.matrix);
    cragInst.setColorAt(i, new THREE.Color(lum, lum * 0.99, lum * 0.94));
  });
  cragInst.instanceMatrix.needsUpdate = true;
  if (cragInst.instanceColor) cragInst.instanceColor.needsUpdate = true;
  castle.add(cragInst);

  // === 5. NATURAL HALF-BURIED GRANITE STEPPING ROCKS ALONG THE DIRT GATEWAY TRAIL ===
  // Distinct flat-topped fractured field rocks embedded snugly in the dirt slope with dirt showing cleanly between them!
  const stepRockGeo = track(createFracturedRockGeo(0.21, 913, 3, 0.36));
  const stepRockMat = applyTriplanarPBR(
    track(new THREE.MeshStandardMaterial({
      color: 0xc9c6bc,
      roughness: 0.92,
      metalness: 0.02,
    })),
    { procMode: 'rock', scale: 3.6, bumpStrength: 1.15, topMoss: 0.34, mossSlope: 0.76, microGrain: 0.45, mossColor: [0.16, 0.25, 0.05] }
  );
  castle.updateMatrixWorld(true);
  const invCastleMat = castle.matrixWorld.clone().invert();
  const stepRng = mulberry32(9137);
  // [worldX, worldZ, sx, sy, sz, sinkY, lum] — distinct organically staggered trail rocks with dirt between steps!
  const trailRockSpecs: Array<[number, number, number, number, number, number, number]> = [
    // Threshold rocks right at the arched doorway
    [5.88, -0.10, 0.94, 0.72, 0.76, 0.022, 0.90],
    [5.60, -0.02, 0.48, 0.58, 0.46, 0.026, 0.80],
    // Step 2 (slight left-right offset, dirt gap below threshold)
    [5.72,  0.26, 0.88, 0.68, 0.70, 0.024, 0.85],
    [6.02,  0.34, 0.54, 0.56, 0.48, 0.026, 0.88],
    // Step 3 (mid-slope, clear dirt between stones)
    [5.54,  0.60, 0.92, 0.68, 0.72, 0.024, 0.92],
    [5.28,  0.68, 0.50, 0.56, 0.46, 0.028, 0.78],
    [5.84,  0.72, 0.44, 0.52, 0.42, 0.026, 0.84],
    // Step 4 (lower-mid slope)
    [5.44,  0.96, 0.86, 0.66, 0.68, 0.025, 0.84],
    [5.72,  1.04, 0.48, 0.54, 0.44, 0.028, 0.80],
    // Step 5 (lower trail stones peeking lightly from the sandy footpath)
    [5.28,  1.30, 0.84, 0.62, 0.66, 0.026, 0.88],
    [5.04,  1.38, 0.44, 0.50, 0.42, 0.028, 0.76],
    [5.18,  1.62, 0.72, 0.56, 0.58, 0.028, 0.84],
  ];
  const stepRockInst = new THREE.InstancedMesh(stepRockGeo, stepRockMat, trailRockSpecs.length);
  stepRockInst.name = 'castlePathSteppingRocks';
  stepRockInst.castShadow = false;
  stepRockInst.receiveShadow = true;
  const worldPt = new THREE.Vector3();
  trailRockSpecs.forEach(([wx, wz, sx, sy, sz, sinkY, lum], i) => {
    // Sample local slope so each flat rock sits naturally flush with the hillside dirt!
    const hC = getTerrainHeight(wx, wz);
    const hAhead = getTerrainHeight(wx - 0.06, wz + 0.14);
    const hRight = getTerrainHeight(wx + 0.14, wz + 0.06);
    const pitchX = Math.atan2(hC - hAhead, 0.15) * 0.65;
    const rollZ = Math.atan2(hRight - hC, 0.15) * 0.55;
    // Sink rock center slightly below ground so only a low natural rock face protrudes ~4-6cm!
    worldPt.set(wx, hC - sinkY, wz).applyMatrix4(invCastleMat);
    dummy.position.copy(worldPt);
    dummy.rotation.set(pitchX + (stepRng() - 0.5) * 0.10, stepRng() * Math.PI * 2, rollZ + (stepRng() - 0.5) * 0.10);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    stepRockInst.setMatrixAt(i, dummy.matrix);
    stepRockInst.setColorAt(i, new THREE.Color(lum, lum * 0.99, lum * 0.95));
  });
  stepRockInst.instanceMatrix.needsUpdate = true;
  if (stepRockInst.instanceColor) stepRockInst.instanceColor.needsUpdate = true;
  castle.add(stepRockInst);

  scene.add(castle);

  // Static draw-call batching: collapse repeated static building/bridge/castle/wheel parts by material (>50% fewer draw calls!)
  mergeStaticMeshesByMaterial(mainHouse, track);
  mergeStaticMeshesByMaterial(frontHouse, track);
  mergeStaticMeshesByMaterial(wheelGroup, track);
  mergeStaticMeshesByMaterial(mill, track, new Set([wheelGroup]));
  mergeStaticMeshesByMaterial(bridge, track);
  mergeStaticMeshesByMaterial(castle, track);

  // Flush batched handcrafted cottage windows, doors, stone surrounds/quoins & iron hardware (4 draw calls total!)
  const wfInst = new THREE.InstancedMesh(unitBoxGeo, woodMat, woodFrameMats.length);
  wfInst.name = 'cottageWoodTrim';
  wfInst.castShadow = true;
  wfInst.receiveShadow = true;
  woodFrameMats.forEach((m, i) => wfInst.setMatrixAt(i, m));
  wfInst.instanceMatrix.needsUpdate = true;

  const gpInst = new THREE.InstancedMesh(unitBoxGeo, windowGlowMat, glowPaneMats.length);
  gpInst.name = 'cottageWindowGlass';
  glowPaneMats.forEach((m, i) => gpInst.setMatrixAt(i, m));
  gpInst.instanceMatrix.needsUpdate = true;

  const sfInst = new THREE.InstancedMesh(chippedStoneGeo, trimStoneMat, stoneTrimMats.length);
  sfInst.name = 'cottageStoneTrimAndQuoins';
  sfInst.castShadow = true;
  sfInst.receiveShadow = true;
  stoneTrimMats.forEach((m, i) => sfInst.setMatrixAt(i, m));
  sfInst.instanceMatrix.needsUpdate = true;

  const irInst = new THREE.InstancedMesh(unitBoxGeo, ironMat, ironMats.length);
  irInst.name = 'cottageIronHardware';
  ironMats.forEach((m, i) => irInst.setMatrixAt(i, m));
  irInst.instanceMatrix.needsUpdate = true;

  scene.add(wfInst, gpInst, sfInst, irInst);

  // Helper: exact world Y of arched bridge cobblestone deck for wandering hikers crossing the bridge!
  const brCos = Math.cos(0.32);
  const brSin = Math.sin(0.32);
  const getBridgeDeckY = (wx: number, wz: number): number | null => {
    const dx = wx - brX;
    const dz = wz - brZ;
    // Transform world delta into bridge local coordinates (inverse of rotY = -0.32 -> rot by +0.32)
    const lx = dx * brCos - dz * brSin;
    const lz = dx * brSin + dz * brCos;
    if (Math.abs(lx) <= halfSpan + 0.12 && Math.abs(lz) <= archW * 0.42) {
      const u = Math.max(0, Math.min(1, (lx + halfSpan) / span));
      return brBaseY + deckAt(u) + 0.01;
    }
    return null;
  };

  return {
    waterwheel: wheelGroup,
    chimney1Top,
    chimney2Top,
    getBridgeDeckY,
    update: (time: number, dt: number) => {
      wheelGroup.rotation.x -= dt * 1.15;
      windowGlowUniforms.uTime.value = time;
      villageGlow.intensity = 0.30 + Math.sin(time * 4.8) * 0.03 + Math.cos(time * 7.3) * 0.02;
      updateMillSplash(time);
    },
  };
}
