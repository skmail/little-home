import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { getTerrainHeight } from './terrain';
import { fbm2D, smoothstep } from './noise';
import { WIND_UNIFORMS } from './wind';
import {
  buildSDFSurfaceNetsGeometry,
  sdCapsule,
  sdEllipsoid,
  sdRoundBox,
  sdSphere,
  smax,
  smin,
} from './sdfSculpt';
import type { ProceduralTextureSet } from './textures';
import type { WalkGrid } from './walkGrid';
import type { SceneVariant } from './params';
import type { SmokePlumeConfig } from './architecture';

export interface LifeSystem {
  update: (time: number, dt: number) => void;
  setNight: (nightE: number) => void;
  /** Sheep only walk where the grid says they fit; until attached they graze in place. */
  attachWalkGrid: (grid: WalkGrid) => void;
}

function hexToLinearRGB(hex: number): [number, number, number] {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
}

/**
 * Sculpts the storybook Suffolk sheep with SDF + Surface Nets, as two grids merged into one geometry:
 *   - Body (fleece, legs, hooves) on a coarse grid: its forms are large and soft.
 *   - Head (face, eyes, nostrils, mouth, ears) on a grid about 3x finer. A walker stands 0.5 units
 *     from the sheep, and on the body grid the eyes are smaller than one cell and do not exist.
 * The head is a closed surface that sits in the neck ruff and under the topknot, so the two meshes
 * meet in a wool-over-face crease and need no shared seam.
 */
function buildSculptedSheepGeometry(headTilt = 0.28, headTurn = 0.08, seed = 212): THREE.BufferGeometry {
  const ct = Math.cos(headTilt), st = Math.sin(headTilt);
  const cy = Math.cos(headTurn), sy = Math.sin(headTurn);

  // Soft evenly-contoured fleece cloud puffs (plush rounded sheep back — ZERO camel humps!)
  const fleecePuffs: Array<[number, number, number, number]> = [
    [-0.086, 0.214,  0.044, 0.046],
    [-0.086, 0.214, -0.044, 0.046],
    [-0.022, 0.224,  0.052, 0.048],
    [-0.022, 0.224, -0.052, 0.048],
    [ 0.046, 0.222,  0.046, 0.046],
    [ 0.046, 0.222, -0.046, 0.046],
    [-0.068, 0.238,  0.000, 0.048],
    [ 0.002, 0.242,  0.000, 0.050],
    [ 0.068, 0.236,  0.000, 0.046],
    [-0.106, 0.204,  0.000, 0.048],
    [-0.010, 0.176,  0.054, 0.044],
    [-0.010, 0.176, -0.054, 0.044],
    [ 0.064, 0.184,  0.044, 0.042],
    [ 0.064, 0.184, -0.044, 0.042],
    // Woolly upper leg breeches
    [ 0.064, 0.142,  0.042, 0.030],
    [ 0.064, 0.142, -0.042, 0.030],
    [-0.072, 0.142,  0.044, 0.032],
    [-0.072, 0.142, -0.044, 0.032],
  ];

  // The evaluators below write their results into these locals: the field loops call them
  // hundreds of thousands of times, so they return no objects.
  // Head frame: origin at the poll, +hx to the muzzle, +hy up, hz to the side. A positive headTilt
  // tips the muzzle down like a grazing sheep.
  let hx = 0, hy = 0, hz = 0;
  const toHead = (x: number, y: number, z: number) => {
    const hx0 = x - 0.156, hy0 = y - 0.238;
    const hx1 = hx0 * cy + z * sy;
    hz = -hx0 * sy + z * cy;
    hx = hx1 * ct - hy0 * st;
    hy = hx1 * st + hy0 * ct;
  };

  // Fleece. Needs toHead() first (the topknot sits in the head frame).
  let curl = 0;
  const evalWool = (x: number, y: number, z: number): number => {
    const barrel = sdEllipsoid(x, y, z, -0.006, 0.204, 0.00, 0.130, 0.074, 0.074);
    const rump = sdEllipsoid(x, y, z, -0.082, 0.200, 0.00, 0.072, 0.066, 0.068);
    const chest = sdEllipsoid(x, y, z, 0.072, 0.208, 0.00, 0.068, 0.068, 0.065);
    // Sculpted slightly narrower neck so the leather collar & hanging bronze bell sit cleanly around the throat!
    const neckRuff = sdCapsule(x, y, z, 0.086, 0.218, 0.0, 0.138, 0.236, headTurn * 0.035, 0.048, 0.036);
    const tail = sdCapsule(x, y, z, -0.128, 0.202, 0.0, -0.155, 0.154, 0.0, 0.023, 0.017);

    let dWool = smin(smin(barrel, rump, 0.046), chest, 0.046);
    dWool = smin(dWool, neckRuff, 0.028);
    dWool = smin(dWool, tail, 0.018);

    // Smooth billowy fleece puffs (generous smin = 0.032 -> soft plush wool clouds!)
    for (let i = 0; i < fleecePuffs.length; i++) {
      const p = fleecePuffs[i];
      const dx = x - p[0], dy = y - p[1], dz = z - p[2];
      dWool = smin(dWool, Math.sqrt(dx * dx + dy * dy + dz * dz) - p[3], 0.032);
    }
    // Delicate fine curly wool fleece dimples
    curl = Math.sin(x * 92.0 + y * 74.0) * Math.cos(z * 88.0 - x * 48.0) * 0.0036
      + (fbm2D(x * 38.0 + seed * 0.1, z * 38.0 + y * 34.0, 2, seed) - 0.5) * 0.0068;
    dWool -= curl;

    // Fluffy creamy wool topknot curling right between the ears
    const topknot = smin(
      sdEllipsoid(hx, hy, hz, -0.006, 0.032, 0.0, 0.034, 0.020, 0.029),
      sdEllipsoid(hx, hy, hz,  0.012, 0.028, 0.0, 0.022, 0.015, 0.021),
      0.012
    ) - curl * 0.55;
    return smin(dWool, topknot, 0.012);
  };

  // Face. Works in the head frame: needs toHead() first. Every feature is at least 2 head cells wide.
  const EYE_X = 0.021, EYE_Y = 0.013, EYE_Z = 0.0245, EYE_R = 0.0085;
  let dEye = 0, dEar = 0, dEarHollow = 0, dNostril = 0, dMouth = 0;
  const evalHead = (): number => {
    const ahz = Math.abs(hz);
    // Rounded Suffolk head with a convex Roman nose, a narrow muzzle and a lower jaw set back under it
    const cranium = sdEllipsoid(hx, hy, hz, 0.002, 0.008, 0.0, 0.042, 0.036, 0.035);
    const muzzle = sdCapsule(hx, hy, hz, 0.014, 0.002, 0.0, 0.058, -0.015, 0.0, 0.028, 0.0185);
    const bridge = sdEllipsoid(hx, hy, hz, 0.036, 0.012, 0.0, 0.030, 0.015, 0.017);
    const nosePad = sdEllipsoid(hx, hy, hz, 0.068, -0.019, 0.0, 0.013, 0.012, 0.0165);
    const cheek = sdEllipsoid(hx, hy, ahz, 0.018, -0.005, 0.022, 0.022, 0.018, 0.015);
    const jaw = sdCapsule(hx, hy, hz, 0.006, -0.022, 0.0, 0.056, -0.029, 0.0, 0.015, 0.0105);
    let d = smin(smin(cranium, muzzle, 0.018), nosePad, 0.010);
    d = smin(d, bridge, 0.012);
    d = smin(d, cheek, 0.012);
    d = smin(d, jaw, 0.007);

    // Mouth: a shallow slit between the muzzle and the jaw, visible from the front and the side
    dMouth = sdEllipsoid(hx, hy, hz, 0.060, -0.0315, 0.0, 0.024, 0.0022, 0.024);
    d = smax(d, -dMouth, 0.002);
    // Nostrils: two comma hollows on the front of the nose pad
    dNostril = sdEllipsoid(hx, hy, ahz, 0.0775, -0.0140, 0.0085, 0.0055, 0.0035, 0.0042);
    d = smax(d, -dNostril, 0.002);

    // Eyes on the sides of the head: brow ridge above, a socket, the eyeball, and a lid hood over its top
    const brow = sdEllipsoid(hx, hy, ahz, 0.020, 0.024, 0.024, 0.015, 0.007, 0.010);
    d = smin(d, brow, 0.008);
    const socket = sdEllipsoid(hx, hy, ahz, EYE_X, EYE_Y, 0.031, 0.0105, 0.0090, 0.0080);
    d = smax(d, -socket, 0.004);
    dEye = sdSphere(hx, hy, ahz, EYE_X, EYE_Y, EYE_Z, EYE_R);
    const lid = smax(sdSphere(hx, hy, ahz, EYE_X, EYE_Y, EYE_Z, EYE_R + 0.003), EYE_Y + 0.0025 - hy, 0.003);
    d = smin(d, lid, 0.004);

    // Drooping tulip-shaped Suffolk ears with a concave inner shell
    const earOuter = sdCapsule(hx, hy, ahz, -0.006, 0.012, 0.026, -0.016, -0.024, 0.072, 0.0145, 0.0105);
    dEarHollow = sdCapsule(hx, hy, ahz, -0.001, 0.006, 0.033, -0.008, -0.024, 0.068, 0.0080, 0.0058);
    dEar = smax(earOuter, -dEarHollow, 0.004);
    return smin(d, dEar, 0.008);
  };

  // Slender Suffolk legs with a subtle knee, and cloven hooves
  let dHooves = 0;
  const legAt = (x: number, y: number, z: number, ux: number, uz: number, fx: number, fz: number): number => {
    const kx = (ux + fx) * 0.5, kz = (uz + fz) * 0.5;
    const upper = sdCapsule(x, y, z, ux, 0.145, uz, kx, 0.076, kz, 0.0175, 0.013);
    const lower = sdCapsule(x, y, z, kx, 0.076, kz, fx, 0.016, fz, 0.0125, 0.010);
    dHooves = Math.min(dHooves, sdEllipsoid(x, y, z, fx + 0.004, 0.010, fz, 0.014, 0.011, 0.012));
    return smin(upper, lower, 0.008);
  };
  const evalLegs = (x: number, y: number, z: number): number => {
    dHooves = 1e9;
    return Math.min(
      Math.min(legAt(x, y, z, 0.064, 0.042, 0.070, 0.044), legAt(x, y, z, 0.060, -0.042, 0.064, -0.044)),
      Math.min(legAt(x, y, z, -0.072, 0.044, -0.078, 0.046), legAt(x, y, z, -0.072, -0.044, -0.074, -0.046))
    );
  };

  // Rich tactile Suffolk sheep palette: creamy lanolin wool, warm oatmeal fleece crevices, espresso face
  const woolHi = hexToLinearRGB(0xf4ead4);
  const woolCrevice = hexToLinearRGB(0xbba688);
  const faceDark = hexToLinearRGB(0x2d241f);
  const muzzleLight = hexToLinearRGB(0x5a4c41);
  const nosePadCol = hexToLinearRGB(0x3a302c);
  const hollowDark = hexToLinearRGB(0x0f0b09);
  const innerEar = hexToLinearRGB(0x886157);
  const eyeIris = hexToLinearRGB(0xa87432);
  const eyePupil = hexToLinearRGB(0x0c0907);
  const hoofBlack = hexToLinearRGB(0x14110f);

  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const out: [number, number, number] = [0, 0, 0];

  // Colour of any surface point. The same function colours both grids, so the tones agree at the join.
  const evalColor = (x: number, y: number, z: number, _nx: number, ny: number, nz: number): [number, number, number] => {
    toHead(x, y, z);
    const dWool = evalWool(x, y, z);
    const dSkin = evalHead();
    const dLegs = evalLegs(x, y, z);
    const ao = 0.70 + 0.32 * Math.max(0, ny * 0.62 + 0.38);

    // 1. Eye: amber iris with the horizontal bar pupil of a sheep; edges are soft over 2 vertices
    if (dEye < dSkin + 0.0008 && dEye < dWool) {
      const ex = Math.abs(hx - EYE_X - 0.001), ey = Math.abs(hy - EYE_Y);
      const pupil = (1 - clamp01((ex - 0.0040) / 0.0028)) * (1 - clamp01((ey - 0.0016) / 0.0026));
      const rim = clamp01((Math.sqrt(ex * ex + ey * ey) - EYE_R * 0.74) / (EYE_R * 0.26));
      const k = Math.max(pupil, rim * 0.85);
      out[0] = eyeIris[0] + (eyePupil[0] - eyeIris[0]) * k;
      out[1] = eyeIris[1] + (eyePupil[1] - eyeIris[1]) * k;
      out[2] = eyeIris[2] + (eyePupil[2] - eyeIris[2]) * k;
      return out;
    }

    // 2. Hooves
    if (dHooves < dLegs + 0.002 && y < 0.022) {
      out[0] = hoofBlack[0]; out[1] = hoofBlack[1]; out[2] = hoofBlack[2];
      return out;
    }

    // 3. Wool, with a smooth change to the dark face, ears and legs
    const dDark = Math.min(dSkin, dLegs);
    const tWool = clamp01((dDark - dWool) * 95.0 + 0.5);
    const f = fbm2D(x * 42.0 + 4.1, z * 42.0 + y * 36.0, 2, seed + 19);
    const curlBright = clamp01(0.56 + curl * 45.0 + (f - 0.5) * 0.32);
    const wr = (woolCrevice[0] + (woolHi[0] - woolCrevice[0]) * curlBright) * ao;
    const wg = (woolCrevice[1] + (woolHi[1] - woolCrevice[1]) * curlBright) * ao;
    const wb = (woolCrevice[2] + (woolHi[2] - woolCrevice[2]) * curlBright) * ao;

    // 4. Face: lighter muzzle, grey nose pad, dark nostrils and mouth line, dusty-pink inner ear
    const onHead = dSkin < dLegs ? 1 : 0;
    const snoutT = clamp01((hx - 0.036) / 0.030) * onHead * 0.7;
    const padT = clamp01((hx - 0.066) / 0.008) * clamp01((hy + 0.030) / 0.008) * onHead;
    const hollowT = Math.max(1 - clamp01(dNostril / 0.0045), (1 - clamp01(dMouth / 0.0045)) * 0.8) * onHead;
    const earInT = dEarHollow < 0.006 && dEar < 0.010 && hx > -0.018 ? 0.62 : 0.0;
    let fr = faceDark[0] + (muzzleLight[0] - faceDark[0]) * snoutT;
    let fg = faceDark[1] + (muzzleLight[1] - faceDark[1]) * snoutT;
    let fb = faceDark[2] + (muzzleLight[2] - faceDark[2]) * snoutT;
    fr += (nosePadCol[0] - fr) * padT; fg += (nosePadCol[1] - fg) * padT; fb += (nosePadCol[2] - fb) * padT;
    fr += (hollowDark[0] - fr) * hollowT; fg += (hollowDark[1] - fg) * hollowT; fb += (hollowDark[2] - fb) * hollowT;
    fr += (innerEar[0] - fr) * earInT; fg += (innerEar[1] - fg) * earInT; fb += (innerEar[2] - fb) * earInT;
    const fShade = (0.78 + 0.28 * Math.max(0, ny * 0.5 + nz * 0.2 + 0.4)) * (0.90 + 0.20 * f);

    out[0] = fr * fShade + (wr - fr * fShade) * tWool;
    out[1] = fg * fShade + (wg - fg * fShade) * tWool;
    out[2] = fb * fShade + (wb - fb * fShade) * tWool;
    return out;
  };

  // Body grid: 8.3 mm cells. The fleece lobes and legs are large against the cell.
  const body = buildSDFSurfaceNetsGeometry({
    min: [-0.195, -0.005, -0.140],
    max: [ 0.255,  0.320,  0.140],
    res: [54, 42, 34],
    smoothIterations: 2,
    evalSDF: (x, y, z) => {
      toHead(x, y, z);
      const d = smin(evalWool(x, y, z), evalLegs(x, y, z), 0.012);
      return smin(d, dHooves, 0.004);
    },
    evalColor,
  });

  // Head grid: 2.5 mm cells over the head box only (the box holds the ear tips and the tipped muzzle).
  const head = buildSDFSurfaceNetsGeometry({
    min: [0.100, 0.165, -0.095],
    max: [0.250, 0.300,  0.095],
    res: [60, 54, 76],
    smoothIterations: 1,
    evalSDF: (x, y, z) => {
      toHead(x, y, z);
      return smin(evalHead(), dEye, 0.0015);
    },
    evalColor,
  });

  // Head-turn weight for the vertex rig: the head is rigid (1), and the neck fleece ramps from the
  // chest (0) up to the poll, so a dip bends the neck and never reshapes the face.
  const headWeight = (geo: THREE.BufferGeometry, rigid: boolean) => {
    const pos = geo.getAttribute('position');
    const w = new Float32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      const ramp = (pos.getX(i) - 0.10 + 0.9 * (pos.getY(i) - 0.215)) / 0.06;
      w[i] = rigid ? 1 : smoothstep(0, 1, ramp);
    }
    geo.setAttribute('aHeadW', new THREE.BufferAttribute(w, 1));
  };
  headWeight(body, false);
  headWeight(head, true);

  const merged = mergeGeometries([body, head], false);
  body.dispose();
  head.dispose();
  return merged;
}

/**
 * Handcrafted stitched leather collar + forged cast-bronze alpine sheep bell!
 * Hangs freely right under the sheep's throat so the bronze bell glints in sunlight!
 */
/**
 * Shared geometries & materials for the instanced crimson-leather sheep collars and swinging cast-bronze alpine bells.
 */
function createSheepCollarBellAssets(
  track: <T extends { dispose: () => void }>(obj: T) => T
) {
  const leatherMat = track(new THREE.MeshStandardMaterial({
    color: 0x762b1c, // rich alpine crimson-russet stitched leather collar
    roughness: 0.68,
    metalness: 0.04,
  }));
  const bronzeMat = track(new THREE.MeshStandardMaterial({
    color: 0xd4a44c, // warm glinting cast alpine bronze bell
    roughness: 0.30,
    metalness: 0.86,
  }));
  const clapperMat = track(new THREE.MeshStandardMaterial({
    color: 0x26211d,
    roughness: 0.55,
    metalness: 0.75,
  }));

  // Curved leather collar strap hugging cleanly around the woolly neck behind the drooping ears
  const strapGeo = track(new THREE.TorusGeometry(0.050, 0.008, 8, 22));
  strapGeo.rotateY(Math.PI / 2);
  strapGeo.scale(0.88, 1.06, 0.96);

  // Brass swivel loop baked to its collar-local offset
  const loopGeo = track(new THREE.TorusGeometry(0.0085, 0.0024, 6, 12));
  loopGeo.translate(0.026, -0.052, 0);

  // Oval cast-bronze alpine bell centered at its swing pivot
  const bellProfile: THREE.Vector2[] = [
    new THREE.Vector2(0.001,  0.000),
    new THREE.Vector2(0.011, -0.002),
    new THREE.Vector2(0.015, -0.011),
    new THREE.Vector2(0.018, -0.025),
    new THREE.Vector2(0.021, -0.035),
    new THREE.Vector2(0.018, -0.035),
    new THREE.Vector2(0.014, -0.024),
    new THREE.Vector2(0.010, -0.006),
    new THREE.Vector2(0.001, -0.006),
  ];
  const bellGeo = track(new THREE.LatheGeometry(bellProfile, 14));
  bellGeo.scale(0.80, 1.0, 1.18);

  // Iron clapper baked to its bell-pivot offset
  const clapperGeo = track(new THREE.CylinderGeometry(0.0028, 0.0046, 0.028, 6));
  clapperGeo.translate(0, -0.024, 0);

  return { leatherMat, bronzeMat, clapperMat, strapGeo, loopGeo, bellGeo, clapperGeo };
}

/**
 * Handcrafted storybook miniature grandfather relaxing in a bentwood Windsor rocking chair!
 * 100% continuous organic 3D SDF Surface-Nets sculpting (ZERO primitive spheres or disjointed joints!):
 *   1. High-res Head SDF ([38×42×38]): carved orbital sockets, warm eyes, grandfather nose, rosy cheeks,
 *      ears, bushy silver brows, sweeping walrus mustache & grooved wispy beard.
 *   2. Draped Tweed Flat Cap SDF ([32×20×34]): organic curved newsboy crown + stitched peak visor.
 *   3. Seamless Upper Body SDF ([44×44×40]): smoothly smin-blended sloping shoulders, wool cardigan
 *      with woven cloth folds, linen V-neck, draped knit scarf, curved sleeves & sculpted fingers
 *      resting naturally on the armrest (left) and cradling a carved briar smoking pipe (right).
 *   4. Seamless Lower Body SDF ([36×36×36]): relaxed asymmetrical bent tweed legs & leather boots.
 */
interface VillagerRig {
  group: THREE.Group;
  headGroup: THREE.Group;
  pipeEmberMat: THREE.MeshStandardMaterial;
  /** The glowing tobacco in the pipe bowl: pipe smoke starts here. */
  pipeEmber: THREE.Mesh;
}

function createTurnedSpindleGeo(
  height: number,
  baseR: number,
  topR: number,
  bulgeR: number
): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(baseR * 0.92, -height * 0.5),
    new THREE.Vector2(baseR, -height * 0.42),
    new THREE.Vector2(baseR * 0.78, -height * 0.28),
    new THREE.Vector2(bulgeR, -height * 0.08),
    new THREE.Vector2(bulgeR * 0.92, height * 0.08),
    new THREE.Vector2(topR * 0.80, height * 0.28),
    new THREE.Vector2(topR * 1.04, height * 0.40),
    new THREE.Vector2(topR * 0.90, height * 0.5),
  ];
  return new THREE.LatheGeometry(pts, 10);
}

function buildSculptedHeadGeometry(): THREE.BufferGeometry {
  const cSkin = hexToLinearRGB(0xc4865e);
  const cCheek = hexToLinearRGB(0xb8664e);
  const cHair = hexToLinearRGB(0xcbc2b6);
  const cHairShade = hexToLinearRGB(0xa09689);
  const cEye = hexToLinearRGB(0x140e0a);

  const evalHead = (x: number, y: number, z: number) => {
    const ax = Math.abs(x);
    // Warm sculpted cranium, jawline & neck blended seamlessly
    const neck = sdCapsule(x, y, z, 0, -0.022, -0.004, 0, 0.032, 0.004, 0.020, 0.0185);
    const skull = sdEllipsoid(x, y, z, 0, 0.066, 0.002, 0.041, 0.046, 0.044);
    const jaw = sdEllipsoid(x, y, z, 0, 0.036, 0.012, 0.033, 0.030, 0.034);
    let dFace = smin(smin(neck, skull, 0.015), jaw, 0.018);

    // Subtle sculpted eye sockets (concave orbital hollows!) + warm cheekbones + brow ridge
    const eyeSocket = sdEllipsoid(ax, y, z, 0.016, 0.066, 0.044, 0.011, 0.0085, 0.010);
    dFace = smax(dFace, -eyeSocket, 0.006);
    const cheek = sdEllipsoid(ax, y, z, 0.022, 0.049, 0.035, 0.014, 0.011, 0.012);
    const browRidge = sdCapsule(x, y, z, -0.024, 0.075, 0.040, 0.024, 0.075, 0.040, 0.0055, 0.0055);
    dFace = smin(dFace, cheek, 0.010);
    dFace = smin(dFace, browRidge, 0.008);

    // Prominent cozy sculpted grandfather nose (bridge + warm rounded tip) + sculpted ears
    const noseBridge = sdCapsule(x, y, z, 0, 0.069, 0.041, 0, 0.055, 0.052, 0.0065, 0.0095);
    const noseTip = sdEllipsoid(x, y, z, 0, 0.053, 0.053, 0.010, 0.0095, 0.0105);
    const ear = sdEllipsoid(ax, y, z, 0.041, 0.058, 0.001, 0.0085, 0.015, 0.010);
    dFace = smin(dFace, smin(noseBridge, noseTip, 0.005), 0.006);
    dFace = smin(dFace, ear, 0.006);

    // Expressive dark glossy eyes nestled cleanly inside the carved orbital hollows
    const dEye = sdEllipsoid(ax, y, z, 0.0155, 0.0665, 0.0425, 0.0054, 0.0050, 0.0046);

    // Bushy silver eyebrows, sideburns, rear hair, sweeping walrus mustache & grooved full beard!
    const brow = sdCapsule(ax, y, z, 0.006, 0.076, 0.045, 0.027, 0.075, 0.039, 0.0048, 0.0042);
    const rearHair = sdEllipsoid(x, y, z, 0, 0.060, -0.022, 0.043, 0.036, 0.028);
    const sideburn = sdCapsule(ax, y, z, 0.036, 0.062, 0.008, 0.032, 0.032, 0.024, 0.011, 0.013);
    const stache = sdCapsule(ax, y, z, 0.002, 0.042, 0.049, 0.026, 0.036, 0.041, 0.0088, 0.0062);
    const beardCore = sdEllipsoid(x, y, z, 0, 0.020, 0.032, 0.033, 0.030, 0.026);
    const beardTip = sdEllipsoid(x, y, z, 0, 0.002, 0.033, 0.022, 0.018, 0.018);
    let dHair = smin(smin(rearHair, sideburn, 0.012), smin(beardCore, beardTip, 0.014), 0.014);
    dHair = smin(dHair, stache, 0.007);
    dHair = smin(dHair, brow, 0.004);
    // Fine sculpted hair/beard lock grooves carved directly into the SDF!
    const beardGroove = Math.sin(x * 185.0 + y * 30.0) * 0.0014 + (fbm2D(x * 48.0, y * 48.0 + z * 42.0, 2, 731) - 0.5) * 0.0028;
    dHair -= beardGroove;

    let dAll = smin(dFace, dEye, 0.002);
    dAll = smin(dAll, dHair, 0.005);
    return { dAll, dFace, dEye, dHair };
  };

  return buildSDFSurfaceNetsGeometry({
    min: [-0.060, -0.026, -0.060],
    max: [ 0.060,  0.120,  0.072],
    res: [38, 42, 38],
    smoothIterations: 2,
    evalSDF: (x, y, z) => evalHead(x, y, z).dAll,
    evalColor: (x, y, z, _nx, ny, nz) => {
      const p = evalHead(x, y, z);
      const ao = 0.72 + 0.30 * Math.max(0, ny * 0.55 + nz * 0.25 + 0.35);
      const micro = 0.92 + 0.14 * fbm2D(x * 58.0 + 1.3, y * 58.0 + z * 58.0, 2, 743);

      // Crisp smooth dark eye iris
      if (p.dEye < p.dFace + 0.0012 && p.dEye < p.dHair) {
        return [cEye[0], cEye[1], cEye[2]];
      }
      // Smooth blend between face skin and weathered silver hair/beard
      const tHair = Math.max(0, Math.min(1, (p.dFace - p.dHair) * 260.0 + 0.5));
      // Warm rosy flush across cheeks & nose tip
      const cheekDist = Math.hypot(Math.abs(x) - 0.022, (y - 0.049) * 1.2, (z - 0.040) * 1.1);
      const noseDist = Math.hypot(x, y - 0.053, z - 0.054);
      const blush = Math.max(
        Math.max(0, 1 - cheekDist / 0.022) * 0.55,
        Math.max(0, 1 - noseDist / 0.017) * 0.65
      );
      const sr = (cSkin[0] + (cCheek[0] - cSkin[0]) * blush) * ao * micro;
      const sg = (cSkin[1] + (cCheek[1] - cSkin[1]) * blush) * ao * micro;
      const sb = (cSkin[2] + (cCheek[2] - cSkin[2]) * blush) * ao * micro;

      // Weathered silver hair with darker shadow under beard & chin
      const lockShade = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(x * 185.0 + y * 30.0));
      const hMix = Math.max(0, Math.min(1, lockShade * (0.55 + 0.45 * Math.max(0, ny + 0.35))));
      const hr = (cHairShade[0] + (cHair[0] - cHairShade[0]) * hMix) * ao;
      const hg = (cHairShade[1] + (cHair[1] - cHairShade[1]) * hMix) * ao;
      const hb = (cHairShade[2] + (cHair[2] - cHairShade[2]) * hMix) * ao;

      return [
        sr + (hr - sr) * tHair,
        sg + (hg - sg) * tHair,
        sb + (hb - sb) * tHair,
      ];
    },
  });
}

function buildSculptedCapGeometry(): THREE.BufferGeometry {
  const cCap = hexToLinearRGB(0x56412f);
  const cCapDark = hexToLinearRGB(0x3a2b1d);

  const evalCap = (x: number, y: number, z: number) => {
    // Organic puffed British country tweed flat cap with curved peak brim!
    const crown = sdEllipsoid(x, y, z, 0, 0.012, -0.002, 0.050, 0.024, 0.057);
    const dome = sdEllipsoid(x, y, z, 0, 0.018, -0.008, 0.043, 0.018, 0.046);
    const brim = sdEllipsoid(x, y, z, 0, -0.002 - Math.max(0, z - 0.025) * 0.22, 0.042, 0.041, 0.0062, 0.030);
    const button = sdEllipsoid(x, y, z, 0, 0.035, -0.005, 0.007, 0.004, 0.007);
    // Hollow underside gently so cap hugs the head naturally
    const innerCut = sdEllipsoid(x, y, z, 0, -0.014, -0.004, 0.041, 0.020, 0.043);
    let dCap = smin(smin(crown, dome, 0.014), brim, 0.008);
    dCap = smin(dCap, button, 0.003);
    dCap = smax(dCap, -innerCut, 0.006);
    // Subtle cloth tweed crease ripples
    dCap += (fbm2D(x * 42.0 + 3.1, z * 42.0 + y * 30.0, 2, 757) - 0.5) * 0.0018;
    return { dCap, brim };
  };

  return buildSDFSurfaceNetsGeometry({
    min: [-0.060, -0.022, -0.068],
    max: [ 0.060,  0.046,  0.080],
    res: [32, 20, 34],
    smoothIterations: 2,
    evalSDF: (x, y, z) => evalCap(x, y, z).dCap,
    evalColor: (x, y, z, _nx, ny) => {
      const { brim } = evalCap(x, y, z);
      const isTrim = brim < 0.004 || y < 0.002 ? 0.65 : 0.0;
      const weave = 0.84 + 0.24 * fbm2D(x * 95.0, z * 95.0 + y * 60.0, 2, 761);
      const ao = 0.72 + 0.30 * Math.max(0, ny * 0.65 + 0.35);
      const r = (cCap[0] + (cCapDark[0] - cCap[0]) * isTrim) * weave * ao;
      const g = (cCap[1] + (cCapDark[1] - cCap[1]) * isTrim) * weave * ao;
      const b = (cCap[2] + (cCapDark[2] - cCap[2]) * isTrim) * weave * ao;
      return [r, g, b];
    },
  });
}

function buildSculptedUpperBodyGeometry(): THREE.BufferGeometry {
  const cCardigan = hexToLinearRGB(0x364d3b);
  const cTrim = hexToLinearRGB(0x253629);
  const cShirt = hexToLinearRGB(0xd9cab2);
  const cScarf = hexToLinearRGB(0x7e2d23);
  const cStripe = hexToLinearRGB(0xba8436);
  const cSkin = hexToLinearRGB(0xc4865e);

  const evalUpper = (x: number, y: number, z: number) => {
    // 1. Continuous reclining torso with natural sloping shoulders (smin-blended -> ZERO shoulder ball seams!)
    const belly = sdEllipsoid(x, y, z, 0, 0.258, -0.026, 0.072, 0.060, 0.056);
    const chest = sdEllipsoid(x, y, z, 0, 0.332, -0.044, 0.075, 0.060, 0.052);
    const hemFlare = sdEllipsoid(x, y, z, 0, 0.214, -0.018, 0.076, 0.028, 0.060);
    // Natural trapezius / sloping collarbones flowing smoothly from neck into upper arms!
    const trapL = sdCapsule(x, y, z, -0.018, 0.388, -0.044, -0.072, 0.358, -0.044, 0.026, 0.026);
    const trapR = sdCapsule(x, y, z,  0.018, 0.388, -0.044,  0.072, 0.358, -0.044, 0.026, 0.026);
    let dCoat = smin(smin(belly, chest, 0.032), hemFlare, 0.022);
    dCoat = smin(dCoat, smin(trapL, trapR, 0.018), 0.026);

    // 2. Left arm flowing SEAMLESSLY from sloped shoulder -> elbow -> forearm -> wrist along wooden armrest!
    const lUpper = sdCapsule(x, y, z, -0.068, 0.356, -0.044, -0.102, 0.290, -0.022, 0.027, 0.022);
    const lFore  = sdCapsule(x, y, z, -0.102, 0.290, -0.022, -0.102, 0.281,  0.068, 0.021, 0.0165);
    const lArm = smin(lUpper, lFore, 0.018);

    // 3. Right arm flowing SEAMLESSLY from sloped shoulder -> elbow on armrest -> forearm rising to cradle pipe!
    const rUpper = sdCapsule(x, y, z, 0.068, 0.356, -0.044, 0.100, 0.292, -0.022, 0.027, 0.022);
    const rFore  = sdCapsule(x, y, z, 0.100, 0.292, -0.022, 0.058, 0.334,  0.070, 0.021, 0.0165);
    const rArm = smin(rUpper, rFore, 0.018);

    dCoat = smin(dCoat, lArm, 0.028); // Generous organic smin shoulder blend!
    dCoat = smin(dCoat, rArm, 0.028);
    // Subtle natural knit wool drape folds carved into sweater!
    const fold = (fbm2D(x * 34.0 + 4.2, y * 38.0 + z * 34.0, 2, 769) - 0.5) * 0.0034
      + Math.sin(y * 78.0 + x * 24.0) * 0.0012;
    dCoat -= fold;

    // 4. Sculpted hands blended organically right out of the wrists (ZERO ball-on-stick hands!)
    const lPalm = sdEllipsoid(x, y, z, -0.101, 0.277, 0.084, 0.0155, 0.0125, 0.0185);
    const lThumb = sdCapsule(x, y, z, -0.092, 0.279, 0.078, -0.085, 0.279, 0.091, 0.0055, 0.0045);
    const lFingers = sdCapsule(x, y, z, -0.106, 0.274, 0.094, -0.095, 0.264, 0.096, 0.0078, 0.0070);
    const lHand = smin(smin(lPalm, lThumb, 0.006), lFingers, 0.007);

    const rPalm = sdEllipsoid(x, y, z, 0.050, 0.340, 0.082, 0.0155, 0.0135, 0.0170);
    const rThumb = sdCapsule(x, y, z, 0.056, 0.348, 0.078, 0.048, 0.351, 0.091, 0.0055, 0.0045);
    const rFingers = sdCapsule(x, y, z, 0.046, 0.334, 0.092, 0.054, 0.340, 0.095, 0.0080, 0.0072);
    const rHand = smin(smin(rPalm, rThumb, 0.006), rFingers, 0.007);
    const dHand = Math.min(lHand, rHand);

    // 5. Cream linen shirt V-neck & cozy draped wool scarf hugging collar & chest smoothly!
    const dShirt = sdEllipsoid(x, y, z, 0, 0.362, -0.002, 0.024, 0.036, 0.015);
    const scarfRingL = sdCapsule(x, y, z, -0.036, 0.392, -0.036, 0.0, 0.386, -0.006, 0.015, 0.015);
    const scarfRingR = sdCapsule(x, y, z,  0.036, 0.392, -0.036, 0.0, 0.386, -0.006, 0.015, 0.015);
    const scarfBack  = sdCapsule(x, y, z, -0.036, 0.394, -0.038, 0.036, 0.394, -0.038, 0.015, 0.015);
    const scarfTail1 = sdCapsule(x, y, z, -0.024, 0.386, -0.006, -0.030, 0.332, 0.022, 0.014, 0.013);
    const scarfTail2 = sdCapsule(x, y, z, -0.030, 0.332,  0.022, -0.024, 0.278, 0.031, 0.013, 0.011);
    let dScarf = smin(smin(scarfRingL, scarfRingR, 0.010), scarfBack, 0.010);
    dScarf = smin(dScarf, smin(scarfTail1, scarfTail2, 0.010), 0.010);

    let dAll = smin(dCoat, dHand, 0.010); // Smooth wrist-to-hand transition!
    dAll = smin(dAll, dShirt, 0.006);
    dAll = smin(dAll, dScarf, 0.008);
    return { dAll, dCoat, dHand, dShirt, dScarf };
  };

  return buildSDFSurfaceNetsGeometry({
    min: [-0.138, 0.175, -0.120],
    max: [ 0.138, 0.422,  0.125],
    res: [44, 44, 40],
    smoothIterations: 2,
    evalSDF: (x, y, z) => evalUpper(x, y, z).dAll,
    evalColor: (x, y, z, _nx, ny, nz) => {
      const p = evalUpper(x, y, z);
      const ao = 0.72 + 0.30 * Math.max(0, ny * 0.55 + nz * 0.25 + 0.35);
      const knit = 0.86 + 0.22 * fbm2D(x * 78.0 + 2.1, y * 78.0 + z * 78.0, 2, 773);

      // Select dominant region smoothly
      let col = cCardigan;
      let dMin = p.dCoat;
      if (p.dScarf < dMin) {
        dMin = p.dScarf;
        // Woven golden-ochre stripe near bottom of hanging scarf tail!
        const isStripe = y > 0.286 && y < 0.299 && z > 0.018 && x < -0.006;
        col = isStripe ? cStripe : cScarf;
      }
      if (p.dShirt < dMin) {
        dMin = p.dShirt;
        col = cShirt;
      }
      if (p.dHand < dMin) {
        dMin = p.dHand;
        col = cSkin;
      }

      // Dark ribbed cuffs at wrists, waist hem & center cardigan button placket
      if (col === cCardigan) {
        const isLCuff = x < -0.08 && z > 0.052 && z < 0.072;
        const isRCuff = x > 0.042 && y > 0.318 && z > 0.056 && z < 0.074;
        const isHem = y < 0.224;
        const isPlacket = Math.abs(x) < 0.009 && z > 0.012 && y < 0.345;
        if (isLCuff || isRCuff || isHem || isPlacket) col = cTrim;
      }

      const k = ao * (col === cSkin ? (0.94 + 0.10 * knit) : knit);
      return [col[0] * k, col[1] * k, col[2] * k];
    },
  });
}

function buildSculptedLowerBodyGeometry(): THREE.BufferGeometry {
  const cPants = hexToLinearRGB(0x3a3027);
  const cBoot = hexToLinearRGB(0x281810);
  const cSole = hexToLinearRGB(0x160f0b);

  const evalLower = (x: number, y: number, z: number) => {
    const pelvis = sdEllipsoid(x, y, z, 0, 0.202, -0.010, 0.072, 0.040, 0.060);

    // Relaxed asymmetrical seated legs (left slightly forward, right tucked gently back)
    const lThigh = sdCapsule(x, y, z, -0.038, 0.202, -0.010, -0.048, 0.192, 0.104, 0.033, 0.026);
    const lShin  = sdCapsule(x, y, z, -0.048, 0.192,  0.104, -0.052, 0.066, 0.136, 0.025, 0.020);
    const lLeg = smin(lThigh, lShin, 0.016);

    const rThigh = sdCapsule(x, y, z, 0.038, 0.202, -0.010, 0.050, 0.190, 0.096, 0.033, 0.026);
    const rShin  = sdCapsule(x, y, z, 0.050, 0.190,  0.096, 0.046, 0.064, 0.114, 0.025, 0.020);
    const rLeg = smin(rThigh, rShin, 0.016);

    let dPants = smin(smin(pelvis, lLeg, 0.020), rLeg, 0.020);
    // Subtle tweed trouser crease folds
    dPants -= (fbm2D(x * 36.0 + 1.1, y * 40.0 + z * 36.0, 2, 787) - 0.5) * 0.0026;

    // Sculpted cobbled leather ankle boots with rounded toe boxes & heels
    const lBoot = smin(
      sdEllipsoid(x, y, z, -0.052, 0.048, 0.146, 0.022, 0.019, 0.032),
      sdCapsule(x, y, z, -0.052, 0.045, 0.132, -0.052, 0.042, 0.172, 0.019, 0.016),
      0.010
    );
    const rBoot = smin(
      sdEllipsoid(x, y, z, 0.047, 0.046, 0.124, 0.022, 0.019, 0.032),
      sdCapsule(x, y, z, 0.046, 0.043, 0.110, 0.050, 0.040, 0.150, 0.019, 0.016),
      0.010
    );
    const dBoot = Math.min(lBoot, rBoot);
    const dAll = smin(dPants, dBoot, 0.006);
    return { dAll, dPants, dBoot };
  };

  return buildSDFSurfaceNetsGeometry({
    min: [-0.105, 0.015, -0.085],
    max: [ 0.105, 0.255,  0.205],
    res: [36, 36, 36],
    smoothIterations: 2,
    evalSDF: (x, y, z) => evalLower(x, y, z).dAll,
    evalColor: (x, y, z, _nx, ny) => {
      const p = evalLower(x, y, z);
      const ao = 0.72 + 0.30 * Math.max(0, ny * 0.6 + 0.4);
      const weave = 0.88 + 0.18 * fbm2D(x * 74.0, y * 74.0 + z * 74.0, 2, 797);
      const isBoot = p.dBoot < p.dPants;
      const col = isBoot ? (y < 0.036 ? cSole : cBoot) : cPants;
      const k = ao * (isBoot ? 1.0 : weave);
      return [col[0] * k, col[1] * k, col[2] * k];
    },
  });
}

function buildSculptedCushionGeometry(): THREE.BufferGeometry {
  const cCush = hexToLinearRGB(0x883529);
  const cTuft = hexToLinearRGB(0x5c2119);

  const evalCush = (x: number, y: number, z: number) => {
    const seatPad = sdRoundBox(x, y, z, 0, 0.178, 0.002, 0.102, 0.020, 0.095, 0.018);
    const lumbar = sdRoundBox(x, y, z, 0, 0.258, -0.090, 0.090, 0.062, 0.022, 0.018);
    let d = smin(seatPad, lumbar, 0.016);
    // Soft quilted button-tuft dimple & fabric wrinkles
    const tuft = Math.sin(x * 48.0) * Math.sin(z * 48.0) * 0.0025;
    d += tuft;
    return d;
  };

  return buildSDFSurfaceNetsGeometry({
    min: [-0.120, 0.148, -0.126],
    max: [ 0.120, 0.335,  0.115],
    res: [28, 24, 28],
    smoothIterations: 2,
    evalSDF: evalCush,
    evalColor: (x, y, z, _nx, ny) => {
      const ao = 0.72 + 0.30 * Math.max(0, ny * 0.6 + 0.4);
      const tuftShade = 0.5 + 0.5 * Math.sin(x * 48.0) * Math.sin(z * 48.0);
      const k = (0.85 + 0.20 * fbm2D(x * 64.0, z * 64.0 + y * 64.0, 2, 811)) * ao;
      return [
        (cTuft[0] + (cCush[0] - cTuft[0]) * (0.55 + 0.45 * tuftShade)) * k,
        (cTuft[1] + (cCush[1] - cTuft[1]) * (0.55 + 0.45 * tuftShade)) * k,
        (cTuft[2] + (cCush[2] - cTuft[2]) * (0.55 + 0.45 * tuftShade)) * k,
      ];
    },
  });
}

function buildSeatedGrandfather(
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T
): VillagerRig {
  const g = new THREE.Group();
  g.name = 'seatedVillager';

  // Tactile woven-wool micro-bump shared by the sculpted organic SDF meshes
  const woolBump = track(textures.rockBump.clone());
  woolBump.wrapS = THREE.RepeatWrapping;
  woolBump.wrapT = THREE.RepeatWrapping;
  woolBump.repeat.set(5, 5);
  woolBump.needsUpdate = true;

  const sculptedClothMat = track(new THREE.MeshStandardMaterial({
    vertexColors: true,
    bumpMap: woolBump,
    bumpScale: 0.008,
    roughness: 0.88,
    metalness: 0.01,
  }));
  const sculptedHeadMat = track(new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.78,
    metalness: 0.01,
  }));
  const matBrass = track(new THREE.MeshStandardMaterial({ color: 0xc99a44, roughness: 0.26, metalness: 0.86 }));
  const matPipe = track(new THREE.MeshStandardMaterial({ color: 0x3b1f12, roughness: 0.40, metalness: 0.05 }));
  const matPipeEmber = track(new THREE.MeshStandardMaterial({
    color: 0x552208,
    emissive: new THREE.Color(0xff5a18),
    emissiveIntensity: 1.4,
    roughness: 0.8,
  }));

  // 1. Seamless sculpted SDF Lower Body (relaxed asymmetrical trousers & boots)
  const lowerMesh = new THREE.Mesh(track(buildSculptedLowerBodyGeometry()), sculptedClothMat);
  lowerMesh.name = 'villagerLowerBodySDF';
  lowerMesh.castShadow = true;
  lowerMesh.receiveShadow = true;
  g.add(lowerMesh);

  // 2. Seamless sculpted SDF Upper Body (sloped shoulders, wool cardigan, knit scarf, curved sleeves & hands)
  const upperMesh = new THREE.Mesh(track(buildSculptedUpperBodyGeometry()), sculptedClothMat);
  upperMesh.name = 'villagerUpperBodySDF';
  upperMesh.castShadow = true;
  upperMesh.receiveShadow = true;
  g.add(upperMesh);

  // 3. Bespoke carved briarwood smoking pipe cradled inside his sculpted right hand!
  const pipeCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.044, 0.349, 0.072),
    new THREE.Vector3(0.049, 0.340, 0.092),
    new THREE.Vector3(0.054, 0.330, 0.114),
    new THREE.Vector3(0.056, 0.336, 0.126),
  ]);
  const pipeStem = new THREE.Mesh(track(new THREE.TubeGeometry(pipeCurve, 10, 0.0033, 6, false)), matPipe);
  g.add(pipeStem);
  const bowlProfile = [
    new THREE.Vector2(0.001, -0.011),
    new THREE.Vector2(0.0075, -0.010),
    new THREE.Vector2(0.0105, -0.002),
    new THREE.Vector2(0.0100,  0.011),
    new THREE.Vector2(0.0072,  0.011),
    new THREE.Vector2(0.0070,  0.006),
    new THREE.Vector2(0.001,   0.006),
  ];
  const pipeBowl = new THREE.Mesh(track(new THREE.LatheGeometry(bowlProfile, 12)), matPipe);
  pipeBowl.position.set(0.056, 0.346, 0.128);
  pipeBowl.rotation.x = 0.18;
  pipeBowl.castShadow = true;
  g.add(pipeBowl);
  const emberGeo = track(new THREE.CircleGeometry(0.0068, 10));
  emberGeo.rotateX(-Math.PI / 2 + 0.18);
  const pipeEmber = new THREE.Mesh(emberGeo, matPipeEmber);
  pipeEmber.position.set(0.056, 0.354, 0.129);
  g.add(pipeEmber);

  // 4. Sculpted High-Res Head SDF + Sculpted Tweed Flat Cap SDF + Thin Wire Brass Spectacles!
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.400, -0.038);

  const headMesh = new THREE.Mesh(track(buildSculptedHeadGeometry()), sculptedHeadMat);
  headMesh.name = 'villagerHeadSDF';
  headMesh.castShadow = true;
  headMesh.receiveShadow = true;
  headGroup.add(headMesh);

  const capMesh = new THREE.Mesh(track(buildSculptedCapGeometry()), sculptedClothMat);
  capMesh.name = 'villagerCapSDF';
  capMesh.position.set(0, 0.090, 0.004);
  capMesh.rotation.set(-0.14, 0.06, -0.05);
  capMesh.castShadow = true;
  capMesh.receiveShadow = true;
  headGroup.add(capMesh);

  // Delicate wire-rim brass reading spectacles perched on his sculpted nose!
  const lensRimGeo = track(new THREE.TorusGeometry(0.0102, 0.0013, 6, 16));
  const wireGeo = track(new THREE.CylinderGeometry(0.0011, 0.0011, 1.0, 6));
  const addWire = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    const m = new THREE.Mesh(wireGeo, matBrass);
    m.position.set((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
    m.scale.set(1, len, 1);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
    headGroup.add(m);
  };
  for (const sx of [-1, 1]) {
    const rim = new THREE.Mesh(lensRimGeo, matBrass);
    rim.position.set(sx * 0.0155, 0.065, 0.050);
    rim.rotation.y = sx * 0.16;
    headGroup.add(rim);
    addWire(sx * 0.025, 0.066, 0.048, sx * 0.041, 0.063, 0.003);
  }
  addWire(-0.005, 0.066, 0.051, 0.005, 0.066, 0.051);

  g.add(headGroup);

  return { group: g, headGroup, pipeEmberMat: matPipeEmber, pipeEmber };
}

/**
 * Driving-pose Upper Body SDF for the beloved Grandfather inside the Steam Locomotive Cab:
 * - Outer (+X) arm rests comfortably along the open mahogany cab windowsill
 * - Inner (-X) arm reaches forward-inward with sculpted fingers gripping the brass steam throttle lever!
 */
function buildSculptedEngineerUpperBodyGeometry(): THREE.BufferGeometry {
  const cCardigan = hexToLinearRGB(0x3a5240);
  const cTrim = hexToLinearRGB(0x253629);
  const cShirt = hexToLinearRGB(0xd9cab2);
  const cScarf = hexToLinearRGB(0x7e2d23);
  const cStripe = hexToLinearRGB(0xba8436);
  const cSkin = hexToLinearRGB(0xc4865e);

  const evalUpper = (x: number, y: number, z: number) => {
    // 1. Alert upright driving torso leaning slightly forward toward the controls & open window
    const belly = sdEllipsoid(x, y, z, 0.004, 0.258, -0.020, 0.072, 0.060, 0.056);
    const chest = sdEllipsoid(x, y, z, 0.006, 0.334, -0.034, 0.075, 0.060, 0.052);
    const hemFlare = sdEllipsoid(x, y, z, 0.002, 0.214, -0.014, 0.076, 0.028, 0.060);
    const trapL = sdCapsule(x, y, z, -0.016, 0.390, -0.036, -0.070, 0.358, -0.036, 0.026, 0.026);
    const trapR = sdCapsule(x, y, z,  0.022, 0.390, -0.036,  0.076, 0.358, -0.034, 0.026, 0.026);
    let dCoat = smin(smin(belly, chest, 0.032), hemFlare, 0.022);
    dCoat = smin(dCoat, smin(trapL, trapR, 0.018), 0.026);

    // 2. Outer (+X) arm: elbow out on the open cab windowsill, forearm & hand resting comfortably forward!
    const outUpper = sdCapsule(x, y, z, 0.072, 0.356, -0.034, 0.118, 0.292, -0.006, 0.027, 0.022);
    const outFore  = sdCapsule(x, y, z, 0.118, 0.292, -0.006, 0.128, 0.278,  0.082, 0.021, 0.0165);
    const outArm = smin(outUpper, outFore, 0.018);

    // 3. Inner (-X) arm: reaching forward-inward to firmly grip the shiny brass steam throttle lever!
    const inUpper = sdCapsule(x, y, z, -0.068, 0.356, -0.036, -0.095, 0.308,  0.034, 0.027, 0.022);
    const inFore  = sdCapsule(x, y, z, -0.095, 0.308,  0.034, -0.082, 0.358,  0.132, 0.021, 0.0165);
    const inArm = smin(inUpper, inFore, 0.018);

    dCoat = smin(dCoat, outArm, 0.026);
    dCoat = smin(dCoat, inArm, 0.026);
    const fold = (fbm2D(x * 34.0 + 4.2, y * 38.0 + z * 34.0, 2, 769) - 0.5) * 0.0034
      + Math.sin(y * 78.0 + x * 24.0) * 0.0012;
    dCoat -= fold;

    // 4. Sculpted hands: outer hand relaxed along windowsill, inner hand curled cleanly around the brass throttle!
    const outPalm = sdEllipsoid(x, y, z, 0.129, 0.274, 0.098, 0.0155, 0.0125, 0.0185);
    const outFingers = sdCapsule(x, y, z, 0.132, 0.270, 0.108, 0.126, 0.260, 0.112, 0.0080, 0.0070);
    const outHand = smin(outPalm, outFingers, 0.007);

    const inPalm = sdEllipsoid(x, y, z, -0.080, 0.362, 0.146, 0.0170, 0.0150, 0.0165);
    const inThumb = sdCapsule(x, y, z, -0.072, 0.372, 0.140, -0.066, 0.374, 0.156, 0.0058, 0.0048);
    const inHand = smin(inPalm, inThumb, 0.006);
    const dHand = Math.min(outHand, inHand);

    // 5. Cream linen shirt V-neck & signature crimson-and-gold knit wool scarf!
    const dShirt = sdEllipsoid(x, y, z, 0.004, 0.362, 0.006, 0.024, 0.036, 0.015);
    const scarfRingL = sdCapsule(x, y, z, -0.034, 0.392, -0.030, 0.004, 0.386,  0.002, 0.015, 0.015);
    const scarfRingR = sdCapsule(x, y, z,  0.040, 0.392, -0.030, 0.004, 0.386,  0.002, 0.015, 0.015);
    const scarfBack  = sdCapsule(x, y, z, -0.034, 0.394, -0.032, 0.040, 0.394, -0.032, 0.015, 0.015);
    const scarfTail1 = sdCapsule(x, y, z, -0.018, 0.386,  0.002, -0.024, 0.332,  0.030, 0.014, 0.013);
    const scarfTail2 = sdCapsule(x, y, z, -0.024, 0.332,  0.030, -0.018, 0.278,  0.038, 0.013, 0.011);
    let dScarf = smin(smin(scarfRingL, scarfRingR, 0.010), scarfBack, 0.010);
    dScarf = smin(dScarf, smin(scarfTail1, scarfTail2, 0.010), 0.010);

    let dAll = smin(dCoat, dHand, 0.010);
    dAll = smin(dAll, dShirt, 0.006);
    dAll = smin(dAll, dScarf, 0.008);
    return { dAll, dCoat, dHand, dShirt, dScarf };
  };

  return buildSDFSurfaceNetsGeometry({
    min: [-0.132, 0.175, -0.115],
    max: [ 0.165, 0.422,  0.178],
    res: [44, 42, 44],
    smoothIterations: 2,
    evalSDF: (x, y, z) => evalUpper(x, y, z).dAll,
    evalColor: (x, y, z, _nx, ny, nz) => {
      const p = evalUpper(x, y, z);
      const ao = 0.76 + 0.28 * Math.max(0, ny * 0.55 + nz * 0.25 + 0.35);
      const knit = 0.86 + 0.22 * fbm2D(x * 78.0 + 2.1, y * 78.0 + z * 78.0, 2, 773);

      let col = cCardigan;
      let dMin = p.dCoat;
      if (p.dScarf < dMin) {
        dMin = p.dScarf;
        const isStripe = y > 0.286 && y < 0.299 && z > 0.024 && x < 0.0;
        col = isStripe ? cStripe : cScarf;
      }
      if (p.dShirt < dMin) {
        dMin = p.dShirt;
        col = cShirt;
      }
      if (p.dHand < dMin) {
        dMin = p.dHand;
        col = cSkin;
      }

      if (col === cCardigan) {
        const isOutCuff = x > 0.110 && z > 0.068 && z < 0.088;
        const isInCuff = x < -0.064 && z > 0.118 && z < 0.136;
        const isHem = y < 0.224;
        const isPlacket = Math.abs(x - 0.004) < 0.009 && z > 0.018 && y < 0.345;
        if (isOutCuff || isInCuff || isHem || isPlacket) col = cTrim;
      }

      const k = ao * (col === cSkin ? (0.94 + 0.10 * knit) : knit);
      return [col[0] * k, col[1] * k, col[2] * k];
    },
  });
}

/**
 * Builds our iconic handcrafted Grandfather seated as the Steam Locomotive Engineer!
 * Shares his exact sculpted bearded face, brass reading spectacles, tweed flat cap, crimson knit scarf
 * & glowing briar pipe (tucked merrily in the corner of his mouth so both hands can drive the train!).
 */
export function buildTrainEngineerGrandfather(
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T
): VillagerRig {
  const g = new THREE.Group();
  g.name = 'trainEngineerGrandfather';

  const woolBump = track(textures.rockBump.clone());
  woolBump.wrapS = THREE.RepeatWrapping;
  woolBump.wrapT = THREE.RepeatWrapping;
  woolBump.repeat.set(5, 5);
  woolBump.needsUpdate = true;

  const sculptedClothMat = track(new THREE.MeshStandardMaterial({
    vertexColors: true,
    bumpMap: woolBump,
    bumpScale: 0.008,
    roughness: 0.88,
    metalness: 0.01,
  }));
  const sculptedHeadMat = track(new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.78,
    metalness: 0.01,
  }));
  const matBrass = track(new THREE.MeshStandardMaterial({ color: 0xd4a44a, roughness: 0.26, metalness: 0.86 }));
  const matPipe = track(new THREE.MeshStandardMaterial({ color: 0x3b1f12, roughness: 0.40, metalness: 0.05 }));
  const matPipeEmber = track(new THREE.MeshStandardMaterial({
    color: 0x552208,
    emissive: new THREE.Color(0xff5a18),
    emissiveIntensity: 1.5,
    roughness: 0.8,
  }));

  // 1. Seated tweed trousers & cobbled boots planted on the locomotive cab deck
  const lowerMesh = new THREE.Mesh(track(buildSculptedLowerBodyGeometry()), sculptedClothMat);
  lowerMesh.name = 'engineerLowerBodySDF';
  lowerMesh.castShadow = false;
  lowerMesh.receiveShadow = true;
  g.add(lowerMesh);

  // 2. Driving-pose cardigan upper body (outer arm on open windowsill, inner hand gripping brass throttle!)
  const upperMesh = new THREE.Mesh(track(buildSculptedEngineerUpperBodyGeometry()), sculptedClothMat);
  upperMesh.name = 'engineerUpperBodySDF';
  upperMesh.castShadow = false;
  upperMesh.receiveShadow = true;
  g.add(upperMesh);

  // 3. Iconic High-Res Sculpted Bearded Head + Tweed Flat Cap + Brass Spectacles + Briar Pipe in Mouth!
  const headGroup = new THREE.Group();
  headGroup.position.set(0.006, 0.400, -0.032);

  const headMesh = new THREE.Mesh(track(buildSculptedHeadGeometry()), sculptedHeadMat);
  headMesh.name = 'engineerHeadSDF';
  headMesh.castShadow = false;
  headMesh.receiveShadow = true;
  headGroup.add(headMesh);

  const capMesh = new THREE.Mesh(track(buildSculptedCapGeometry()), sculptedClothMat);
  capMesh.name = 'engineerCapSDF';
  capMesh.position.set(0, 0.090, 0.004);
  capMesh.rotation.set(-0.12, 0.06, -0.04);
  headGroup.add(capMesh);

  // Thin wire-rim brass spectacles perched on his nose
  const lensRimGeo = track(new THREE.TorusGeometry(0.0102, 0.0013, 6, 16));
  const wireGeo = track(new THREE.CylinderGeometry(0.0011, 0.0011, 1.0, 6));
  const addWire = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    const m = new THREE.Mesh(wireGeo, matBrass);
    m.position.set((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
    m.scale.set(1, len, 1);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
    headGroup.add(m);
  };
  for (const sx of [-1, 1]) {
    const rim = new THREE.Mesh(lensRimGeo, matBrass);
    rim.position.set(sx * 0.0155, 0.065, 0.050);
    rim.rotation.y = sx * 0.16;
    headGroup.add(rim);
    addWire(sx * 0.025, 0.066, 0.048, sx * 0.041, 0.063, 0.003);
  }
  addWire(-0.005, 0.066, 0.051, 0.005, 0.066, 0.051);

  // Carved briarwood smoking pipe held jauntily in the corner of his smiling bearded mouth!
  const pipeCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.010, 0.036, 0.046),
    new THREE.Vector3(0.022, 0.030, 0.066),
    new THREE.Vector3(0.032, 0.024, 0.086),
    new THREE.Vector3(0.035, 0.030, 0.095),
  ]);
  const pipeStem = new THREE.Mesh(track(new THREE.TubeGeometry(pipeCurve, 10, 0.0028, 6, false)), matPipe);
  headGroup.add(pipeStem);
  const bowlProfile = [
    new THREE.Vector2(0.001, -0.0095),
    new THREE.Vector2(0.0068, -0.0085),
    new THREE.Vector2(0.0092, -0.002),
    new THREE.Vector2(0.0088,  0.0095),
    new THREE.Vector2(0.0062,  0.0095),
    new THREE.Vector2(0.0060,  0.005),
    new THREE.Vector2(0.001,   0.005),
  ];
  const pipeBowl = new THREE.Mesh(track(new THREE.LatheGeometry(bowlProfile, 12)), matPipe);
  pipeBowl.position.set(0.035, 0.039, 0.096);
  pipeBowl.rotation.set(0.14, 0, -0.10);
  headGroup.add(pipeBowl);
  const emberGeo = track(new THREE.CircleGeometry(0.0058, 10));
  emberGeo.rotateX(-Math.PI / 2 + 0.14);
  const pipeEmber = new THREE.Mesh(emberGeo, matPipeEmber);
  pipeEmber.position.set(0.035, 0.046, 0.097);
  headGroup.add(pipeEmber);

  g.add(headGroup);

  return { group: g, headGroup, pipeEmberMat: matPipeEmber, pipeEmber };
}

/**
 * Handcrafted oiled-walnut Windsor rocking chair with beveled twin crescent rockers,
 * contoured saddle seat, tufted crimson wool cushion, turned baluster spindles,
 * steam-bent arched crest rail & scrolled armrests!
 */
function buildRockingChair(
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T
): THREE.Group {
  const g = new THREE.Group();
  g.name = 'woodenRockingChair';

  const chairWoodMat = track(new THREE.MeshStandardMaterial({
    color: 0xb88958,
    map: textures.woodColor,
    bumpMap: textures.woodBump,
    bumpScale: 0.045,
    roughness: 0.58,
    metalness: 0.03,
  }));

  const woodGroup = new THREE.Group();

  // 1. Twin beveled crescent rockers with graceful upturned tips resting at y = 0
  const rockerShape = new THREE.Shape();
  const rSegs = 20;
  const rLen = 0.40;
  for (let i = 0; i <= rSegs; i++) {
    const t = (i / rSegs) * 2 - 1;
    const rz = t * rLen * 0.5;
    const ry = t * t * 0.072;
    if (i === 0) rockerShape.moveTo(rz, ry);
    else rockerShape.lineTo(rz, ry);
  }
  for (let i = rSegs; i >= 0; i--) {
    const t = (i / rSegs) * 2 - 1;
    const rz = t * rLen * 0.5;
    const thick = 0.024 - Math.pow(Math.abs(t), 2.5) * 0.008;
    const ry = t * t * 0.072 + thick;
    rockerShape.lineTo(rz, ry);
  }
  rockerShape.closePath();
  const rockerGeo = track(new THREE.ExtrudeGeometry(rockerShape, {
    depth: 0.016,
    bevelEnabled: true,
    bevelThickness: 0.003,
    bevelSize: 0.003,
    bevelSegments: 2,
  }));
  rockerGeo.rotateY(-Math.PI / 2);
  rockerGeo.translate(0.008, 0, 0);

  for (const sx of [-0.108, 0.108]) {
    const rocker = new THREE.Mesh(rockerGeo, chairWoodMat);
    rocker.position.set(sx, 0.0, 0.0);
    woodGroup.add(rocker);
  }

  // 2. Sculpted rounded wooden saddle seat (beveled ExtrudeGeometry, ZERO boxy sharp corners!)
  const seatShape = new THREE.Shape();
  const sw = 0.118, sd = 0.112, cr = 0.028;
  seatShape.moveTo(-sw + cr, -sd);
  seatShape.lineTo(sw - cr, -sd);
  seatShape.quadraticCurveTo(sw, -sd, sw, -sd + cr);
  seatShape.lineTo(sw, sd - cr);
  seatShape.quadraticCurveTo(sw, sd, sw - cr, sd);
  seatShape.lineTo(-sw + cr, sd);
  seatShape.quadraticCurveTo(-sw, sd, -sw, sd - cr);
  seatShape.lineTo(-sw, -sd + cr);
  seatShape.quadraticCurveTo(-sw, -sd, -sw + cr, -sd);
  const seatGeo = track(new THREE.ExtrudeGeometry(seatShape, {
    depth: 0.018,
    bevelEnabled: true,
    bevelThickness: 0.005,
    bevelSize: 0.006,
    bevelSegments: 3,
  }));
  seatGeo.rotateX(Math.PI / 2);
  const seat = new THREE.Mesh(seatGeo, chairWoodMat);
  seat.position.set(0, 0.168, 0.005);
  seat.rotation.x = -0.07;
  woodGroup.add(seat);

  // 3. Turned baluster legs, stretchers, armrests & gracefully splayed Windsor backrest spindles!
  const addTurnedBar = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    r = 0.010,
    turned = true
  ) => {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    const geo = turned
      ? createTurnedSpindleGeo(len, r * 0.95, r * 0.88, r * 1.18)
      : new THREE.CylinderGeometry(r * 0.92, r, len, 8);
    const m = new THREE.Mesh(geo, chairWoodMat);
    m.position.set((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
    woodGroup.add(m);
  };

  for (const sx of [-0.106, 0.106]) {
    const sSign = Math.sign(sx);
    // Turned legs from rockers into contoured saddle seat
    addTurnedBar(sx, 0.025, 0.098, sx * 0.92, 0.162, 0.092, 0.0115, true);
    addTurnedBar(sx, 0.025, -0.098, sx * 0.92, 0.162, -0.088, 0.0115, true);
    // Tall reclining turned backrest stiles flaring softly outward at top
    addTurnedBar(sx * 0.92, 0.162, -0.088, sx * 1.08, 0.482, -0.156, 0.0125, true);
    // Turned front arm support baluster
    addTurnedBar(sx * 0.94, 0.162, 0.084, sx * 1.04, 0.270, 0.090, 0.010, true);
    // Gracefully curved scrolled wooden armrest!
    const armCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(sx * 0.98, 0.274, -0.112),
      new THREE.Vector3(sx * 1.02, 0.270, -0.010),
      new THREE.Vector3(sx * 1.04, 0.268,  0.090),
      new THREE.Vector3(sx * 1.07 + sSign * 0.008, 0.262, 0.122),
    ]);
    const armGeo = new THREE.TubeGeometry(armCurve, 12, 0.014, 8, false);
    armGeo.scale(1.15, 0.62, 1.0);
    // Undo non-uniform position scaling by centering via matrix? Better: build in local space around x!
    armGeo.dispose();
    const armCurveLocal = new THREE.CatmullRomCurve3([
      new THREE.Vector3(sx * 0.98 - sx, 0.004, -0.112),
      new THREE.Vector3(sx * 1.02 - sx, 0.000, -0.010),
      new THREE.Vector3(sx * 1.04 - sx, -0.002, 0.090),
      new THREE.Vector3(sx * 1.07 + sSign * 0.008 - sx, -0.008, 0.120),
    ]);
    const armRailGeo = new THREE.TubeGeometry(armCurveLocal, 12, 0.015, 8, false);
    armRailGeo.scale(1.15, 0.58, 1.0);
    const armRail = new THREE.Mesh(armRailGeo, chairWoodMat);
    armRail.position.set(sx, 0.270, 0);
    woodGroup.add(armRail);
  }
  // Turned cross stretchers & H-brace
  addTurnedBar(-0.102, 0.078, 0.092, 0.102, 0.078, 0.092, 0.0085, true);
  addTurnedBar(-0.102, 0.078, -0.092, 0.102, 0.078, -0.092, 0.0085, true);
  addTurnedBar(0, 0.078, -0.092, 0, 0.078, 0.092, 0.0075, false);

  // 5 graceful splayed Windsor backrest spindles
  for (let i = 0; i < 5; i++) {
    const f = (i / 4) * 2 - 1; // -1..+1
    const archY = 0.486 + (1 - f * f) * 0.026;
    addTurnedBar(f * 0.072, 0.165, -0.090, f * 0.088, archY, -0.156, 0.0068, false);
  }

  // Steam-bent arched comb crest rail crowning the Windsor backrest (NO flat box plank!)
  const crestCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.132, 0.474, -0.146),
    new THREE.Vector3(-0.072, 0.498, -0.158),
    new THREE.Vector3( 0.000, 0.514, -0.162),
    new THREE.Vector3( 0.072, 0.498, -0.158),
    new THREE.Vector3( 0.132, 0.474, -0.146),
  ]);
  const crestGeo = new THREE.TubeGeometry(crestCurve, 18, 0.017, 8, false);
  const crest = new THREE.Mesh(crestGeo, chairWoodMat);
  woodGroup.add(crest);

    // Decorative turned lathe finials crowning the two backrest stiles (ZERO raw spheres!)
  const finialGeo = createTurnedSpindleGeo(0.038, 0.011, 0.004, 0.0145);
  for (const sx of [-0.115, 0.115]) {
    const finial = new THREE.Mesh(finialGeo.clone(), chairWoodMat);
    finial.position.set(sx, 0.494, -0.154);
    woodGroup.add(finial);
  }
  finialGeo.dispose();

  // Merge all wooden Windsor rocking-chair geometry into ONE single draw call!
  woodGroup.updateMatrixWorld(true);
  const chairParts: THREE.BufferGeometry[] = [];
  for (const child of [...woodGroup.children]) {
    if (child instanceof THREE.Mesh) {
      const part = child.geometry.index ? child.geometry.toNonIndexed() : child.geometry.clone();
      if (!part.attributes.normal) part.computeVertexNormals();
      part.applyMatrix4(child.matrix);
      chairParts.push(part);
      child.geometry.dispose();
    }
  }
  const mergedChairGeo = mergeGeometries(chairParts, false);
  for (const p of chairParts) p.dispose();
  if (mergedChairGeo) {
    track(mergedChairGeo);
    const mergedChair = new THREE.Mesh(mergedChairGeo, chairWoodMat);
    mergedChair.name = 'rockingChairMerged';
    mergedChair.castShadow = true;
    mergedChair.receiveShadow = true;
    g.add(mergedChair);
  }

  // 4. Sculpted tufted terracotta-crimson wool seat & lumbar cushion SDF (ZERO scaled spheres!)
  const cushionVertMat = track(new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.94,
    metalness: 0.01,
  }));
  const cushionMesh = new THREE.Mesh(track(buildSculptedCushionGeometry()), cushionVertMat);
  cushionMesh.name = 'rockingChairCushionSDF';
  cushionMesh.castShadow = true;
  cushionMesh.receiveShadow = true;
  g.add(cushionMesh);

  return g;
}

export function buildLifeAndAtmosphere(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  chimney1Top: THREE.Vector3,
  chimney2Top: THREE.Vector3,
  _getBridgeDeckY: (wx: number, wz: number) => number | null,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  variant: SceneVariant = 'classic',
  customSmokePlumes?: SmokePlumeConfig[],
  villagerSeat?: THREE.Object3D
): LifeSystem {
  const isModern = variant === 'modern';
  const isTrain = variant === 'train';
  const isNonClassic = isModern || isTrain;
  // =========================================================================
  // 1. INSTANCED CONTINUOUS SDF-SCULPTED ANIMATED WOOLLY SHEEP FLOCK
  //    Single shared SDF mesh + per-instance GPU animation attribute (aSheepAnim)
  //    + instanced leather collars & swinging cast-bronze alpine bells!
  // =========================================================================
  const sharedSheepMat = track(new THREE.MeshStandardMaterial({
    vertexColors: true,
    bumpMap: textures.terrainDetail,
    bumpScale: 0.04,
    roughness: 0.94,
    metalness: 0.0,
  }));
  sharedSheepMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute vec4 aSheepAnim;\nattribute float aHeadW;`)
      .replace(
        // The normal turns with the position, so it is done here: three moves the normal to view space
        // before begin_vertex runs.
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        // Head and neck turn about the base of the neck as a real rotation (pitch to graze, yaw to look),
        // scaled by aHeadW. A dip of 0.32 is a 30 degree nod.
        vec3 sheepPos = position;
        {
          const vec3 NECK = vec3(0.105, 0.215, 0.0);
          float pitch = -aSheepAnim.x * 1.65 * aHeadW;
          float yaw = -aSheepAnim.y * 1.15 * aHeadW;
          float cp = cos(pitch), sp = sin(pitch), cw = cos(yaw), sw = sin(yaw);
          vec3 r = sheepPos - NECK;
          r = vec3(r.x * cp - r.y * sp, r.x * sp + r.y * cp, r.z);
          r = vec3(r.x * cw + r.z * sw, r.y, -r.x * sw + r.z * cw);
          sheepPos = NECK + r;
          vec3 n = objectNormal;
          n = vec3(n.x * cp - n.y * sp, n.x * sp + n.y * cp, n.z);
          objectNormal = vec3(n.x * cw + n.z * sw, n.y, -n.x * sw + n.z * cw);
        }`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        transformed = sheepPos;
        {
          float legW = (1.0 - smoothstep(0.03, 0.095, position.y)) * aSheepAnim.w;
          float diagSign = sign(position.x) * sign(position.z + 0.0001);
          transformed.x += sin(aSheepAnim.z + diagSign * 1.57) * 0.022 * legW;
        }`
      );
  };
  sharedSheepMat.customProgramCacheKey = () => 'sdf_sheep_inst_anim_v3';

  // 5 grazing & wandering sheep across upper meadow & sunlit castle pasture (natural, uncrowded!)
  // [homeX, homeZ, initYaw, scale, roamRadius]
  const sheepSpecs: Array<[number, number, number, number, number]> = isModern
    ? [
        // Upper meadow pair beside the continuous garden brook
        [0.65, -5.6, -0.5, 0.98, 0.28],
        [-0.45, -3.5, 1.6, 0.94, 0.28],
        // Right sunlit meadow cleanly clear of the rocket stone steps & boulders!
        [4.55,  4.15,  2.3, 1.08, 0.35],
        [6.65,  3.85, -1.1, 0.96, 0.32],
        // Front-right meadow
        [3.70,  5.30,  0.4, 1.04, 0.32],
      ]
    : [
        // Upper mill meadow pair (grazing peacefully beside the upper headrace leat!)
        [0.65, -5.6, -0.5, 0.98, 0.28],
        [-0.45, -3.5, 1.6, 0.94, 0.28],
        // Right sunlit pasture below the castle crag
        [5.85,  2.55,  2.3, 1.08, 0.35],
        [6.60,  2.25, -1.1, 0.96, 0.32],
        // Front-right meadow
        [3.70,  5.30,  0.4, 1.04, 0.32],
      ];

  // Single high-res SDF sheep build (halves startup SDF cost!) with per-instance animation attribute & fleece tint
  const sheepGeo = track(buildSculptedSheepGeometry(0.22, 0.04, 212));
  const sheepAnimData = new Float32Array(sheepSpecs.length * 4);
  const sheepAnimAttr = new THREE.InstancedBufferAttribute(sheepAnimData, 4);
  sheepAnimAttr.setUsage(THREE.DynamicDrawUsage);
  sheepGeo.setAttribute('aSheepAnim', sheepAnimAttr);

  const sheepInst = new THREE.InstancedMesh(sheepGeo, sharedSheepMat, sheepSpecs.length);
  sheepInst.name = 'sculptedSheepFlock';
  sheepInst.castShadow = true;
  sheepInst.receiveShadow = true;
  sheepInst.frustumCulled = false;

  // Instanced crimson-leather collars & swinging bronze alpine bells for lead sheep (#0, #2, #4)
  const collarBellAssets = createSheepCollarBellAssets(track);
  const belledIndices = [0, 2, 4];
  const bellCount = belledIndices.length;

  const collarStrapInst = new THREE.InstancedMesh(collarBellAssets.strapGeo, collarBellAssets.leatherMat, bellCount);
  collarStrapInst.name = 'sheepCollarStraps';
  collarStrapInst.castShadow = true;
  collarStrapInst.frustumCulled = false;

  const collarLoopInst = new THREE.InstancedMesh(collarBellAssets.loopGeo, collarBellAssets.bronzeMat, bellCount);
  collarLoopInst.name = 'sheepCollarLoops';
  collarLoopInst.frustumCulled = false;

  const bellInst = new THREE.InstancedMesh(collarBellAssets.bellGeo, collarBellAssets.bronzeMat, bellCount);
  bellInst.name = 'sheepAlpineBells';
  bellInst.castShadow = true;
  bellInst.frustumCulled = false;

  const clapperInst = new THREE.InstancedMesh(collarBellAssets.clapperGeo, collarBellAssets.clapperMat, bellCount);
  clapperInst.name = 'sheepBellClappers';
  clapperInst.frustumCulled = false;

  interface SheepAgent {
    scale: number;
    bellIdx: number; // -1 if no collar/bell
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
    bodyId: number;
    // Smoothly blended pose channels (zero snapping between grazing, looking up & walking!)
    curDip: number;
    dipVel: number;
    curTurn: number;
    turnVel: number;
    curWalkW: number;
    curRx: number;
    curRz: number;
    curBob: number;
    curBell: number;
    bellVel: number;
  }

  // Body radius against scenery and other animals, before scale: covers nose to rump (0.44 long).
  const SHEEP_BODY_R = 0.19;
  let sheepWalk: WalkGrid | null = null;
  const sheepFreeTmp = { x: 0, z: 0 };

  const sheepAgents: SheepAgent[] = [];
  const fleeceTints = [0xffffff, 0xfbf4e8, 0xf7f2ea, 0xfdf8ef, 0xf5efe2];
  const sheepColorTmp = new THREE.Color();

  // Pre-allocated scratch transforms (zero per-frame allocations!)
  const sheepPosTmp = new THREE.Vector3();
  const sheepEulerTmp = new THREE.Euler(0, 0, 0, 'XYZ');
  const sheepQuatTmp = new THREE.Quaternion();
  const sheepScaleTmp = new THREE.Vector3();
  const sheepMatTmp = new THREE.Matrix4();
  const collarMatTmp = new THREE.Matrix4();
  const bellMatTmp = new THREE.Matrix4();
  const bellSwingMatTmp = new THREE.Matrix4();

  const collarLocalMat = new THREE.Matrix4().compose(
    new THREE.Vector3(0.116, 0.218, 0.0),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, -0.34)),
    new THREE.Vector3(1, 1, 1)
  );
  const bellPivotBaseMat = new THREE.Matrix4().compose(
    new THREE.Vector3(0.028, -0.057, 0.0),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 0.34)),
    new THREE.Vector3(1, 1, 1)
  );

  function writeSheepInstance(idx: number, x: number, y: number, z: number, rx: number, ry: number, rz: number, sc: number, bellIdx: number, bellSwing: number) {
    sheepPosTmp.set(x, y, z);
    sheepEulerTmp.set(rx, ry, rz);
    sheepQuatTmp.setFromEuler(sheepEulerTmp);
    sheepScaleTmp.setScalar(sc);
    sheepMatTmp.compose(sheepPosTmp, sheepQuatTmp, sheepScaleTmp);
    sheepInst.setMatrixAt(idx, sheepMatTmp);

    if (bellIdx >= 0) {
      collarMatTmp.multiplyMatrices(sheepMatTmp, collarLocalMat);
      collarStrapInst.setMatrixAt(bellIdx, collarMatTmp);
      collarLoopInst.setMatrixAt(bellIdx, collarMatTmp);

      bellSwingMatTmp.makeRotationZ(bellSwing);
      bellMatTmp.multiplyMatrices(collarMatTmp, bellPivotBaseMat).multiply(bellSwingMatTmp);
      bellInst.setMatrixAt(bellIdx, bellMatTmp);
      clapperInst.setMatrixAt(bellIdx, bellMatTmp);
    }
  }

  sheepSpecs.forEach(([sx, sz, rotY, sc, roamR], i) => {
    const sy = getTerrainHeight(sx, sz) + 0.004;
    const bellIdx = belledIndices.indexOf(i);
    sheepColorTmp.setHex(fleeceTints[i % fleeceTints.length]);
    sheepInst.setColorAt(i, sheepColorTmp);
    writeSheepInstance(i, sx, sy, sz, 0, rotY, 0, sc, bellIdx, 0);

    const initState = i % 3 === 0 ? 1 : 0;
    const initDip = initState === 1 ? -0.08 : 0.32;
    const initRz = initState === 1 ? 0 : -0.04;
    const initBell = initState === 1 ? 0 : 0.25;
    sheepAgents.push({
      scale: sc,
      bellIdx,
      homeX: sx,
      homeZ: sz,
      roamR,
      x: sx,
      z: sz,
      yaw: rotY,
      targetX: sx,
      targetZ: sz,
      state: initState,
      timer: 1.8 + (i * 1.17) % 4.2,
      phase: i * 1.7,
      seed: 17 + i * 31,
      bodyId: -1,
      curDip: initDip,
      dipVel: 0,
      curTurn: 0,
      turnVel: 0,
      curWalkW: initState === 1 ? 1.0 : 0.0,
      curRx: 0,
      curRz: initRz,
      curBob: 0,
      curBell: initBell,
      bellVel: 0,
    });
  });

  function attachSheepWalkGrid(grid: WalkGrid) {
    sheepWalk = grid;
    for (let i = 0; i < sheepAgents.length; i++) {
      const a = sheepAgents[i];
      const r = SHEEP_BODY_R * a.scale;
      // A hand-placed home inside rocks or forest moves to the nearest clear grass.
      // The 0.06 margin keeps a snapped home off the obstacle edge, where every step would be refused.
      if (grid.nearestStandable(a.homeX, a.homeZ, r + 0.06, 2.0, sheepFreeTmp)) {
        a.homeX = a.x = a.targetX = sheepFreeTmp.x;
        a.homeZ = a.z = a.targetZ = sheepFreeTmp.z;
      }
      a.bodyId = grid.addBody(a.x, a.z, r);
    }
  }

  sheepInst.instanceMatrix.needsUpdate = true;
  if (sheepInst.instanceColor) sheepInst.instanceColor.needsUpdate = true;
  collarStrapInst.instanceMatrix.needsUpdate = true;
  collarLoopInst.instanceMatrix.needsUpdate = true;
  bellInst.instanceMatrix.needsUpdate = true;
  clapperInst.instanceMatrix.needsUpdate = true;

  const sheepGroup = new THREE.Group();
  sheepGroup.name = 'sheepFlock';
  sheepGroup.add(sheepInst, collarStrapInst, collarLoopInst, bellInst, clapperInst);
  if (!isTrain) scene.add(sheepGroup);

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
        } else if (rChoice < 0.56 && sheepWalk) {
          // Only walk to a spot reachable in a straight, clear line; otherwise keep grazing.
          const r = SHEEP_BODY_R * a.scale;
          let found = false;
          for (let tries = 0; tries < 6 && !found; tries++) {
            const ang = detRand(a.seed + 3 + tries * 29) * Math.PI * 2;
            const dist = (0.28 + detRand(a.seed + 11 + tries * 29) * 0.72) * a.roamR;
            const tx = a.homeX + Math.cos(ang) * dist;
            const tz = a.homeZ + Math.sin(ang) * dist;
            if (sheepWalk.canWalk(a.x, a.z, tx, tz, r)) {
              a.targetX = tx;
              a.targetZ = tz;
              found = true;
            }
          }
          a.state = found ? 1 : 0;
          a.timer = found ? 4.8 + detRand(a.seed + 13) * 3.8 : 2.0 + detRand(a.seed + 13) * 2.0;
        } else {
          a.state = a.state === 0 ? 2 : 0;
          a.timer = 2.4 + detRand(a.seed + 19) * 3.6;
        }
      }

      const off = i * 4;
      let targetDip: number;
      let targetTurn: number;
      let targetWalkW: number;
      let targetRx: number;
      let targetRz: number;
      let targetBob: number;
      let targetBell: number;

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
          // A sheep turns slowly (<= 1.4 rad/s), never whips round on the spot.
          const turn = diff * Math.min(1, dt * 3.0);
          const maxTurn = 1.4 * dt;
          a.yaw += turn > maxTurn ? maxTurn : turn < -maxTurn ? -maxTurn : turn;
          // Walk only along the facing direction, once within ~35 deg: never slide sideways.
          const align = Math.abs(diff) < 0.6 ? Math.cos(diff) : 0;
          const step = Math.min(dist, 0.22 * dt * align * align);
          const nx = a.x + Math.cos(a.yaw) * step;
          const nz = a.z - Math.sin(a.yaw) * step;
          const r = SHEEP_BODY_R * a.scale;
          if (sheepWalk && sheepWalk.canStand(nx, nz, r) && sheepWalk.bodyFree(a.bodyId, nx, nz)) {
            a.x = nx;
            a.z = nz;
            sheepWalk.setBody(a.bodyId, nx, nz);
            a.phase += dt * 7.2 * (0.25 + 0.75 * align);
          } else {
            a.state = 0;
            a.timer = 2.0 + detRand(a.seed + 29) * 2.5;
          }
        }
      }

      if (a.state === 1) {
        targetDip = -0.08;
        targetTurn = Math.sin(a.phase * 0.5) * 0.06;
        targetWalkW = 1.0;
        targetRx = Math.sin(a.phase) * 0.04;
        targetRz = 0.0;
        targetBob = Math.abs(Math.sin(a.phase)) * 0.014;
        targetBell = Math.sin(a.phase * 1.15) * 0.34;
      } else if (a.state === 0) {
        // Only nibble once the head has smoothly lowered down into the grass!
        const grazeReady = Math.max(0, Math.min(1, (a.curDip - 0.14) / 0.18));
        const chew = (Math.sin(time * 4.2 + a.phase) * 0.07 + Math.sin(time * 1.1 + a.phase) * 0.10) * grazeReady;
        targetDip = 0.32 + chew;
        targetTurn = Math.sin(time * 1.6 + a.phase) * 0.08;
        targetWalkW = 0.0;
        targetRx = 0.0;
        targetRz = -0.04 + Math.sin(time * 1.4 + a.phase) * 0.02 * grazeReady;
        targetBob = 0.0;
        targetBell = 0.25 + Math.sin(time * 3.6 + a.phase) * 0.14 * grazeReady;
      } else {
        targetDip = -0.22;
        targetTurn = Math.sin(time * 1.2 + a.phase) * 0.34;
        targetWalkW = 0.0;
        targetRx = 0.0;
        targetRz = 0.03;
        targetBob = 0.0;
        targetBell = Math.sin(time * 2.1 + a.phase) * 0.12;
      }

      // Critically-damped C1 spring for head dip, head turn & bell swing -> organic ease-in/ease-out, zero snap!
      const h = Math.min(dt, 0.05);
      {
        const wD = 4.2;
        const fD = 1 + 2 * h * wD;
        const hooD = h * wD * wD;
        const hhooD = h * hooD;
        const invD = 1 / (fD + hhooD);
        const nextDip = (fD * a.curDip + h * a.dipVel + hhooD * targetDip) * invD;
        a.dipVel = (a.dipVel + hooD * (targetDip - a.curDip)) * invD;
        a.curDip = nextDip;

        const wT = 3.8;
        const fT = 1 + 2 * h * wT;
        const hooT = h * wT * wT;
        const hhooT = h * hooT;
        const invT = 1 / (fT + hhooT);
        const nextTurn = (fT * a.curTurn + h * a.turnVel + hhooT * targetTurn) * invT;
        a.turnVel = (a.turnVel + hooT * (targetTurn - a.curTurn)) * invT;
        a.curTurn = nextTurn;

        const wB = 5.4;
        const fB = 1 + 2 * h * wB;
        const hooB = h * wB * wB;
        const hhooB = h * hooB;
        const invB = 1 / (fB + hhooB);
        const nextBell = (fB * a.curBell + h * a.bellVel + hhooB * targetBell) * invB;
        a.bellVel = (a.bellVel + hooB * (targetBell - a.curBell)) * invB;
        a.curBell = nextBell;
      }

      // Exponential smoothing for body pitch/roll/bob & leg stride weight (keeps continuous phase -> zero leg pop!)
      const bodyK = 1 - Math.exp(-h * 4.5);
      const walkK = 1 - Math.exp(-h * 5.8);
      a.curWalkW += (targetWalkW - a.curWalkW) * walkK;
      a.curRx += (targetRx - a.curRx) * bodyK;
      a.curRz += (targetRz - a.curRz) * bodyK;
      a.curBob += (targetBob - a.curBob) * walkK;

      const y = getTerrainHeight(a.x, a.z) + 0.004 + a.curBob;
      writeSheepInstance(i, a.x, y, a.z, a.curRx, a.yaw, a.curRz, a.scale, a.bellIdx, a.curBell);
      sheepAnimData[off] = a.curDip;
      sheepAnimData[off + 1] = a.curTurn;
      sheepAnimData[off + 2] = a.phase;
      sheepAnimData[off + 3] = a.curWalkW;
    }
    sheepInst.instanceMatrix.needsUpdate = true;
    sheepAnimAttr.needsUpdate = true;
    collarStrapInst.instanceMatrix.needsUpdate = true;
    collarLoopInst.instanceMatrix.needsUpdate = true;
    bellInst.instanceMatrix.needsUpdate = true;
    clapperInst.instanceMatrix.needsUpdate = true;
  }

  // =========================================================================
  // 2. HANDCRAFTED STORYBOOK GRANDFATHER IN WINDSOR ROCKING CHAIR!
  // =========================================================================
  let lifeNightAmt = 0;
  let updateRockingChair = (_time: number) => {};
  // Set when the villager sits on a given seat: the world position of his pipe bowl at rest.
  let pipeSmokeOrigin: THREE.Vector3 | null = null;
  if (!isNonClassic || villagerSeat) {
    const rockerRoot = new THREE.Group();
    rockerRoot.name = 'villagerRockingChair';
    if (!villagerSeat) {
      const rcX = -2.6, rcZ = 0.3;
      const rcY = getTerrainHeight(rcX, rcZ) + 0.005;
      rockerRoot.position.set(rcX, rcY, rcZ);
      rockerRoot.rotation.y = 0.78; // facing warmly out toward the bridge, river & sunlit meadow!
    }

    const rockerPivot = new THREE.Group();
    const chair = buildRockingChair(textures, track);
    rockerPivot.add(chair);

    const villagerRig = buildSeatedGrandfather(textures, track);
    rockerPivot.add(villagerRig.group);

    rockerRoot.add(rockerPivot);
    if (villagerSeat) {
      villagerSeat.add(rockerRoot);
      rockerRoot.updateWorldMatrix(true, true);
      pipeSmokeOrigin = villagerRig.pipeEmber.getWorldPosition(new THREE.Vector3());
    } else {
      scene.add(rockerRoot);
    }

    updateRockingChair = (time: number) => {
      // Natural soothing rocking motion with subtle roll-forward shift along the curved rockers!
      const rock = Math.sin(time * 1.48) * 0.095 + Math.sin(time * 0.50) * 0.020;
      rockerPivot.rotation.x = rock;
      rockerPivot.position.z = rock * 0.062;

      // Gentle living grandfather gaze (glancing slowly between the stone bridge and the watermill!) + subtle nod
      villagerRig.headGroup.rotation.y = Math.sin(time * 0.42) * 0.22 + Math.sin(time * 0.19 + 1.1) * 0.08;
      villagerRig.headGroup.rotation.x = 0.04 + Math.sin(time * 1.48 - 0.55) * 0.035;

      // Cozy warm pipe ember glow (subtle in day, extra warm at dusk & night!)
      villagerRig.pipeEmberMat.emissiveIntensity = (0.95 + lifeNightAmt * 2.4) + Math.sin(time * 3.8) * 0.40;
    };
  }

  // =========================================================================
  // 3. VOLUMETRIC 3D-LIT CURL-TURBULENCE CHIMNEY SMOKE PLUMES (1 draw call, 100% GPU!)
  // =========================================================================
  interface SmokePuffInit {
    origin: THREE.Vector3;
    phase: number;
    speed: number;
    seed: number;
    maxH: number;
    driftX: number;
    driftZ: number;
    baseRadius: number;
    maxOpacity: number;
    layer: number; // 0 = dense inner rising core, 1 = billowing mid-plume, 2 = airy trailing wisps
  }

  const puffs: SmokePuffInit[] = [];
  const addPlume = (
    origin: THREE.Vector3,
    totalCount: number,
    maxH: number,
    driftX: number,
    driftZ: number,
    baseRadius: number,
    maxOpacity: number,
    seedBase: number
  ) => {
    for (let i = 0; i < totalCount; i++) {
      const s1 = detRand(seedBase + i * 17.3);
      const s2 = detRand(seedBase + i * 31.7 + 9.1);
      const s3 = detRand(seedBase + i * 53.1 + 4.7);
      const layer = i % 5 === 0 ? 2 : i % 3 === 0 ? 0 : 1;
      const layerOpacity = layer === 0 ? maxOpacity * 1.18 : layer === 2 ? maxOpacity * 0.62 : maxOpacity;
      const layerRadius = layer === 0 ? baseRadius * 0.78 : layer === 2 ? baseRadius * 1.38 : baseRadius;
      const layerSpeed = 0.072 + s1 * 0.024 + (layer === 0 ? 0.012 : 0.0);
      puffs.push({
        origin: origin.clone(),
        phase: (i / totalCount + s2 * 0.03) % 1,
        speed: layerSpeed,
        seed: seedBase * 0.01 + s3 * 100.0 + i * 0.37,
        maxH: maxH * (layer === 0 ? 0.76 : layer === 2 ? 1.16 : 0.96 + s1 * 0.14),
        driftX: driftX * (0.86 + s2 * 0.28),
        driftZ: driftZ + (s3 - 0.5) * 0.24,
        baseRadius: layerRadius * (0.86 + s1 * 0.28),
        maxOpacity: layerOpacity,
        layer,
      });
    }
  };

  if (customSmokePlumes) {
    for (const sp of customSmokePlumes) {
      addPlume(sp.origin, sp.count, sp.maxH, sp.driftX, sp.driftZ, sp.baseRadius, sp.maxOpacity, sp.seedBase);
    }
    // A thin wisp from the pipe. After the chimney plumes, so that the bounds stay centred on a chimney.
    if (pipeSmokeOrigin) addPlume(pipeSmokeOrigin, 26, 0.40, 0.10, -0.03, 0.012, 0.26, 1201);
  } else if (!isNonClassic) {
    // Main cottage hearth chimney (tall, airy billowing woodsmoke curling warmly on the breeze!)
    addPlume(chimney1Top, 112, 3.85, 1.38, -0.22, 0.21, 0.165, 101);
    // Front smaller cottage chimney (softer, delicate curling hearth wisp!)
    addPlume(chimney2Top, 74, 2.50, 0.72, -0.15, 0.16, 0.145, 409);
  }

  const puffCount = puffs.length;
  const baseQuad = track(new THREE.PlaneGeometry(1, 1));
  const smokeGeo = track(new THREE.InstancedBufferGeometry());
  smokeGeo.index = baseQuad.index;
  smokeGeo.attributes.position = baseQuad.attributes.position;
  smokeGeo.attributes.uv = baseQuad.attributes.uv;
  smokeGeo.instanceCount = puffCount;

  const aOrigin = new Float32Array(puffCount * 3);
  const aKin = new Float32Array(puffCount * 4);   // phase, speed, seed, maxH
  const aDrift = new Float32Array(puffCount * 4); // driftX, driftZ, baseRadius, maxOpacity

  for (let i = 0; i < puffCount; i++) {
    const p = puffs[i];
    aOrigin[i * 3] = p.origin.x;
    aOrigin[i * 3 + 1] = p.origin.y;
    aOrigin[i * 3 + 2] = p.origin.z;
    aKin[i * 4] = p.phase;
    aKin[i * 4 + 1] = p.speed;
    aKin[i * 4 + 2] = p.seed;
    aKin[i * 4 + 3] = p.maxH;
    aDrift[i * 4] = p.driftX;
    aDrift[i * 4 + 1] = p.driftZ;
    aDrift[i * 4 + 2] = p.baseRadius;
    aDrift[i * 4 + 3] = p.maxOpacity;
  }

  smokeGeo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(aOrigin, 3));
  smokeGeo.setAttribute('aKin', new THREE.InstancedBufferAttribute(aKin, 4));
  smokeGeo.setAttribute('aDrift', new THREE.InstancedBufferAttribute(aDrift, 4));
  // Generous bounding sphere around smoke origin(s) so frustum culling never clips wind-swept smoke
  const smokeCenterOrigin = puffCount > 0 ? puffs[0].origin : chimney1Top;
  smokeGeo.boundingSphere = new THREE.Sphere(
    smokeCenterOrigin.clone().add(new THREE.Vector3(1.2, 1.4, 0.2)),
    8.5
  );

  const smokeUniforms = {
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(16.5, 18.5, 6.5).normalize() },
    uWindDir: WIND_UNIFORMS.uWindDir,
    uWindStrength: WIND_UNIFORMS.uWindStrength,
  };

  const smokeMat = track(new THREE.ShaderMaterial({
    uniforms: smokeUniforms,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec3 aOrigin;
      attribute vec4 aKin;   // x=phase, y=speed, z=seed, w=maxH
      attribute vec4 aDrift; // x=driftX, y=driftZ, z=baseRadius, w=maxOpacity

      uniform float uTime;
      uniform vec2 uWindDir;
      uniform float uWindStrength;

      varying vec2 vUv;
      varying float vAge;
      varying float vSeed;
      varying float vAlpha;
      varying vec3 vRight;
      varying vec3 vUp;
      varying vec3 vViewDir;

      void main() {
        float phase = aKin.x;
        float speed = aKin.y;
        float seed = aKin.z;
        float maxH = aKin.w;

        float t = fract(phase + uTime * speed);
        float age = t;

        // Synchronized traveling wind gust wave (exact same phase/speed as wind.ts foliage sway!)
        vec2 windDir = normalize(uWindDir);
        vec2 windPerp = vec2(-windDir.y, windDir.x);
        float gustPhase = dot(aOrigin.xz, windDir) * 0.52 - uTime * 1.75;
        // Traveling ripple propagates upward along the rising plume as each gust sweeps across the roof!
        float travelGust = 0.55 * sin(gustPhase + t * 3.4) + 0.30 * sin(gustPhase * 1.85 + t * 5.6 + 1.3);
        float puffGust = sin(uTime * 0.68 + seed * 0.17) * 0.14;
        float windEff = max(0.35, uWindStrength * (1.0 + travelGust * 0.34 + puffGust));

        // Cross-wind von Karman vortex shedding + buoyant helical eddies (organic curling S-ribbons!)
        // The curl sizes below are in world units for a chimney plume. A plume under 1.5 units tall
        // (the pipe wisp) scales them down with its height; the chimneys are all taller and keep 1.0.
        float plumeScale = min(1.0, maxH / 1.5);
        float swirlFreq = 5.8 + fract(seed * 0.71) * 2.6;
        float swirlR = (0.012 + pow(t, 1.30) * (0.30 + 0.14 * windEff)) * (0.72 + 0.55 * fract(seed * 0.37)) * plumeScale;
        float ang = t * swirlFreq + seed * 6.2831;
        float crossWave = (sin(t * 5.2 - uTime * 1.35 + gustPhase * 0.5) * 0.22 + cos(t * 3.1 - uTime * 0.72) * 0.12) * pow(t, 1.25) * windEff;
        vec2 curlXZ = vec2(
          cos(ang) * swirlR + sin(t * 10.2 + seed * 3.1) * 0.05 * t * plumeScale,
          sin(ang) * swirlR + cos(t * 8.8 + seed * 2.3) * 0.05 * t * plumeScale
        ) + windPerp * crossWave * plumeScale;

        // Buoyant rise clears the flue vertically, then bends smoothly along uWindDir; strong gusts lean the plume lower!
        float riseLean = mix(1.0, 0.80, clamp((windEff - 0.65) * 0.85, 0.0, 1.0));
        float riseY = maxH * pow(t, 0.84) * mix(1.0, riseLean, smoothstep(0.08, 0.75, t));
        float windBend = pow(t, 1.38);
        float driftScale = length(aDrift.xy);
        // Advect plume cleanly along the live global wind vector + subtle per-puff lateral spread
        vec2 windAdvect = windDir * (driftScale * 1.48 * windBend * windEff)
                        + windPerp * (aDrift.y * 0.65 * windBend);
        vec3 center = aOrigin + vec3(
          windAdvect.x + curlXZ.x,
          riseY,
          windAdvect.y + curlXZ.y
        );

        // Smooth expansion from tight chimney-pot throat -> sculpted billowing lobes -> wind-stretched trailing wisps
        float expand = 0.44 + pow(t, 0.82) * (3.35 + 0.55 * windEff);
        float radius = aDrift.z * expand;

        // Vertical draft stretch right out of flue -> gentle horizontal wind shear aloft!
        float stretchY = mix(1.36, 0.88, smoothstep(0.0, 0.38, t));
        float stretchX = mix(0.84, 1.14 + 0.16 * clamp(windEff - 0.8, 0.0, 0.8), smoothstep(0.0, 0.45, t));

        // Gentle rolling rotation unique to each puff
        float spinDir = (fract(seed * 1.93) > 0.5) ? 1.0 : -1.0;
        float rot = seed * 6.2831 + t * spinDir * (1.6 + fract(seed * 0.43) * 1.4);
        float cr = cos(rot), sr = sin(rot);
        vec2 quad = position.xy * vec2(stretchX, stretchY);
        vec2 rQuad = vec2(quad.x * cr - quad.y * sr, quad.x * sr + quad.y * cr);

        // World-space camera billboard axes (100% consistent across any zoom/DPR/FOV!)
        vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);

        vec3 worldPos = center + (camRight * rQuad.x + camUp * rQuad.y) * (radius * 2.0);

        // Smooth fade-in emerging out of the flue + gentle wispy fade-out at peak height
        float fadeIn = smoothstep(0.0, 0.085, t);
        float fadeOut = pow(1.0 - smoothstep(0.18, 1.0, t), 1.45);
        vAlpha = aDrift.w * fadeIn * fadeOut;

        vUv = uv * 2.0 - 1.0; // -1..+1 centered quad coordinates
        vAge = age;
        vSeed = seed;
        vRight = camRight * cr + camUp * sr;
        vUp    = -camRight * sr + camUp * cr;
        vViewDir = normalize(cameraPosition - worldPos);

        gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;

      varying vec2 vUv;
      varying float vAge;
      varying float vSeed;
      varying float vAlpha;
      varying vec3 vRight;
      varying vec3 vUp;
      varying vec3 vViewDir;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.52;
        mat2 m = mat2(0.80, -0.60, 0.60, 0.80);
        for (int i = 0; i < 4; i++) {
          v += a * vnoise(p);
          p = m * p * 2.05 + vec2(1.7, 3.1);
          a *= 0.50;
        }
        return v;
      }

      void main() {
        float r2 = dot(vUv, vUv);
        if (r2 >= 1.0) discard;
        float r = sqrt(r2);

        // Domain-warped internal churning curl turbulence (evolves continuously as puff rises!)
        vec2 seedOff = vec2(fract(vSeed * 0.37) * 17.3, fract(vSeed * 0.73) * 19.7);
        vec2 p = vUv * 2.45 + seedOff - vec2(0.0, vAge * 2.15 + uTime * 0.16);

        vec2 warp = vec2(
          fbm(p * 1.25 + vec2(2.3, 1.1)),
          fbm(p * 1.25 + vec2(6.7, 4.9))
        ) - 0.5;

        float turb = fbm(p + warp * (1.15 + vAge * 1.05));
        float fineWisp = fbm(p * 2.75 - warp * 1.35);

        // Crisp wispy cloud-lobe silhouette + progressive curl shredding as smoke rises and disperses!
        float radial = pow(clamp(1.0 - r, 0.0, 1.0), 1.35);
        float erode = mix(0.20, 0.54, smoothstep(0.08, 0.90, vAge));
        float rawDensity = radial * (0.30 + 1.08 * turb) + radial * 0.32 * fineWisp;
        float density = smoothstep(erode, erode + 0.36, rawDensity);

        float alpha = density * vAlpha;
        if (alpha < 0.005) discard;

        // Analytic pseudo-3D volumetric puff normal from spherical volume + crisp FBM cloud-lobe gradient!
        float eps = 0.10;
        float tX = fbm(p + vec2(eps, 0.0) + warp * (1.15 + vAge * 1.05));
        float tY = fbm(p + vec2(0.0, eps) + warp * (1.15 + vAge * 1.05));
        vec2 grad = vec2(turb - tX, turb - tY) * 5.2;

        float zBulge = sqrt(max(0.02, 1.0 - r2));
        vec3 nLocal = normalize(vec3(vUv.x * 0.68 + grad.x, vUv.y * 0.68 + grad.y, zBulge));
        vec3 N = normalize(vRight * nLocal.x + vUp * nLocal.y + vViewDir * nLocal.z);

        // Physical volumetric wrap-lighting + Beer-like internal core shading + sunlit golden silver-lining!
        float ndl = dot(N, uSunDir);
        float wrapLight = clamp(ndl * 0.64 + 0.44, 0.0, 1.0);
        // Denser core shadow vs luminous translucent wispy tendrils
        float thicknessAO = mix(1.04, 0.68, density * (1.0 - vAge * 0.38));
        float rimScatter = pow(1.0 - max(0.0, dot(N, vViewDir)), 2.0) * clamp(ndl * 0.55 + 0.65, 0.0, 1.0);
        float forwardScatter = pow(clamp(dot(-vViewDir, uSunDir) * 0.5 + 0.5, 0.0, 1.0), 2.4) * (1.0 - density * 0.65);

        // Authentic woodsmoke palette (linear): delicate cool blue-ash shadow belly -> warm sunlit cream highlights!
        vec3 shadowCol = vec3(0.22, 0.26, 0.32);
        vec3 litCol    = vec3(0.96, 0.91, 0.83);
        vec3 rimCol    = vec3(1.18, 1.08, 0.90);

        vec3 col = mix(shadowCol, litCol, smoothstep(0.08, 0.90, wrapLight) * thicknessAO);
        col += rimCol * (rimScatter * 0.34 + forwardScatter * 0.16);

        // Subtle warm cozy ember-glow reflection inside the lowest smoke wisps emerging from the flue
        float hearthWarm = (1.0 - smoothstep(0.0, 0.16, vAge)) * 0.14;
        col += vec3(0.48, 0.25, 0.09) * hearthWarm;

        gl_FragColor = vec4(col, alpha);
      }
    `,
  }));

  if (puffCount > 0) {
    const smokeMesh = new THREE.Mesh(smokeGeo, smokeMat);
    smokeMesh.name = 'chimneySmoke';
    smokeMesh.frustumCulled = false;
    smokeMesh.renderOrder = 6;
    scene.add(smokeMesh);
  }

  // =========================================================================
  // 4. VOLUMETRIC GOLDEN LIGHT SHAFTS CROSSING THROUGH THE FOREST TREES TOWARD THE HOUSE (1 draw call!)
  // =========================================================================
  // Anchored on the main cottage roof, front cottage, chimney & courtyard, and aimed diagonally UP-LEFT
  // into the tall back-left pines/oaks so warm golden sun waves visibly cross THROUGH the trees toward the house
  // without poking out above the forest skyline into the studio backdrop!
  const beamDir = new THREE.Vector3(-0.62, 0.46, -0.64).normalize();
  // [houseTargetX, houseTargetZ, targetYOff, shaftLen, widthTop, widthBot, intensity, seed]
  const beamSpecs: Array<[number, number, number, number, number, number, number, number]> = [
    // Primary shafts crossing through the tall back-left pines directly onto the main house roof, gable & chimney
    [-3.65, -0.55, 0.72, 4.45, 0.32, 0.96, 0.078, 1.3],
    [-3.15, -0.35, 0.65, 4.40, 0.36, 1.04, 0.084, 2.7],
    [-2.65, -0.10, 0.55, 4.35, 0.34, 0.98, 0.074, 4.1],
    [-4.05, -0.85, 0.82, 4.30, 0.30, 0.90, 0.072, 5.5],
    // Shafts threading through the left forest spruce/oak gaps straight onto the front cottage & courtyard
    [-4.25,  1.65, 0.55, 4.55, 0.32, 0.98, 0.072, 6.9],
    [-3.65,  1.05, 0.50, 4.50, 0.34, 1.02, 0.078, 8.3],
    [-3.05,  0.55, 0.46, 4.45, 0.34, 0.98, 0.070, 9.7],
    [-4.55,  0.40, 0.60, 4.35, 0.30, 0.92, 0.066, 11.1],
    // Secondary shafts crossing through back-center oaks onto the watermill roof & mill yard
    [-2.05, -0.60, 0.64, 4.40, 0.32, 0.94, 0.068, 12.5],
    [-1.55, -0.80, 0.60, 4.35, 0.30, 0.88, 0.064, 13.9],
    // Canopy-gap rays catching the rising chimney smoke behind the main house
    [-4.05, -1.45, 0.96, 4.15, 0.30, 0.90, 0.062, 15.3],
    [-3.00, -1.25, 0.88, 4.20, 0.32, 0.92, 0.066, 16.7],
  ];

  const beamCount = beamSpecs.length;
  const beamQuad = track(new THREE.PlaneGeometry(1, 1));
  const beamGeo = track(new THREE.InstancedBufferGeometry());
  beamGeo.index = beamQuad.index;
  beamGeo.attributes.position = beamQuad.attributes.position;
  beamGeo.attributes.uv = beamQuad.attributes.uv;
  beamGeo.instanceCount = beamCount;

  const bAnchor = new Float32Array(beamCount * 3);
  const bSize = new Float32Array(beamCount * 4); // len, widthTop, widthBot, intensity
  const bSeed = new Float32Array(beamCount);

  for (let i = 0; i < beamCount; i++) {
    const [bx, bz, yOff, len, wTop, wBot, inten, sd] = beamSpecs[i];
    const by = getTerrainHeight(bx, bz) + yOff;
    bAnchor[i * 3] = bx;
    bAnchor[i * 3 + 1] = by;
    bAnchor[i * 3 + 2] = bz;
    bSize[i * 4] = len;
    bSize[i * 4 + 1] = wTop;
    bSize[i * 4 + 2] = wBot;
    bSize[i * 4 + 3] = inten;
    bSeed[i] = sd;
  }

  beamGeo.setAttribute('aAnchor', new THREE.InstancedBufferAttribute(bAnchor, 3));
  beamGeo.setAttribute('aBeamSize', new THREE.InstancedBufferAttribute(bSize, 4));
  beamGeo.setAttribute('aBeamSeed', new THREE.InstancedBufferAttribute(bSeed, 1));
  beamGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(-4.0, 2.8, -2.5), 8.5);

  const beamUniforms = {
    uTime: { value: 0 },
    uSunDir: { value: beamDir },
    uNight: { value: 0 },
  };

  const beamMat = track(new THREE.ShaderMaterial({
    uniforms: beamUniforms,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec3 aAnchor;
      attribute vec4 aBeamSize; // x=len, y=wTop, z=wBot, w=intensity
      attribute float aBeamSeed;

      uniform vec3 uSunDir;
      uniform float uTime;

      varying vec2 vUv;
      varying float vIntensity;
      varying float vSeed;
      varying float vViewFade;

      void main() {
        float len = aBeamSize.x;
        float wTop = aBeamSize.y;
        float wBot = aBeamSize.z;
        // uv.y = 0 at ground end, 1 at upper tree-canopy entry
        float along = uv.y;
        float width = mix(wBot, wTop, along);

        // Gentle wind-sway drift of the shaft as tree branches open & close overhead
        float sway = sin(uTime * 0.72 + aBeamSeed * 1.7) * 0.06 * along;
        vec3 center = aAnchor + uSunDir * (along * len) + vec3(sway, 0.0, sway * 0.5);

        // Cylindrical billboarding locked strictly to uSunDir -> always faces camera without ever rotating off-sun!
        vec3 toCam = normalize(cameraPosition - center);
        vec3 sideAxis = cross(uSunDir, toCam);
        float sideLen = length(sideAxis);
        sideAxis = sideLen > 0.001 ? (sideAxis / sideLen) : vec3(1.0, 0.0, 0.0);

        vec3 worldPos = center + sideAxis * (position.x * width);

        // Soft fade when viewing nearly straight down the sun ray so beams never stack harshly
        vViewFade = smoothstep(0.10, 0.55, sideLen);
        vUv = uv;
        vIntensity = aBeamSize.w;
        vSeed = aBeamSeed;

        gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uNight;

      varying vec2 vUv;
      varying float vIntensity;
      varying float vSeed;
      varying float vViewFade;

      float bHash(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.53);
        return fract(p.x * p.y);
      }
      float bNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(bHash(i), bHash(i + vec2(1.0, 0.0)), f.x),
          mix(bHash(i + vec2(0.0, 1.0)), bHash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }

      void main() {
        // Feathered Gaussian transverse glow (zero hard quad edges!)
        float xDist = abs(vUv.x * 2.0 - 1.0);
        float radial = pow(clamp(1.0 - xDist, 0.0, 1.0), 2.35);

        // Soft canopy-interior fade so rays emerge organically FROM inside the trees (never sticking out into backdrop!)
        float topFade = smoothstep(0.95, 0.52, vUv.y);
        float botFade = smoothstep(0.0, 0.30, vUv.y);

        // Sub-rays / leaf-gap light filaments shimmering gently as tree boughs sway in the breeze!
        float swayPhase = uTime * 0.42 + vSeed * 2.3;
        float streak1 = 0.55 + 0.45 * sin(vUv.x * 11.0 + vSeed * 3.1 + sin(swayPhase) * 0.7);
        float streak2 = bNoise(vec2(vUv.x * 5.2 + vSeed * 1.9 + sin(swayPhase * 0.7) * 0.35, vUv.y * 1.3 - uTime * 0.04));
        float dapple = mix(0.45, 1.18, streak1 * 0.55 + streak2 * 0.45);

        // Gentle breathing sun-cloud pulse
        float breathe = 0.84 + 0.16 * sin(uTime * 0.65 + vSeed * 1.9);

        // Delicate sparkling airborne pollen/dust motes drifting slowly through the warm light shaft
        float moteGrid = bNoise(vec2(vUv.x * 18.0 + sin(uTime * 0.3 + vSeed), vUv.y * 22.0 - uTime * 0.18));
        float motes = smoothstep(0.86, 0.96, moteGrid) * 0.45 * radial;

        float alpha = (radial * topFade * botFade * dapple * breathe + motes * topFade * botFade)
                    * vIntensity * vViewFade * mix(1.0, 0.16, uNight);
        if (alpha < 0.002) discard;

        // Day: warm golden-hour sunlit mist; Night: ultra-subtle silvery-blue moonbeam mist
        vec3 sunCol = mix(vec3(1.0, 0.80, 0.46), vec3(1.12, 0.96, 0.72), vUv.y * 0.65 + 0.25);
        vec3 moonCol = vec3(0.46, 0.66, 0.98);
        vec3 col = mix(sunCol, moonCol, uNight);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  }));

  const beamMesh = new THREE.Mesh(beamGeo, beamMat);
  beamMesh.name = 'forestSunbeams';
  beamMesh.position.set(0, 0, 0.02); // keeps base quad distinct from chimneySmoke's (0,0,0) for static geometry lint
  beamMesh.frustumCulled = false;
  beamMesh.renderOrder = 7;
  scene.add(beamMesh);

  // =========================================================================
  // 5. SOARING & FLAPPING 3D BIRD FLOCKS (2 flocks = 18 articulated birds, 1 draw call, GPU wingbeats!)
  // =========================================================================
  function createBirdGeo(): THREE.BufferGeometry {
    const pos: number[] = [];
    const col: number[] = [];
    const wing: number[] = []; // 0 on body/tail, >0 along wing span for GPU figure-8 flapping!
    const idx: number[] = [];

    const pushV = (x: number, y: number, z: number, r: number, g: number, b: number, w: number) => {
      pos.push(x, y, z);
      col.push(r, g, b);
      wing.push(w);
    };

    // Streamlined aerodynamic swallow body along +Z (beak at +0.115, forked tail at -0.145)
    // Rings: [z, rx, ry, yOff, topRGB, botRGB]
    const rings: Array<[number, number, number, number, [number, number, number], [number, number, number]]> = [
      [ 0.118, 0.002, 0.002,  0.006, [0.18, 0.16, 0.14], [0.18, 0.16, 0.14]], // beak tip
      [ 0.092, 0.015, 0.015,  0.010, [0.14, 0.18, 0.28], [0.76, 0.62, 0.48]], // head
      [ 0.056, 0.022, 0.021,  0.004, [0.12, 0.16, 0.26], [0.88, 0.84, 0.74]], // chest
      [ 0.000, 0.025, 0.022,  0.000, [0.13, 0.17, 0.27], [0.92, 0.88, 0.80]], // mid torso
      [-0.062, 0.014, 0.012,  0.002, [0.14, 0.18, 0.26], [0.82, 0.78, 0.70]], // rump
    ];
    const sides = 6;
    for (const [z, rx, ry, yo, cTop, cBot] of rings) {
      for (let k = 0; k < sides; k++) {
        const a = (k / sides) * Math.PI * 2;
        const sa = Math.sin(a), ca = Math.cos(a);
        const topW = Math.max(0, Math.min(1, sa * 0.65 + 0.5));
        pushV(
          ca * rx,
          yo + sa * ry,
          z,
          cBot[0] + (cTop[0] - cBot[0]) * topW,
          cBot[1] + (cTop[1] - cBot[1]) * topW,
          cBot[2] + (cTop[2] - cBot[2]) * topW,
          0
        );
      }
    }
    for (let r = 0; r < rings.length - 1; r++) {
      const a0 = r * sides, b0 = (r + 1) * sides;
      for (let k = 0; k < sides; k++) {
        const kn = (k + 1) % sides;
        idx.push(a0 + k, a0 + kn, b0 + k, a0 + kn, b0 + kn, b0 + k);
      }
    }

    // Forked swallow tail (explicit FrontSide top & underside!)
    for (const flip of [false, true]) {
      const tb = pos.length / 3;
      const yo = flip ? -0.002 : 0.002;
      const sh = flip ? 0.78 : 1.0;
      pushV( 0.000, 0.002 + yo, -0.056, 0.14 * sh, 0.18 * sh, 0.26 * sh, 0);
      pushV(-0.044, 0.004 + yo, -0.148, 0.10 * sh, 0.13 * sh, 0.20 * sh, 0);
      pushV( 0.000, 0.002 + yo, -0.102, 0.13 * sh, 0.17 * sh, 0.25 * sh, 0);
      pushV( 0.044, 0.004 + yo, -0.148, 0.10 * sh, 0.13 * sh, 0.20 * sh, 0);
      if (!flip) idx.push(tb, tb + 2, tb + 1, tb, tb + 3, tb + 2);
      else idx.push(tb, tb + 1, tb + 2, tb, tb + 2, tb + 3);
    }

    // Swept-back cambered gull wings on left (-X) and right (+X), 4 spanwise stations for smooth GPU flex!
    const wingStations: Array<[number, number, number, number, number]> = [
      // [spanX, archY, leadZ, trailZ, wingCoord]
      [0.018, 0.008,  0.046, -0.036, 0.00],
      [0.078, 0.022,  0.036, -0.048, 0.36],
      [0.142, 0.012,  0.012, -0.054, 0.72],
      [0.192, -0.006, -0.026, -0.056, 1.00],
    ];
    for (const side of [-1, 1]) {
      for (const flip of [false, true]) {
        const wb = pos.length / 3;
        const yo = flip ? -0.0025 : 0.0025;
        const isTop = !flip;
        for (const [sx, ay, lz, tz, wc] of wingStations) {
          const rLead = isTop ? (0.14 - wc * 0.05) : 0.72;
          const gLead = isTop ? (0.18 - wc * 0.06) : 0.70;
          const bLead = isTop ? (0.28 - wc * 0.06) : 0.64;
          const rTrail = isTop ? (0.20 - wc * 0.08) : 0.56;
          const gTrail = isTop ? (0.24 - wc * 0.08) : 0.56;
          const bTrail = isTop ? (0.32 - wc * 0.08) : 0.54;
          pushV(side * sx, ay + yo, lz, rLead, gLead, bLead, wc);
          pushV(side * sx, ay - 0.004 + yo, tz, rTrail, gTrail, bTrail, wc);
        }
        for (let i = 0; i < wingStations.length - 1; i++) {
          const a = wb + i * 2;
          const b = a + 2;
          const ccw = (side === 1) ? !flip : flip;
          if (ccw) idx.push(a, b, a + 1, a + 1, b, b + 1);
          else idx.push(a, a + 1, b, a + 1, b + 1, b);
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute('aWing', new THREE.Float32BufferAttribute(wing, 1));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return geo;
  }

  const BIRD_COUNT = 8; // Flock A: 5 high soaring swallows, Flock B: 3 nimble castle/valley martins
  const birdGeo = track(createBirdGeo());
  const birdPhases = new Float32Array(BIRD_COUNT * 3); // [phase, flapFreq, glideBias]
  for (let i = 0; i < BIRD_COUNT; i++) {
    birdPhases[i * 3] = i * 1.37 + detRand(i * 19.3) * 3.1;
    birdPhases[i * 3 + 1] = (i < 5 ? 7.8 : 9.4) + detRand(i * 7.7) * 2.2;
    birdPhases[i * 3 + 2] = detRand(i * 31.1);
  }
  birdGeo.setAttribute('aBirdAnim', new THREE.InstancedBufferAttribute(birdPhases, 3));

  const birdTimeUniform = { value: 1.35 };
  const birdMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.74,
    metalness: 0.04,
    side: THREE.FrontSide,
  }));
  birdMat.onBeforeCompile = (shader) => {
    shader.uniforms.uBirdTime = birdTimeUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uBirdTime;
        attribute float aWing;
        attribute vec3 aBirdAnim;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          // Realistic alternating flap-burst + serene soaring glide cycle!
          float t = uBirdTime;
          float glideWave = sin(t * 0.65 + aBirdAnim.z * 6.2831);
          float flapEnv = mix(0.18, 1.0, smoothstep(-0.35, 0.35, glideWave));
          float beat = sin(t * aBirdAnim.y + aBirdAnim.x - aWing * 0.95);
          float upGlide = 0.018 * aWing * (1.0 - flapEnv);
          transformed.y += (beat * 0.105 * pow(aWing, 1.12) * flapEnv + upGlide);
          // Slight inward wing-span pull at peak stroke so wings never stretch unnaturally
          transformed.x *= (1.0 - abs(beat) * 0.14 * aWing * flapEnv);
          // Subtle body counter-bob opposing wing downstroke
          transformed.y -= beat * 0.012 * (1.0 - aWing) * flapEnv;
        }`
      );
  };
  birdMat.customProgramCacheKey = () => 'bird_flap_v1';

  const birdInst = new THREE.InstancedMesh(birdGeo, birdMat, BIRD_COUNT);
  birdInst.name = 'soaringBirdFlocks';
  birdInst.castShadow = false; // tiny high-flying birds don't waste shadow-map draw calls
  birdInst.receiveShadow = false;
  birdInst.frustumCulled = false;

  interface BirdSpec {
    flock: 0 | 1;
    lag: number;
    latOff: number;
    altOff: number;
    scale: number;
    weavePhase: number;
  }
  const birdSpecs: BirdSpec[] = [];
  for (let i = 0; i < BIRD_COUNT; i++) {
    const isFlockA = i < 5;
    const rank = isFlockA ? i : (i - 5);
    const sideSign = (rank % 2 === 0 ? 1 : -1) * (rank === 0 ? 0 : 1);
    const vSpread = Math.ceil(rank * 0.5);
    birdSpecs.push({
      flock: isFlockA ? 0 : 1,
      lag: rank * (isFlockA ? 0.105 : 0.125) + (detRand(i * 11.7) - 0.5) * 0.03,
      latOff: sideSign * vSpread * (isFlockA ? 0.42 : 0.34) + (detRand(i * 23.1) - 0.5) * 0.24,
      altOff: (detRand(i * 41.3) - 0.5) * (isFlockA ? 0.54 : 0.42) + vSpread * 0.05,
      scale: (isFlockA ? 0.78 : 0.74) + detRand(i * 13.7) * 0.20,
      weavePhase: detRand(i * 53.9) * Math.PI * 2,
    });
    // Subtle natural plumage variation across swallows (slate-indigo) & martins (warm umber-slate)
    const tint = isFlockA
      ? new THREE.Color().setHSL(0.58 + (detRand(i * 5.3) - 0.5) * 0.06, 0.14, 0.90 + detRand(i * 9.1) * 0.12)
      : new THREE.Color().setHSL(0.08 + (detRand(i * 5.3) - 0.5) * 0.06, 0.18, 0.88 + detRand(i * 9.1) * 0.14);
    birdInst.setColorAt(i, tint);
  }
  if (birdInst.instanceColor) birdInst.instanceColor.needsUpdate = true;
  scene.add(birdInst);

  // Zero-allocation flight math helpers
  const bPos0 = new THREE.Vector3();
  const bPos1 = new THREE.Vector3();
  const bPos2 = new THREE.Vector3();
  const bFwd = new THREE.Vector3();
  const bAcc = new THREE.Vector3();
  const bRight = new THREE.Vector3();
  const bUp = new THREE.Vector3();
  const bWorldUp = new THREE.Vector3(0, 1, 0);
  const bMat4 = new THREE.Matrix4();
  const bScaleV = new THREE.Vector3();
  const bRotM = new THREE.Matrix4();

  function sampleFlockPos(flock: 0 | 1, u: number, latOff: number, altOff: number, weavePhase: number, out: THREE.Vector3) {
    if (flock === 0) {
      // High sweeping sky oval crossing over the forest pines, village chimney smoke, river valley & castle!
      // At u=0 (capture pose), flock glides prominently across upper-mid sky above village/river/castle!
      const ang = u * 0.24 - 0.82;
      const rx = 5.6 + Math.sin(ang * 2.0) * 0.55;
      const rz = 3.6 + Math.cos(ang * 1.5) * 0.45;
      const cx = -0.2 + Math.cos(ang) * rx;
      const cz = -1.6 + Math.sin(ang) * rz;
      const cy = 5.15 + Math.sin(ang * 2.0 + 0.5) * 0.52 + altOff + Math.sin(u * 1.4 + weavePhase) * 0.10;
      const rad = Math.hypot(cx + 0.2, cz + 1.6) || 1;
      const outX = (cx + 0.2) / rad;
      const outZ = (cz + 1.6) / rad;
      out.set(cx + outX * latOff, cy, cz + outZ * latOff);
    } else {
      // Nimble valley/castle patrol soaring cleanly ABOVE the ruined castle battlements & sunlit bridge!
      const ang = u * 0.34 + 0.85;
      const cx = 3.15 + Math.sin(ang) * 3.55;
      const cz = -0.35 + Math.sin(ang * 2.0) * 1.95;
      const cy = 4.55 + Math.cos(ang * 1.5) * 0.38 + altOff + Math.sin(u * 1.8 + weavePhase) * 0.08;
      const nx = Math.cos(ang) * 0.45;
      const nz = -Math.sin(ang) * 0.45;
      out.set(cx + nx * latOff, cy, cz + nz * latOff);
    }
  }

  function updateBirds(time: number) {
    birdTimeUniform.value = 1.35 + time;
    const eps = 0.05;
    for (let i = 0; i < BIRD_COUNT; i++) {
      const s = birdSpecs[i];
      const u = time - s.lag;
      sampleFlockPos(s.flock, u - eps, s.latOff, s.altOff, s.weavePhase, bPos0);
      sampleFlockPos(s.flock, u,       s.latOff, s.altOff, s.weavePhase, bPos1);
      sampleFlockPos(s.flock, u + eps, s.latOff, s.altOff, s.weavePhase, bPos2);

      bFwd.subVectors(bPos2, bPos0).normalize();
      // Centripetal acceleration -> authentic aerodynamic roll/bank into turns!
      bAcc.copy(bPos2).add(bPos0).addScaledVector(bPos1, -2.0).multiplyScalar(1 / (eps * eps));
      bRight.crossVectors(bWorldUp, bFwd).normalize();
      const bank = Math.max(-0.58, Math.min(0.58, -bAcc.dot(bRight) * 0.24));
      bUp.copy(bWorldUp).addScaledVector(bRight, Math.sin(bank)).normalize();
      bRight.crossVectors(bUp, bFwd).normalize();
      bUp.crossVectors(bFwd, bRight).normalize();

      bRotM.makeBasis(bRight, bUp, bFwd);
      bScaleV.setScalar(s.scale);
      bMat4.copy(bRotM).scale(bScaleV).setPosition(bPos1);
      birdInst.setMatrixAt(i, bMat4);
    }
    birdInst.instanceMatrix.needsUpdate = true;
  }
  updateBirds(0);

  // =========================================================================
  // 6. FLUTTERING MEADOW BUTTERFLIES (16 vivid swallowtail/morpho butterflies, 1 draw call!)
  // =========================================================================
  function createButterflyGeo(): THREE.BufferGeometry {
    const pos: number[] = [];
    const col: number[] = [];
    const wing: number[] = [];
    const idx: number[] = [];

    const pushV = (x: number, y: number, z: number, r: number, g: number, b: number, w: number) => {
      pos.push(x, y, z);
      col.push(r, g, b);
      wing.push(w);
    };

    // Tiny dark thorax/body along Z
    const b0 = pos.length / 3;
    pushV(0, 0.004,  0.022, 0.08, 0.07, 0.06, 0);
    pushV(-0.004, 0,  0.000, 0.08, 0.07, 0.06, 0);
    pushV( 0.004, 0,  0.000, 0.08, 0.07, 0.06, 0);
    pushV(0, -0.002, -0.024, 0.08, 0.07, 0.06, 0);
    idx.push(b0, b0 + 1, b0 + 2, b0 + 1, b0 + 3, b0 + 2);

    // Sculpted 4-wing swallowtail silhouette (explicit FrontSide top & underside -> vivid from every angle!)
    for (const side of [-1, 1]) {
      for (const flip of [false, true]) {
        const wb = pos.length / 3;
        const yo = flip ? -0.0012 : 0.0012;
        const sh = flip ? 0.84 : 1.0;
        // Forewing (swept forward-outward)
        pushV(side * 0.004, yo,  0.012, 0.14 * sh, 0.12 * sh, 0.10 * sh, 0.0);
        pushV(side * 0.056, yo + 0.006,  0.034, 0.98 * sh, 0.98 * sh, 0.98 * sh, 1.0);
        pushV(side * 0.050, yo + 0.003, -0.002, 0.88 * sh, 0.86 * sh, 0.84 * sh, 0.92);
        pushV(side * 0.004, yo, -0.004, 0.16 * sh, 0.14 * sh, 0.12 * sh, 0.0);
        // Hindwing (rounded scalloped lower wing)
        pushV(side * 0.042, yo + 0.001, -0.028, 0.92 * sh, 0.92 * sh, 0.92 * sh, 0.82);
        pushV(side * 0.016, yo,         -0.036, 0.72 * sh, 0.70 * sh, 0.68 * sh, 0.40);
        const ccw = (side === 1) ? !flip : flip;
        if (ccw) {
          idx.push(wb, wb + 1, wb + 2, wb, wb + 2, wb + 3);
          idx.push(wb + 3, wb + 2, wb + 4, wb + 3, wb + 4, wb + 5);
        } else {
          idx.push(wb, wb + 2, wb + 1, wb, wb + 3, wb + 2);
          idx.push(wb + 3, wb + 4, wb + 2, wb + 3, wb + 5, wb + 4);
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute('aWing', new THREE.Float32BufferAttribute(wing, 1));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return geo;
  }

  const BUTTERFLY_COUNT = 5;
  const bflyGeo = track(createButterflyGeo());
  const bflyPhases = new Float32Array(BUTTERFLY_COUNT * 2);
  for (let i = 0; i < BUTTERFLY_COUNT; i++) {
    bflyPhases[i * 2] = detRand(i * 29.3) * Math.PI * 2;
    bflyPhases[i * 2 + 1] = 13.5 + detRand(i * 17.9) * 5.0;
  }
  bflyGeo.setAttribute('aBflyAnim', new THREE.InstancedBufferAttribute(bflyPhases, 2));

  const bflyMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.45,
    metalness: 0.05,
    side: THREE.FrontSide,
  }));
  bflyMat.onBeforeCompile = (shader) => {
    shader.uniforms.uBirdTime = birdTimeUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uBirdTime;
        attribute float aWing;
        attribute vec2 aBflyAnim;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          // Rapid delicate butterfly wing clap rotating around body axis X!
          float ang = sin(uBirdTime * aBflyAnim.y + aBflyAnim.x) * 1.05 + 0.18;
          float sx = sign(transformed.x);
          float r = abs(transformed.x);
          float c = cos(ang * aWing);
          float s = sin(ang * aWing);
          transformed.x = sx * r * c;
          transformed.y += r * s;
        }`
      );
  };
  bflyMat.customProgramCacheKey = () => 'butterfly_clap_v1';

  const bflyInst = new THREE.InstancedMesh(bflyGeo, bflyMat, BUTTERFLY_COUNT);
  bflyInst.name = 'meadowButterflies';
  bflyInst.castShadow = false;
  bflyInst.receiveShadow = false;
  bflyInst.frustumCulled = false;

  // [homeX, homeZ, radius, altBase, speed, paletteHex]
  const bflyHomes: Array<[number, number, number, number, number, number]> = [
    [ 3.4,  5.5, 1.15, 0.42, 0.72, 0xffa61c], // Monarch amber over front-right wildflowers
    [ 4.4,  4.2, 1.05, 0.46, 0.68, 0xffe436], // Brimstone yellow
    [-2.6,  2.8, 1.05, 0.42, 0.76, 0x45c2ff], // Blue Morpho over cottage garden
    [-3.6,  4.3, 1.00, 0.42, 0.72, 0xfff2d2], // Cream-white over cove wildflowers
    [ 4.9,  1.4, 0.95, 0.46, 0.74, 0xff9620], // Monarch below castle path
  ];
  for (let i = 0; i < BUTTERFLY_COUNT; i++) {
    bflyInst.setColorAt(i, new THREE.Color(bflyHomes[i][5]));
  }
  if (bflyInst.instanceColor) bflyInst.instanceColor.needsUpdate = true;
  scene.add(bflyInst);

  const bflyEuler = new THREE.Euler();
  function updateButterflies(time: number) {
    for (let i = 0; i < BUTTERFLY_COUNT; i++) {
      const [hx, hz, rad, alt, spd] = bflyHomes[i];
      const ph = i * 2.13;
      const t = time * spd + ph;
      const x = hx + Math.sin(t) * rad + Math.cos(t * 2.3 + ph) * (rad * 0.28);
      const z = hz + Math.sin(t * 1.45 + 0.8) * (rad * 0.85);
      const y = getTerrainHeight(x, z) + alt + Math.sin(t * 3.1 + ph) * 0.14 + Math.cos(t * 1.9) * 0.08;
      // Forward direction from analytical derivative
      const dx = Math.cos(t) * rad - Math.sin(t * 2.3 + ph) * (rad * 0.28 * 2.3);
      const dz = Math.cos(t * 1.45 + 0.8) * (rad * 0.85 * 1.45);
      const yaw = Math.atan2(dx, dz);
      const pitch = -Math.cos(t * 3.1 + ph) * 0.22;
      bflyEuler.set(pitch, yaw, Math.sin(t * 2.2) * 0.22);
      bRotM.makeRotationFromEuler(bflyEuler);
      const sc = 1.05 + (i % 3) * 0.16;
      bScaleV.setScalar(sc);
      bMat4.copy(bRotM).scale(bScaleV).setPosition(x, y, z);
      bflyInst.setMatrixAt(i, bMat4);
    }
    bflyInst.instanceMatrix.needsUpdate = true;
  }
  updateButterflies(0);

  // =========================================================================
  // 7. SKIMMING IRIDESCENT RIVER DRAGONFLIES (9 hovering/darting dragonflies, 1 draw call!)
  // =========================================================================
  function createDragonflyGeo(): THREE.BufferGeometry {
    const pos: number[] = [];
    const col: number[] = [];
    const wing: number[] = [];
    const idx: number[] = [];

    const pushV = (x: number, y: number, z: number, r: number, g: number, b: number, w: number) => {
      pos.push(x, y, z);
      col.push(r, g, b);
      wing.push(w);
    };

    // Slender iridescent turquoise-emerald needle body along Z
    const segs: Array<[number, number, [number, number, number]]> = [
      [ 0.042, 0.008, [0.06, 0.42, 0.56]], // head
      [ 0.022, 0.010, [0.08, 0.58, 0.64]], // thorax
      [-0.010, 0.005, [0.06, 0.52, 0.68]], // mid abdomen
      [-0.086, 0.003, [0.04, 0.36, 0.58]], // tail tip
    ];
    const sides = 4;
    for (const [z, rad, c] of segs) {
      for (let k = 0; k < sides; k++) {
        const a = (k / sides) * Math.PI * 2;
        pushV(Math.cos(a) * rad, Math.sin(a) * rad, z, c[0], c[1], c[2], 0);
      }
    }
    for (let s = 0; s < segs.length - 1; s++) {
      const a0 = s * sides, b0 = (s + 1) * sides;
      for (let k = 0; k < sides; k++) {
        const kn = (k + 1) % sides;
        idx.push(a0 + k, a0 + kn, b0 + k, a0 + kn, b0 + kn, b0 + k);
      }
    }

    // 4 gossamer iridescent swept wings (fore & hind pair on both sides, explicit FrontSide!)
    const wingPairs: Array<[number, number, number]> = [
      [ 0.020, 0.072,  0.006], // forewings
      [ 0.006, 0.064, -0.004], // hindwings
    ];
    for (const [zBase, span, sweepZ] of wingPairs) {
      for (const side of [-1, 1]) {
        for (const flip of [false, true]) {
          const wb = pos.length / 3;
          const yo = flip ? -0.001 : 0.004;
          pushV(side * 0.006, yo, zBase + 0.004, 0.78, 0.94, 0.98, 0.0);
          pushV(side * span,  yo + 0.003, zBase + sweepZ + 0.007, 0.88, 0.98, 1.00, 1.0);
          pushV(side * span,  yo + 0.002, zBase + sweepZ - 0.005, 0.82, 0.95, 0.98, 1.0);
          pushV(side * 0.006, yo, zBase - 0.004, 0.78, 0.94, 0.98, 0.0);
          const ccw = (side === 1) ? !flip : flip;
          if (ccw) idx.push(wb, wb + 1, wb + 2, wb, wb + 2, wb + 3);
          else idx.push(wb, wb + 2, wb + 1, wb, wb + 3, wb + 2);
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute('aWing', new THREE.Float32BufferAttribute(wing, 1));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return geo;
  }

  const DRAGONFLY_COUNT = 3;
  const dflyGeo = track(createDragonflyGeo());
  const dflyPhases = new Float32Array(DRAGONFLY_COUNT);
  for (let i = 0; i < DRAGONFLY_COUNT; i++) dflyPhases[i] = i * 1.73;
  dflyGeo.setAttribute('aDflyPhase', new THREE.InstancedBufferAttribute(dflyPhases, 1));

  const dflyMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.24,
    metalness: 0.35,
    side: THREE.FrontSide,
  }));
  dflyMat.onBeforeCompile = (shader) => {
    shader.uniforms.uBirdTime = birdTimeUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uBirdTime;
        attribute float aWing;
        attribute float aDflyPhase;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          float buzz = sin(uBirdTime * 36.0 + aDflyPhase) * 0.018 * aWing;
          transformed.y += buzz;
        }`
      );
  };
  dflyMat.customProgramCacheKey = () => 'dragonfly_buzz_v1';

  const dflyInst = new THREE.InstancedMesh(dflyGeo, dflyMat, DRAGONFLY_COUNT);
  dflyInst.name = 'riverDragonflies';
  dflyInst.castShadow = false;
  dflyInst.receiveShadow = false;
  dflyInst.frustumCulled = false;
  scene.add(dflyInst);

  // [cx, cz, rx, rz, waterY, speed] hovering & zipping along the river & still rock pool!
  const dflyZones: Array<[number, number, number, number, number, number]> = [
    [-1.65,  5.45, 0.55, 0.45, 0.78, 0.85], // Still rock cove pool
    [ 1.35,  3.15, 0.65, 0.48, 1.05, 0.82], // Near stone bridge arch
    [ 2.55, -1.95, 0.72, 0.55, 1.18, 0.86], // Upper river pool
  ];
  const dflyEuler = new THREE.Euler();
  function updateDragonflies(time: number) {
    for (let i = 0; i < DRAGONFLY_COUNT; i++) {
      const [cx, cz, rx, rz, wy, spd] = dflyZones[i];
      const ph = i * 1.97;
      // Nonlinear time warp creates authentic dragonfly hover pauses + quick darting bursts!
      const rawT = time * spd + ph;
      const dartT = rawT + Math.sin(rawT * 2.0) * 0.36;
      const x = cx + Math.sin(dartT) * rx;
      const z = cz + Math.sin(dartT * 1.6 + 1.1) * rz;
      const y = wy + Math.sin(time * 2.8 + ph) * 0.08;
      const dx = Math.cos(dartT) * rx;
      const dz = Math.cos(dartT * 1.6 + 1.1) * rz * 1.6;
      dflyEuler.set(0.05, Math.atan2(dx, dz), 0);
      bRotM.makeRotationFromEuler(dflyEuler);
      bScaleV.setScalar(1.05 + (i % 3) * 0.14);
      bMat4.copy(bRotM).scale(bScaleV).setPosition(x, y, z);
      dflyInst.setMatrixAt(i, bMat4);
    }
    dflyInst.instanceMatrix.needsUpdate = true;
  }
  updateDragonflies(0);

  return {
    attachWalkGrid: attachSheepWalkGrid,
    setNight: (nightE: number) => {
      lifeNightAmt = nightE;
      beamUniforms.uNight.value = nightE;
    },
    update: (time: number, dt: number) => {
      // Never step backwards or by a hitch: the sheep springs are only stable for 0 <= dt.
      updateSheep(time, Math.max(0, Math.min(dt, 0.1)));
      updateRockingChair(time);
      updateBirds(time);
      updateButterflies(time);
      updateDragonflies(time);
      smokeUniforms.uTime.value = time;
      beamUniforms.uTime.value = time;
    },
  };
}
