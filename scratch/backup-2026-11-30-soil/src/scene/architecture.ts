import * as THREE from 'three';
import { distanceToPolyline, fbm2D, mulberry32, smoothstep } from './noise';
import { getTailraceWaterY, getTerrainHeight } from './terrain';
import { LAYOUT, TAILRACE, TAILRACE_HALF_WIDTH } from './layout';
import { addWaterAttributes, type WaterMaterial } from './water';
import type { ParticleField } from './particles';
import { applyTriplanarPBR, createFracturedRockGeo } from './triplanarPBR';
import {
  createSculptedArchBridgeGeometry,
  createSculptedArchWall,
  createSculptedMasonryBox,
  createShingledMossRoofSlab,
} from './masonrySculpt';
import { applyWindSway } from './wind';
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
      color: 0xeae5da,
      roughness: 0.89,
      metalness: 0.02,
    })),
    { procMode: 'masonry', scale: 1.25, stoneRows: 19.5, masonryMood: 0.12, bumpStrength: 0.92, topMoss: 0.18, mossSlope: 0.62, microGrain: 0.30 }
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
        float bW1 = 1.0 - smoothstep(0.16, 0.52, bPix * 45.0);
        float bW2 = 1.0 - smoothstep(0.16, 0.52, bPix * 140.0);
        vec2 bCoord = vec2(vBeamWp.x + vBeamWp.z, vBeamWp.y) * 18.0;
        float bFib1 = bNoise(vec2(bCoord.x * 1.4, bCoord.y * 9.5)) * bW1;
        float bFib2 = bNoise(vec2(bCoord.x * 4.5, bCoord.y * 28.0)) * bW2;
        diffuseColor.rgb *= (1.0 + (bFib1 - 0.5) * 0.16 + (bFib2 - 0.5) * 0.14);`
      );
  };
  woodMat.customProgramCacheKey = () => 'beam_wood_micro_v1';

  // Pure GPU infinite-resolution weathered vertical driftwood oak plank siding for gables!
  const gableWoodMat = applyTriplanarPBR(
    track(new THREE.MeshStandardMaterial({
      color: 0xf8f4ec,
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
        // Bright warm golden-amber interior center deepening to rich cozy ember orange near window jambs!
        vec3 centerCol = vec3(1.42, 0.92, 0.36);
        vec3 edgeCol = vec3(0.76, 0.28, 0.06);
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
    alphaTest: 0.38,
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
    const roofW = width + 0.10;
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
    const bargeH = 0.092;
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

  // Shared continuous sculpted stone material: fine sunlit weathered silver-grey medieval limestone + aligned flagstone tops!
  const sculptedMasonryMat = applyTriplanarPBR(
    track(new THREE.MeshStandardMaterial({
      color: 0xf2efe8,
      vertexColors: true,
      roughness: 0.90,
      metalness: 0.02,
    })),
    { procMode: 'masonry', scale: 1.55, stoneRows: 22.5, masonryMood: 0.22, bumpStrength: 0.92, topMoss: 0.32, mossSlope: 0.58, microGrain: 0.30, mossColor: [0.16, 0.25, 0.05] }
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
      const rim = new THREE.Mesh(rimGeo, trimStoneMat);
      rim.position.set(cx, cy + h * 0.5 - 0.008, cz);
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
  const tailStoneGeo = track(createFracturedRockGeo(0.11, 653, 2, 0.62));
  const tailStoneMats: THREE.Matrix4[] = [];
  for (let i = 0; i <= tailSegs; i++) {
    const f = i / tailSegs;
    tailCurve.getPoint(f, tp);
    tailCurve.getTangent(f, tt);
    tt.y = 0;
    tt.normalize();
    ts.set(-tt.z, 0, tt.x);
    // The ribbon is level across and wider than the carved channel: the ground closes over both edges,
    // and the last rows run under the river surface.
    const hw = TAILRACE_HALF_WIDTH;
    const wy = getTailraceWaterY(distanceToPolyline(tp.x, tp.z, TAILRACE).t);
    const stoneOff = 0.23 + f * 0.1;
    for (let j = 0; j < 2; j++) {
      const sSign = j === 0 ? -1 : 1;
      tailPos.push(tp.x + ts.x * sSign * hw, wy, tp.z + ts.z * sSign * hw);
      tailUvs.push(j, f * 3.0);
    }
    if (i < tailSegs) {
      const a = i * 2;
      tailIdx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    if (i % 2 === 1 && i < tailSegs - 1) {
      for (const sSign of [-1, 1]) {
        const sx = tp.x + ts.x * sSign * stoneOff;
        const sz = tp.z + ts.z * sSign * stoneOff;
        dummy.position.set(sx, getTerrainHeight(sx, sz) + 0.02, sz);
        dummy.rotation.set(0.2, i * 1.1 + sSign, 0.2);
        dummy.scale.set(0.9 + (i % 3) * 0.25, 0.65, 0.85);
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
  const tailMesh = new THREE.Mesh(tailGeo, millWaterMat);
  tailMesh.name = 'millTailraceStream';
  tailMesh.receiveShadow = true;
  scene.add(tailMesh);

  const tailStonesInst = new THREE.InstancedMesh(tailStoneGeo, castleStoneMat, tailStoneMats.length);
  tailStonesInst.name = 'millTailraceRocks';
  tailStonesInst.castShadow = true;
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
  logInst.castShadow = true;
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
    alphaTest: 0.36,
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

  // Sculpted weathered stone foundation plinth + open courtyard floor
  addSculptedWall(0.0, -0.34, 0.0, 2.38, 0.72, 2.26, { courseH: 0.085, mossTop: 0.58, relief: 0.016 });

  // === 1. TALL CENTRAL SQUARE KEEP TOWER (recessed back-center with paved stone roof & arched keep portal!) ===
  const keepX = 0.04, keepZ = -0.38;
  const keepW = 1.14, keepH = 2.16, keepD = 1.08;
  const kt = 0.22;
  // Front keep wall has a real hollow arched doorway opening into the inner courtyard (matching reference!)
  const keepFrontGeo = track(createSculptedArchWall(keepW, keepH, kt, 0.20, 0.44, 831));
  const keepFrontMesh = new THREE.Mesh(keepFrontGeo, sculptedMasonryMat);
  keepFrontMesh.position.set(keepX, 0.0, keepZ + keepD * 0.5 - kt * 0.5);
  keepFrontMesh.castShadow = true;
  keepFrontMesh.receiveShadow = true;
  castle.add(keepFrontMesh);
  // Rear & side keep walls
  addSculptedWall(keepX, keepH * 0.5, keepZ - keepD * 0.5 + kt * 0.5, keepW, keepH, kt, { courseH: 0.072, mossTop: 0.42, relief: 0.014 });
  addSculptedWall(keepX - keepW * 0.5 + kt * 0.5, keepH * 0.5, keepZ, kt, keepH, keepD - kt * 1.9, { courseH: 0.072, mossTop: 0.42, relief: 0.014 });
  addSculptedWall(keepX + keepW * 0.5 - kt * 0.5, keepH * 0.5, keepZ, kt, keepH, keepD - kt * 1.9, { courseH: 0.072, mossTop: 0.42, relief: 0.014 });

  // Recessed paved flat stone keep roof terrace (matching reference where flat stone roof sits just inside battlements!)
  addSculptedWall(keepX, keepH - 0.16, keepZ, keepW - kt * 1.85, 0.16, keepD - kt * 1.85, { courseH: 0.072, mossTop: 0.32, relief: 0.012 });
  // Dark interior keep chamber visible inside lower arched keep doorway
  const keepInteriorDark = new THREE.Mesh(
    track(new THREE.BoxGeometry(keepW - kt * 2.05, 0.85, keepD - kt * 2.05)),
    darkRecessMat
  );
  keepInteriorDark.position.set(keepX, 0.42, keepZ - 0.04);
  castle.add(keepInteriorDark);

  // Crisp stepped corner & side battlements / merlons crowning the keep roof (matching reference silhouette!)
  const keepMerlons: Array<[number, number, number, number, number]> = [
    [-0.44, 0.28, 0.42, 0.26, 0.22],
    [0.02, 0.16, 0.42, 0.24, 0.22],
    [0.44, 0.30, 0.42, 0.26, 0.22],
    [-0.44, 0.34, -0.42, 0.28, 0.22],
    [0.02, 0.20, -0.42, 0.24, 0.22],
    [0.44, 0.32, -0.42, 0.28, 0.22],
    [-0.45, 0.24, 0.0, 0.22, 0.28],
    [0.45, 0.26, 0.0, 0.22, 0.28],
  ];
  for (const [mx, mh, mz, mw, md] of keepMerlons) {
    addSculptedWall(keepX + mx, keepH + mh * 0.5 - 0.02, keepZ + mz, mw, mh, md, { courseH: 0.068, ruinTop: true, mossTop: 0.52, relief: 0.012 });
  }

  // === 2. OUTER RUINED CURTAIN WALLS & VISIBLE INNER STONE STAIRCASE ===
  addSculptedWall(-0.96, 0.62, 0.06, 0.28, 1.28, 1.48, { courseH: 0.072, mossTop: 0.52, relief: 0.014 });
  addSculptedWall(-0.96, 1.38, -0.48, 0.28, 0.34, 0.36, { courseH: 0.068, ruinTop: true, mossTop: 0.58, relief: 0.012 });
  addSculptedWall(-0.96, 1.32, -0.06, 0.26, 0.20, 0.26, { courseH: 0.068, ruinTop: true, mossTop: 0.55, relief: 0.012 });
  addSculptedWall(-0.96, 1.18, 0.46, 0.28, 0.24, 0.30, { courseH: 0.068, ruinTop: true, mossTop: 0.55, relief: 0.012 });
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

  // Front curtain wall with REAL HOLLOW ARCHED STONE GATEWAY PORTAL (aligned cleanly with hillside stone steps!)
  const frontGateGeo = track(createSculptedArchWall(1.78, 0.94, 0.30, 0.22, 0.42, 881));
  const frontGateMesh = new THREE.Mesh(frontGateGeo, sculptedMasonryMat);
  frontGateMesh.name = 'castleArchedGatewayWall';
  frontGateMesh.position.set(-0.08, 0.0, 0.78);
  frontGateMesh.castShadow = true;
  frontGateMesh.receiveShadow = true;
  castle.add(frontGateMesh);

  // Jagged stepped front parapet crenellations (low ruined dip over gate -> rising bastion merlon on right!)
  addSculptedWall(-0.84, 1.04, 0.78, 0.28, 0.24, 0.26, { courseH: 0.068, ruinTop: true, mossTop: 0.55, relief: 0.012 });
  addSculptedWall(-0.46, 0.98, 0.78, 0.22, 0.14, 0.24, { courseH: 0.068, ruinTop: true, mossTop: 0.55, relief: 0.012 });
  addSculptedWall(0.34, 1.06, 0.78, 0.24, 0.26, 0.26, { courseH: 0.068, ruinTop: true, mossTop: 0.55, relief: 0.012 });
  addSculptedWall(0.68, 1.18, 0.78, 0.26, 0.46, 0.26, { courseH: 0.068, ruinTop: true, mossTop: 0.55, relief: 0.012 });

  // Right ruined curtain wall (L-shaped stepped wall corner with high back-right merlon & ruined mid-wall dip!)
  addSculptedWall(0.92, 0.56, 0.16, 0.28, 1.16, 1.38, { courseH: 0.072, mossTop: 0.52, relief: 0.014 });
  addSculptedWall(0.92, 1.28, -0.34, 0.28, 0.34, 0.38, { courseH: 0.068, ruinTop: true, mossTop: 0.58, relief: 0.012 });
  addSculptedWall(0.92, 1.22, 0.12, 0.26, 0.22, 0.28, { courseH: 0.068, ruinTop: true, mossTop: 0.55, relief: 0.012 });
  addSculptedWall(0.92, 1.28, 0.58, 0.28, 0.36, 0.34, { courseH: 0.068, ruinTop: true, mossTop: 0.55, relief: 0.012 });

  // Rough weathered flat stepping stone slabs climbing straight up the dirt trail into the open arched gateway!
  const stepGeo = track(createSculptedMasonryBox(0.56, 0.13, 0.28, { courseH: 0.09, stoneW: 0.16, relief: 0.014, mossTop: 0.34, seed: 911 }));
  for (let s = 0; s < 6; s++) {
    const step = new THREE.Mesh(stepGeo, sculptedMasonryMat);
    step.position.set(-0.08 - s * 0.02, -0.02 - s * 0.145, 1.02 + s * 0.24);
    step.rotation.y = (cRng() - 0.5) * 0.08;
    step.scale.set(1.0 + s * 0.04, 1, 1);
    step.castShadow = true;
    step.receiveShadow = true;
    castle.add(step);
  }

  // Sculpted fallen stone rubble blocks scattered inside the open ruined courtyard!
  const rubbleGeo = track(createFracturedRockGeo(0.10, 955, 2, 0.68));
  const rubbleSpots: Array<[number, number, number, number]> = [
    [-0.36, 0.06, 0.36, 0.85],
    [0.40, 0.06, 0.38, 0.78],
    [0.14, 0.05, 0.44, 0.65],
    [-0.14, 0.05, 0.28, 0.72],
    [0.52, 0.06, 0.18, 0.82],
  ];
  const rubbleInst = new THREE.InstancedMesh(rubbleGeo, castleStoneMat, rubbleSpots.length);
  rubbleInst.name = 'castleRubble';
  rubbleInst.castShadow = true;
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

  // Authentic arched medieval stone lancet windows on keep & right curtain wall (matching reference!)
  const addCastleArchedWindow = (sx: number, sy: number, sz: number, facingX: boolean, w = 0.11, h = 0.24) => {
    const r = w * 0.5;
    const winShape = new THREE.Shape();
    winShape.moveTo(-r, -h * 0.5);
    winShape.lineTo(r, -h * 0.5);
    winShape.lineTo(r, h * 0.5 - r);
    for (let a = 0; a <= 10; a++) {
      const ang = (a / 10) * Math.PI;
      winShape.lineTo(Math.cos(ang) * r, h * 0.5 - r + Math.sin(ang) * r);
    }
    winShape.closePath();
    const archRecessGeo = track(new THREE.ExtrudeGeometry(winShape, { depth: 0.032, bevelEnabled: false }));
    archRecessGeo.translate(0, 0, -0.016);
    if (facingX) archRecessGeo.rotateY(Math.PI / 2);
    const recess = new THREE.Mesh(archRecessGeo, darkRecessMat);
    recess.position.set(sx, sy, sz);

    const sillGeo = track(createSculptedMasonryBox(facingX ? 0.052 : w + 0.08, 0.042, facingX ? w + 0.08 : 0.052, { courseH: 0.05, relief: 0.008, seed: wallSeed++ }));
    const sill = new THREE.Mesh(sillGeo, sculptedMasonryMat);
    sill.position.set(sx, sy - h * 0.5 - 0.018, sz);
    castle.add(recess, sill);
  };
  addCastleArchedWindow(keepX - 0.16, 1.56, keepZ + keepD * 0.5 + 0.004, false, 0.13, 0.26);
  addCastleArchedWindow(keepX + keepW * 0.5 + 0.004, 1.54, keepZ + 0.06, true, 0.12, 0.24);
  addCastleArchedWindow(0.92 + 0.144, 0.72, 0.24, true, 0.11, 0.22);

  // === 3. LUSH, DENSE, DRAPING OLIVE-EMERALD IVY BLANKETS (matching the generous reference ivy cascades!) ===
  const rng = mulberry32(8831);
  const ivyGeo = track(createCrossedLeafGeo(0.195));
  const ivyMat = applyWindSway(
    track(new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.leafCluster,
      alphaTest: 0.36,
      side: THREE.FrontSide,
      roughness: 0.90,
    })),
    { amplitude: 0.024, flutter: 1.65, canopyMode: true }
  );
  const ivyPts: Array<{ pos: THREE.Vector3; scl: THREE.Vector3; col: THREE.Color }> = [];

  const addIvyBlanket = (
    x0: number, yTop: number, yBot: number, z0: number,
    spreadX: number, spreadZ: number, strands: number,
    diagonalBiasX = 0.0, diagonalBiasZ = 0.0
  ) => {
    for (let s = 0; s < strands; s++) {
      const f = strands > 1 ? s / (strands - 1) - 0.5 : 0;
      const sx = x0 + f * spreadX + (rng() - 0.5) * 0.08;
      const sz = z0 + f * spreadZ + (rng() - 0.5) * 0.08;
      const strandLen = (0.60 + rng() * 0.40) * (yTop - yBot);
      const links = Math.max(5, Math.round(strandLen / 0.095));
      const wigglePhase = rng() * Math.PI * 2;
      for (let k = 0; k < links; k++) {
        const t = k / Math.max(1, links - 1);
        const px = sx + t * diagonalBiasX + Math.sin(t * 4.2 + wigglePhase) * 0.04;
        const py = yTop - t * strandLen;
        const pz = sz + t * diagonalBiasZ + Math.cos(t * 3.6 + wigglePhase) * 0.04;
        const fullness = 1.0 - t * 0.26;
        const scW = (0.64 + rng() * 0.46) * fullness;
        const scH = (0.82 + rng() * 0.52) * fullness;
        const c = new THREE.Color().setHSL(
          0.215 + rng() * 0.055,
          0.48 + rng() * 0.20,
          0.13 + (1 - t * 0.25) * 0.18 + rng() * 0.07
        );
        ivyPts.push({ pos: new THREE.Vector3(px, py, pz), scl: new THREE.Vector3(scW, scH, scW), col: c });
      }
    }
  };

  // 1. Thick ivy blanket cascading over back-left corner of Keep Tower (leaving front arched window unobstructed!)
  addIvyBlanket(keepX - keepW * 0.52, keepH + 0.24, 0.88, keepZ - 0.16, 0.18, 0.48, 16);
  // 2. Diagonal bright-olive vine cascade tumbling across front-right corner of Keep Tower!
  addIvyBlanket(keepX + keepW * 0.46, keepH + 0.04, 1.02, keepZ + keepD * 0.52, 0.26, 0.08, 12, -0.14, 0.0);
  addIvyBlanket(keepX + keepW * 0.52, keepH + 0.02, 0.92, keepZ + 0.14, 0.10, 0.46, 12);
  // 3. Lush cloak draping down front-left curtain wall beside the arched gateway (keeping arch portal 100% open!)
  addIvyBlanket(-0.74, 1.08, 0.06, 0.93, 0.44, 0.08, 18);
  addIvyBlanket(-1.08, 1.38, 0.10, 0.12, 0.10, 1.15, 22);
  // 4. Dense emerald ivy carpeting the front-right bastion & entire right curtain wall corner!
  addIvyBlanket(0.54, 1.14, 0.04, 0.93, 0.54, 0.08, 22);
  addIvyBlanket(1.06, 1.32, 0.04, 0.20, 0.12, 1.25, 26);
  // 5. Inner courtyard ivy creeping up the keep base next to the stone stairs!
  addIvyBlanket(-0.36, 1.05, 0.22, 0.14, 0.24, 0.20, 10);

  const ivyInst = new THREE.InstancedMesh(ivyGeo, ivyMat, ivyPts.length);
  ivyInst.castShadow = true;
  ivyInst.receiveShadow = true;
  ivyPts.forEach((ip, idx) => {
    dummy.position.copy(ip.pos);
    dummy.rotation.set((rng() - 0.5) * 0.35, rng() * Math.PI * 2, (rng() - 0.5) * 0.35);
    dummy.scale.copy(ip.scl);
    dummy.updateMatrix();
    ivyInst.setMatrixAt(idx, dummy.matrix);
    ivyInst.setColorAt(idx, ip.col);
  });
  ivyInst.instanceMatrix.needsUpdate = true;
  if (ivyInst.instanceColor) ivyInst.instanceColor.needsUpdate = true;
  castle.add(ivyInst);

  // === 4. SHARP ANGULAR COOL-GREY GRANITE CLIFF OUTCROPS FLANKING THE GATEWAY TRAIL (ZERO MUD, OPEN GATE CLEFT!) ===
  const cragGeo = track(createFracturedRockGeo(0.50, 404, 4, 0.86));
  const cragMat = applyTriplanarPBR(
    track(new THREE.MeshStandardMaterial({
      color: 0xd4d9df,
      roughness: 0.86,
      metalness: 0.03,
    })),
    { procMode: 'rock', scale: 1.35, bumpStrength: 1.0, topMoss: 0.44, mossSlope: 0.65, microGrain: 0.42, mossColor: [0.15, 0.26, 0.05] }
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

  scene.add(castle);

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
