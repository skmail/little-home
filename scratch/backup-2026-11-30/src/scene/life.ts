import * as THREE from 'three';
import { getTerrainHeight } from './terrain';
import { fbm2D } from './noise';
import {
  buildSDFSurfaceNetsGeometry,
  sdCapsule,
  sdEllipsoid,
  smin,
} from './sdfSculpt';
import type { ProceduralTextureSet } from './textures';

export interface LifeSystem {
  update: (time: number, dt: number) => void;
}

function hexToLinearRGB(hex: number): [number, number, number] {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
}

/**
 * Sculpts ONE continuous, anatomically blended organic woolly sheep mesh via 3D SDF + Surface Nets.
 * Zero assembled primitives: curly SDF fleece, neck ruff, grazing head, drooping ears, tail & 4 legs
 * form one seamless miniature animal!
 */
function buildSculptedSheepGeometry(headTilt = -0.35, headTurn = 0.08, seed = 212): THREE.BufferGeometry {
  const ct = Math.cos(headTilt), st = Math.sin(headTilt);
  const cy = Math.cos(headTurn), sy = Math.sin(headTurn);

  const evalParts = (x: number, y: number, z: number) => {
    const barrel = sdEllipsoid(x, y, z, 0.00, 0.155, 0.00, 0.135, 0.086, 0.082);
    const rump = sdEllipsoid(x, y, z, -0.078, 0.152, 0.00, 0.074, 0.072, 0.072);
    const chest = sdEllipsoid(x, y, z, 0.078, 0.160, 0.00, 0.074, 0.074, 0.068);
    const neckRuff = sdCapsule(x, y, z, 0.095, 0.165, 0.0, 0.132, 0.172, headTurn * 0.05, 0.050, 0.038);
    const tail = sdCapsule(x, y, z, -0.125, 0.152, 0.0, -0.148, 0.118, 0.0, 0.022, 0.015);
    let dWool = smin(smin(barrel, rump, 0.045), chest, 0.045);
    dWool = smin(dWool, neckRuff, 0.032);
    dWool = smin(dWool, tail, 0.020);
    // Deep curly miniature wool fleece relief
    const curl = (fbm2D(x * 26.0 + seed * 0.1, z * 26.0 + y * 22.0, 3, seed) - 0.48) * 0.026
      + Math.sin(x * 68.0 + y * 54.0) * Math.cos(z * 64.0) * 0.005;
    dWool -= curl;

    const hx0 = x - 0.148, hy0 = y - 0.162, hz0 = z;
    const hx1 = hx0 * cy + hz0 * sy;
    const hz1 = -hx0 * sy + hz0 * cy;
    const hx = hx1 * ct - hy0 * st;
    const hy = hx1 * st + hy0 * ct;
    const hz = hz1;

    const cranium = sdEllipsoid(hx, hy, hz, 0.002, 0.004, 0.0, 0.045, 0.035, 0.034);
    const muzzle = sdCapsule(hx, hy, hz, 0.015, -0.004, 0.0, 0.068, -0.018, 0.0, 0.026, 0.014);
    const earL = sdCapsule(hx, hy, hz, -0.008, 0.010, 0.026, -0.018, -0.010, 0.062, 0.013, 0.008);
    const earR = sdCapsule(hx, hy, hz, -0.008, 0.010, -0.026, -0.018, -0.010, -0.062, 0.013, 0.008);
    let dHead = smin(cranium, muzzle, 0.016);
    dHead = smin(dHead, Math.min(earL, earR), 0.008);

    const topknot = sdEllipsoid(hx, hy, hz, -0.006, 0.028, 0.0, 0.032, 0.018, 0.028) - curl * 0.45;
    dWool = smin(dWool, topknot, 0.012);

    const legFL = sdCapsule(x, y, z, 0.064, 0.115, 0.038, 0.072, 0.006, 0.040, 0.020, 0.011);
    const legFR = sdCapsule(x, y, z, 0.060, 0.115, -0.038, 0.064, 0.006, -0.040, 0.020, 0.011);
    const legBL = sdCapsule(x, y, z, -0.068, 0.115, 0.040, -0.078, 0.006, 0.042, 0.022, 0.011);
    const legBR = sdCapsule(x, y, z, -0.070, 0.115, -0.040, -0.074, 0.006, -0.042, 0.022, 0.011);
    const dLegs = Math.min(Math.min(legFL, legFR), Math.min(legBL, legBR));

    const dBody = smin(dWool, dHead, 0.014);
    const dAll = smin(dBody, dLegs, 0.014);
    return { dAll, dWool, dHead, dLegs };
  };

  // Warm creamy lanolin wool + dark charcoal Suffolk face/ears/legs so sheep read immediately as sheep, NEVER white pebbles!
  const woolBase = hexToLinearRGB(0xf2e7d2);
  const woolShade = hexToLinearRGB(0xc2b296);
  const darkBase = hexToLinearRGB(0x1e1915);

  return buildSDFSurfaceNetsGeometry({
    min: [-0.19, -0.01, -0.13],
    max: [0.25, 0.27, 0.13],
    res: [42, 30, 26],
    smoothIterations: 3,
    evalSDF: (x, y, z) => evalParts(x, y, z).dAll,
    evalColor: (x, y, z, _nx, ny) => {
      const { dWool, dHead, dLegs } = evalParts(x, y, z);
      const dDark = Math.min(dHead, dLegs);
      const tWool = Math.max(0, Math.min(1, (dDark - dWool) * 70.0 + 0.5));
      const f = fbm2D(x * 32.0 + 4.1, z * 32.0 + y * 24.0, 2, seed + 19);
      const ao = 0.68 + 0.34 * Math.max(0, ny * 0.65 + 0.35);
      const wr = (woolShade[0] + (woolBase[0] - woolShade[0]) * (0.42 + 0.58 * f)) * ao;
      const wg = (woolShade[1] + (woolBase[1] - woolShade[1]) * (0.42 + 0.58 * f)) * ao;
      const wb = (woolShade[2] + (woolBase[2] - woolShade[2]) * (0.42 + 0.58 * f)) * ao;
      const dr = darkBase[0] * (0.85 + 0.25 * f);
      const dg = darkBase[1] * (0.85 + 0.25 * f);
      const db = darkBase[2] * (0.85 + 0.25 * f);
      return [
        dr + (wr - dr) * tWool,
        dg + (wg - dg) * tWool,
        db + (wb - db) * tWool,
      ];
    },
  });
}

/**
 * Sculpts ONE continuous organic seated villager relaxing in a wooden rocking chair via 3D SDF + Surface Nets!
 * Zero primitive boxes/spheres/cylinders: relaxed seated knees/legs, boots, cozy woolen cardigan,
 * arms resting naturally on chair armrests, sculpted head, silver hair & beard watching the river!
 */
function buildSeatedVillagerGeometry(): THREE.BufferGeometry {
  const cCardigan = hexToLinearRGB(0x4a5d4e); // warm mossy-sage knit sweater
  const cShirt = hexToLinearRGB(0xdccdb4);    // cream linen collar
  const cPants = hexToLinearRGB(0x3e352c);    // warm tweed trousers
  const cBoot = hexToLinearRGB(0x2e1f15);     // dark leather boots
  const cSkin = hexToLinearRGB(0xdcb492);
  const cHair = hexToLinearRGB(0xc8c0b4);     // warm silver-gray hair & cozy beard

  const evalParts = (x: number, y: number, z: number) => {
    // Seat plane sits around y = 0.165; chair backrest leans back at z ≈ -0.075
    const pelvis = sdEllipsoid(x, y, z, 0, 0.195, -0.015, 0.066, 0.044, 0.056);

    // Seated thighs extending forward (+Z) -> bent knees -> relaxed lower legs down to boots!
    const lThigh = sdCapsule(x, y, z, -0.036, 0.195, -0.010, -0.042, 0.192, 0.102, 0.030, 0.025);
    const lShin = sdCapsule(x, y, z, -0.042, 0.192, 0.102, -0.044, 0.062, 0.128, 0.023, 0.017);
    const lBoot = smin(
      sdEllipsoid(x, y, z, -0.044, 0.050, 0.146, 0.022, 0.017, 0.038),
      sdCapsule(x, y, z, -0.044, 0.052, 0.124, -0.044, 0.048, 0.168, 0.018, 0.015),
      0.010
    );

    const rThigh = sdCapsule(x, y, z, 0.036, 0.195, -0.010, 0.044, 0.190, 0.098, 0.030, 0.025);
    const rShin = sdCapsule(x, y, z, 0.044, 0.190, 0.098, 0.042, 0.060, 0.118, 0.023, 0.017);
    const rBoot = smin(
      sdEllipsoid(x, y, z, 0.042, 0.048, 0.136, 0.022, 0.017, 0.038),
      sdCapsule(x, y, z, 0.042, 0.050, 0.114, 0.042, 0.046, 0.158, 0.018, 0.015),
      0.010
    );

    const dBoot = Math.min(lBoot, rBoot);
    let dPants = smin(pelvis, smin(lThigh, lShin, 0.012), 0.018);
    dPants = smin(dPants, smin(rThigh, rShin, 0.012), 0.018);

    // Relaxed reclining torso leaning gently back against the rocking chair slats
    const belly = sdEllipsoid(x, y, z, 0, 0.258, -0.024, 0.066, 0.058, 0.054);
    const chest = sdEllipsoid(x, y, z, 0, 0.332, -0.044, 0.070, 0.062, 0.052);
    const shoulders = sdCapsule(x, y, z, -0.068, 0.366, -0.048, 0.068, 0.366, -0.048, 0.030, 0.030);
    let dCardigan = smin(smin(belly, chest, 0.028), shoulders, 0.024);
    dCardigan += Math.sin(y * 74.0 + x * 36.0) * 0.0022;

    const dCollar = sdEllipsoid(x, y, z, 0, 0.390, -0.042, 0.036, 0.022, 0.034);

    // Relaxed arms descending from shoulders and resting peacefully forward on the chair armrests (y ≈ 0.268)!
    const lUpper = sdCapsule(x, y, z, -0.074, 0.362, -0.046, -0.096, 0.285, -0.026, 0.024, 0.020);
    const lFore = sdCapsule(x, y, z, -0.096, 0.285, -0.026, -0.092, 0.278, 0.062, 0.019, 0.015);
    const lHand = sdEllipsoid(x, y, z, -0.090, 0.276, 0.076, 0.015, 0.015, 0.019);

    const rUpper = sdCapsule(x, y, z, 0.074, 0.362, -0.046, 0.096, 0.285, -0.026, 0.024, 0.020);
    const rFore = sdCapsule(x, y, z, 0.096, 0.285, -0.026, 0.092, 0.278, 0.062, 0.019, 0.015);
    const rHand = sdEllipsoid(x, y, z, 0.090, 0.276, 0.076, 0.015, 0.015, 0.019);

    dCardigan = smin(dCardigan, smin(lUpper, lFore, 0.012), 0.018);
    dCardigan = smin(dCardigan, smin(rUpper, rFore, 0.012), 0.018);

    // Peaceful head tilted slightly forward watching the bridge & water
    const neck = sdCapsule(x, y, z, 0, 0.388, -0.044, 0, 0.424, -0.034, 0.021, 0.019);
    const cranium = sdEllipsoid(x, y, z, 0, 0.456, -0.028, 0.041, 0.045, 0.044);
    const jaw = sdEllipsoid(x, y, z, 0, 0.432, -0.014, 0.031, 0.028, 0.034);
    const nose = sdCapsule(x, y, z, 0, 0.452, 0.010, 0, 0.443, 0.019, 0.007, 0.005);
    let dHead = smin(smin(neck, cranium, 0.014), jaw, 0.018);
    dHead = smin(dHead, nose, 0.006);
    const dSkin = Math.min(dHead, Math.min(lHand, rHand));

    // Silver hair & cozy short beard
    const hairTop = sdEllipsoid(x, y, z, 0, 0.470, -0.038, 0.044, 0.036, 0.045);
    const hairBack = sdEllipsoid(x, y, z, 0, 0.448, -0.054, 0.040, 0.034, 0.032);
    const beard = sdEllipsoid(x, y, z, 0, 0.422, -0.006, 0.032, 0.026, 0.028);
    const dHair = smin(smin(hairTop, hairBack, 0.014), beard, 0.012);

    let dAll = smin(dPants, dBoot, 0.008);
    dAll = smin(dAll, dCardigan, 0.014);
    dAll = smin(dAll, dCollar, 0.008);
    dAll = smin(dAll, dSkin, 0.008);
    dAll = smin(dAll, dHair, 0.007);

    return { dAll, dBoot, dPants, dCardigan, dCollar, dSkin, dHair };
  };

  return buildSDFSurfaceNetsGeometry({
    min: [-0.14, 0.01, -0.14],
    max: [0.14, 0.53, 0.21],
    res: [36, 62, 42],
    smoothIterations: 3,
    evalSDF: (x, y, z) => evalParts(x, y, z).dAll,
    evalColor: (x, y, z, _nx, ny) => {
      const p = evalParts(x, y, z);
      const candidates: Array<[number, [number, number, number]]> = [
        [p.dBoot, cBoot],
        [p.dPants, cPants],
        [p.dCardigan, cCardigan],
        [p.dCollar, cShirt],
        [p.dSkin, cSkin],
        [p.dHair, cHair],
      ];
      let bestD = Infinity;
      let col: [number, number, number] = cCardigan;
      for (const [d, c] of candidates) {
        if (d < bestD) {
          bestD = d;
          col = c;
        }
      }
      const micro = 0.88 + 0.18 * fbm2D(x * 46.0 + 2.3, y * 46.0 + z * 46.0, 2, 709);
      const shade = 0.78 + 0.24 * Math.max(0, ny * 0.6 + 0.4);
      const k = micro * shade;
      return [col[0] * k, col[1] * k, col[2] * k];
    },
  });
}

/**
 * Handcrafted weathered oak rocking chair with curved twin rockers, contoured seat,
 * turned spindles, curved crest rail & scrolled armrests!
 */
function buildRockingChair(
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T
): THREE.Group {
  const g = new THREE.Group();
  g.name = 'woodenRockingChair';

  const chairWoodMat = track(new THREE.MeshStandardMaterial({
    color: 0xd8c4a6,
    map: textures.woodColor,
    bumpMap: textures.woodBump,
    bumpScale: 0.06,
    roughness: 0.76,
    metalness: 0.02,
  }));

  // 1. Twin curved crescent rockers resting on y = 0 at z = 0
  const rockerShape = new THREE.Shape();
  const rSegs = 16;
  const rLen = 0.36;
  for (let i = 0; i <= rSegs; i++) {
    const t = (i / rSegs) * 2 - 1; // -1..+1
    const rz = t * rLen * 0.5;
    const ry = t * t * 0.065;
    if (i === 0) rockerShape.moveTo(rz, ry);
    else rockerShape.lineTo(rz, ry);
  }
  for (let i = rSegs; i >= 0; i--) {
    const t = (i / rSegs) * 2 - 1;
    const rz = t * rLen * 0.5;
    const ry = t * t * 0.065 + 0.022;
    rockerShape.lineTo(rz, ry);
  }
  rockerShape.closePath();
  const rockerGeo = track(new THREE.ExtrudeGeometry(rockerShape, { depth: 0.018, bevelEnabled: false }));
  rockerGeo.rotateY(-Math.PI / 2);
  rockerGeo.translate(0.009, 0, 0);

  for (const sx of [-0.105, 0.105]) {
    const rocker = new THREE.Mesh(rockerGeo, chairWoodMat);
    rocker.position.set(sx, 0.0, 0.0);
    rocker.castShadow = true;
    rocker.receiveShadow = true;
    g.add(rocker);
  }

  // 2. Contoured wooden saddle seat
  const seatGeo = track(new THREE.BoxGeometry(0.225, 0.024, 0.215));
  const seat = new THREE.Mesh(seatGeo, chairWoodMat);
  seat.position.set(0, 0.158, 0.005);
  seat.rotation.x = -0.08;
  seat.castShadow = true;
  seat.receiveShadow = true;
  g.add(seat);

  // 3. Turned legs, stretchers, armrests & slatted high spindle backrest
  const spindleGeo = track(new THREE.CylinderGeometry(0.010, 0.011, 1.0, 8));
  const addBar = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, r = 0.010) => {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    const m = new THREE.Mesh(spindleGeo, chairWoodMat);
    m.position.set((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
    m.scale.set(r / 0.010, len, r / 0.010);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
    m.castShadow = true;
    g.add(m);
  };

  for (const sx of [-0.102, 0.102]) {
    // Front & rear legs rising from rockers through seat
    addBar(sx, 0.025, 0.095, sx * 0.94, 0.155, 0.090, 0.011);
    addBar(sx, 0.025, -0.095, sx * 0.94, 0.155, -0.085, 0.011);
    // Tall reclining backrest stiles
    addBar(sx * 0.94, 0.155, -0.085, sx * 1.02, 0.455, -0.145, 0.012);
    // Front arm support post + smooth armrest rail
    addBar(sx * 0.94, 0.155, 0.082, sx * 1.02, 0.262, 0.085, 0.009);
    addBar(sx * 1.02, 0.262, 0.102, sx * 0.98, 0.268, -0.108, 0.014);
  }
  // Cross stretchers
  addBar(-0.098, 0.075, 0.088, 0.098, 0.075, 0.088, 0.008);
  addBar(-0.098, 0.075, -0.088, 0.098, 0.075, -0.088, 0.008);
  // 4 inner backrest spindles
  for (const bx of [-0.06, -0.02, 0.02, 0.06]) {
    addBar(bx, 0.160, -0.088, bx, 0.445, -0.142, 0.007);
  }
  // Curved top crest rail
  const crest = new THREE.Mesh(track(new THREE.BoxGeometry(0.235, 0.042, 0.022)), chairWoodMat);
  crest.position.set(0, 0.452, -0.145);
  crest.rotation.x = -0.20;
  crest.castShadow = true;
  g.add(crest);

  return g;
}

export function buildLifeAndAtmosphere(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  chimney1Top: THREE.Vector3,
  chimney2Top: THREE.Vector3,
  _getBridgeDeckY: (wx: number, wz: number) => number | null,
  track: <T extends { dispose: () => void }>(obj: T) => T
): LifeSystem {
  // =========================================================================
  // 1. CONTINUOUS SDF-SCULPTED ANIMATED WOOLLY SHEEP FLOCK (12 sheep & lambs!)
  // =========================================================================
  const sharedSheepAnim = { value: new THREE.Vector4(0, 0, 0, 0) };
  const sharedSheepMat = track(new THREE.MeshStandardMaterial({
    vertexColors: true,
    bumpMap: textures.terrainDetail,
    bumpScale: 0.04,
    roughness: 0.94,
    metalness: 0.0,
  }));
  sharedSheepMat.onBeforeCompile = (shader) => {
    shader.uniforms.uSheepAnim = sharedSheepAnim;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nuniform vec4 uSheepAnim;`)
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          float headW = smoothstep(0.085, 0.165, position.x);
          float dip = uSheepAnim.x * headW;
          float turn = uSheepAnim.y * headW;
          float dxH = position.x - 0.10;
          transformed.y -= dip * dxH * 1.65;
          transformed.z += turn * dxH * 1.15;
          float legW = (1.0 - smoothstep(0.03, 0.095, position.y)) * uSheepAnim.w;
          float diagSign = sign(position.x) * sign(position.z + 0.0001);
          transformed.x += sin(uSheepAnim.z + diagSign * 1.57) * 0.022 * legW;
        }`
      );
  };
  sharedSheepMat.customProgramCacheKey = () => 'sdf_sheep_anim_v1';

  const sheepGeoA = track(buildSculptedSheepGeometry(-0.38, 0.10, 212));
  const sheepGeoB = track(buildSculptedSheepGeometry(-0.18, -0.14, 319));

  // 12 grazing & wandering sheep & lambs across upper mill meadow, castle hill & southeast sunlit pasture!
  // [homeX, homeZ, initYaw, scale, roamRadius]
  const sheepSpecs: Array<[number, number, number, number, number]> = [
    // Mill & upper meadow flock
    [0.62, -4.45, 0.8, 1.02, 0.52],
    [0.92, -3.82, -0.5, 0.96, 0.48],
    [0.45, -3.25, 1.3, 0.76, 0.42], // lamb!
    [0.12, -3.98, 2.1, 0.98, 0.46],
    // Castle hillside flock
    [5.85, 0.95, 2.4, 1.12, 0.65],
    [6.48, 1.12, -1.2, 1.06, 0.58],
    [5.42, 1.52, 0.5, 0.78, 0.48],  // lamb!
    [6.18, 1.88, -2.2, 1.04, 0.55],
    // Southeast wildflower pasture flock
    [3.55, 4.35, 0.4, 1.14, 0.72],
    [4.22, 5.12, -0.8, 1.10, 0.68],
    [4.75, 4.38, 1.9, 0.80, 0.52],  // lamb!
    [3.05, 5.05, -1.7, 1.04, 0.62],
  ];

  interface SheepAgent {
    mesh: THREE.Mesh;
    uAnim: THREE.Vector4;
    homeX: number;
    homeZ: number;
    roamR: number;
    x: number;
    z: number;
    yaw: number;
    targetX: number;
    targetZ: number;
    state: number;
    timer: number;
    phase: number;
    seed: number;
  }

  const sheepAgents: SheepAgent[] = [];
  const sheepGroup = new THREE.Group();
  sheepGroup.name = 'sheepFlock';

  sheepSpecs.forEach(([sx, sz, rotY, sc, roamR], i) => {
    const uAnim = new THREE.Vector4(0, 0, 0, 0);
    const mesh = new THREE.Mesh(i % 2 === 0 ? sheepGeoA : sheepGeoB, sharedSheepMat);
    mesh.name = `sculptedSheep_${i}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const sy = getTerrainHeight(sx, sz) + 0.005;
    mesh.position.set(sx, sy, sz);
    mesh.rotation.y = rotY;
    mesh.scale.setScalar(sc);
    mesh.onBeforeRender = () => {
      sharedSheepAnim.value.copy(uAnim);
    };
    sheepGroup.add(mesh);

    sheepAgents.push({
      mesh,
      uAnim,
      homeX: sx,
      homeZ: sz,
      roamR,
      x: sx,
      z: sz,
      yaw: rotY,
      targetX: sx,
      targetZ: sz,
      state: i % 3 === 0 ? 1 : 0,
      timer: 1.8 + (i * 1.17) % 4.2,
      phase: i * 1.7,
      seed: 17 + i * 31,
    });
  });
  scene.add(sheepGroup);

  const detRand = (n: number) => {
    const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return s - Math.floor(s);
  };

  function wrapAngle(a: number): number {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  function updateSheep(time: number, dt: number) {
    for (let i = 0; i < sheepAgents.length; i++) {
      const a = sheepAgents[i];
      a.timer -= dt;
      if (a.timer <= 0) {
        a.seed += 1;
        const rChoice = detRand(a.seed);
        if (a.state === 1) {
          a.state = rChoice < 0.72 ? 0 : 2;
          a.timer = 3.2 + detRand(a.seed + 7) * 4.8;
        } else if (rChoice < 0.56) {
          const ang = detRand(a.seed + 3) * Math.PI * 2;
          const dist = (0.28 + detRand(a.seed + 11) * 0.72) * a.roamR;
          a.targetX = a.homeX + Math.cos(ang) * dist;
          a.targetZ = a.homeZ + Math.sin(ang) * dist;
          a.state = 1;
          a.timer = 4.8 + detRand(a.seed + 13) * 3.8;
        } else {
          a.state = a.state === 0 ? 2 : 0;
          a.timer = 2.4 + detRand(a.seed + 19) * 3.6;
        }
      }

      if (a.state === 1) {
        const dx = a.targetX - a.x;
        const dz = a.targetZ - a.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 0.06) {
          a.state = 0;
          a.timer = 3.0 + detRand(a.seed + 23) * 4.2;
        } else {
          const wantYaw = Math.atan2(-dz, dx);
          const diff = wrapAngle(wantYaw - a.yaw);
          a.yaw += diff * Math.min(1, dt * 3.0);
          const speed = 0.22;
          const step = Math.min(dist, speed * dt);
          a.x += (dx / dist) * step;
          a.z += (dz / dist) * step;
          a.phase += dt * 7.2;
        }
        const y = getTerrainHeight(a.x, a.z) + 0.005 + Math.abs(Math.sin(a.phase)) * 0.014;
        a.mesh.position.set(a.x, y, a.z);
        a.mesh.rotation.set(Math.sin(a.phase) * 0.04, a.yaw, 0);
        a.uAnim.set(-0.08, Math.sin(a.phase * 0.5) * 0.06, a.phase, 1.0);
      } else if (a.state === 0) {
        const chew = Math.sin(time * 4.2 + a.phase) * 0.07 + Math.sin(time * 1.1 + a.phase) * 0.10;
        const y = getTerrainHeight(a.x, a.z) + 0.005;
        a.mesh.position.set(a.x, y, a.z);
        a.mesh.rotation.set(0, a.yaw, -0.04 + Math.sin(time * 1.4 + a.phase) * 0.02);
        a.uAnim.set(0.32 + chew, Math.sin(time * 1.6 + a.phase) * 0.08, 0, 0.0);
      } else {
        const y = getTerrainHeight(a.x, a.z) + 0.005;
        a.mesh.position.set(a.x, y, a.z);
        a.mesh.rotation.set(0, a.yaw, 0.03);
        a.uAnim.set(-0.22, Math.sin(time * 1.2 + a.phase) * 0.34, 0, 0.0);
      }
    }
  }

  // =========================================================================
  // 2. SINGLE PEACEFUL SDF-SCULPTED VILLAGER IN HANDCRAFTED ANIMATED ROCKING CHAIR!
  // =========================================================================
  const rockerRoot = new THREE.Group();
  rockerRoot.name = 'villagerRockingChair';
  const rcX = -2.46, rcZ = -1.12;
  const rcY = getTerrainHeight(rcX, rcZ) + 0.005;
  rockerRoot.position.set(rcX, rcY, rcZ);
  rockerRoot.rotation.y = 0.78; // facing warmly out toward the bridge, river & sunlit meadow!

  const rockerPivot = new THREE.Group();
  const chair = buildRockingChair(textures, track);
  rockerPivot.add(chair);

  const villagerMat = track(new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.84,
    metalness: 0.02,
  }));
  const villagerGeo = track(buildSeatedVillagerGeometry());
  const villagerMesh = new THREE.Mesh(villagerGeo, villagerMat);
  villagerMesh.name = 'seatedVillager';
  villagerMesh.castShadow = true;
  villagerMesh.receiveShadow = true;
  rockerPivot.add(villagerMesh);

  rockerRoot.add(rockerPivot);
  scene.add(rockerRoot);

  function updateRockingChair(time: number) {
    // Natural soothing rocking motion with subtle roll-forward shift along the curved rockers!
    const rock = Math.sin(time * 1.55) * 0.105 + Math.sin(time * 0.52) * 0.022;
    rockerPivot.rotation.x = rock;
    rockerPivot.position.z = rock * 0.065;
  }

  // =========================================================================
  // 3. RICHER VOLUMETRIC CURLING CHIMNEY SMOKE PLUMES (Single draw call!)
  // =========================================================================
  interface SmokeSpec {
    origin: THREE.Vector3;
    phase: number;
    maxH: number;
    driftX: number;
    driftZ: number;
    baseScale: number;
    maxOpacity: number;
  }
  const specs: SmokeSpec[] = [];
  const pushPlume = (origin: THREE.Vector3, count: number, maxH: number, driftX: number, baseScale: number, maxOpacity: number) => {
    for (let i = 0; i < count; i++) {
      specs.push({
        origin: origin.clone(),
        phase: i / count,
        maxH,
        driftX,
        driftZ: -0.1,
        baseScale,
        maxOpacity,
      });
    }
  };

  pushPlume(chimney1Top, 36, 3.35, 0.85, 0.84, 0.88);
  pushPlume(chimney2Top, 26, 2.15, 0.34, 0.62, 0.82);

  const count = specs.length;
  const posArr = new Float32Array(count * 3);
  const sizeArr = new Float32Array(count);
  const alphaArr = new Float32Array(count);

  const smokeGeo = track(new THREE.BufferGeometry());
  const posAttr = new THREE.BufferAttribute(posArr, 3);
  const sizeAttr = new THREE.BufferAttribute(sizeArr, 1);
  const alphaAttr = new THREE.BufferAttribute(alphaArr, 1);
  smokeGeo.setAttribute('position', posAttr);
  smokeGeo.setAttribute('aSize', sizeAttr);
  smokeGeo.setAttribute('aAlpha', alphaAttr);

  const smokeMat = track(new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: textures.smokeSprite },
    },
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      attribute float aSize;
      attribute float aAlpha;
      varying float vAlpha;
      void main() {
        vAlpha = aAlpha;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = aSize * (920.0 / max(1.0, -mvPos.z));
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      varying float vAlpha;
      void main() {
        vec4 tex = texture2D(uMap, gl_PointCoord);
        float a = tex.a * vAlpha;
        if (a < 0.01) discard;
        // Warm sunlit cream-white chimney smoke (linearized for OutputPass!)
        vec3 col = pow(tex.rgb * vec3(1.0, 0.98, 0.94), vec3(1.8));
        gl_FragColor = vec4(col, a);
      }
    `,
  }));

  const smokePoints = new THREE.Points(smokeGeo, smokeMat);
  smokePoints.name = 'chimneySmoke';
  smokePoints.renderOrder = 6;
  scene.add(smokePoints);

  function positionSmoke(time: number) {
    for (let i = 0; i < count; i++) {
      const p = specs[i];
      const t = (p.phase + time * 0.09) % 1;
      const sway = Math.sin(t * Math.PI * 2.4 + p.phase * 6.0) * 0.12 * t;
      posArr[i * 3] = p.origin.x + p.driftX * Math.pow(t, 1.35) + sway;
      posArr[i * 3 + 1] = p.origin.y + p.maxH * t;
      posArr[i * 3 + 2] = p.origin.z + p.driftZ * t;
      sizeArr[i] = p.baseScale * (0.65 + t * 2.55);
      const fadeIn = Math.min(1, t * 5.0);
      const fadeOut = Math.pow(1 - t, 1.25);
      alphaArr[i] = p.maxOpacity * fadeIn * fadeOut;
    }
    posAttr.needsUpdate = true;
    sizeAttr.needsUpdate = true;
    alphaAttr.needsUpdate = true;
  }

  positionSmoke(0);

  return {
    update: (time: number, dt: number) => {
      updateSheep(time, dt);
      updateRockingChair(time);
      positionSmoke(time);
    },
  };
}
