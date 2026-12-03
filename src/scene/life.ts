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
  upperLids: THREE.Object3D[];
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
  const cSkin = hexToLinearRGB(0xc68860);
  const cCheek = hexToLinearRGB(0xb8644c);
  const cLip = hexToLinearRGB(0x9b5446);
  const cHair = hexToLinearRGB(0xd2c9bc);
  const cHairShade = hexToLinearRGB(0x8e857a);

  const evalHead = (x: number, y: number, z: number) => {
    const ax = Math.abs(x);
    // Warm sculpted cranium, jawline & neck blended seamlessly
    const neck = sdCapsule(x, y, z, 0, -0.022, -0.004, 0, 0.032, 0.004, 0.020, 0.0185);
    const skull = sdEllipsoid(x, y, z, 0, 0.066, 0.002, 0.041, 0.046, 0.044);
    const jaw = sdEllipsoid(x, y, z, 0, 0.036, 0.012, 0.033, 0.030, 0.034);
    let dFace = smin(smin(neck, skull, 0.015), jaw, 0.018);

    // Clean concave orbital hollows so high-res 3D glossy eyeballs & warm eyelids nestle naturally inside!
    const eyeSocket = sdEllipsoid(ax, y, z, 0.0158, 0.0655, 0.0445, 0.0102, 0.0086, 0.0102);
    dFace = smax(dFace, -eyeSocket, 0.0055);
    const cheek = sdEllipsoid(ax, y, z, 0.022, 0.049, 0.035, 0.014, 0.011, 0.012);
    const browRidge = sdCapsule(x, y, z, -0.024, 0.075, 0.040, 0.024, 0.075, 0.040, 0.0055, 0.0055);
    // Warm cozy smiling lower lip peeking gently underneath his walrus mustache
    const lowerLip = sdEllipsoid(x, y, z, 0, 0.0335, 0.0435, 0.0095, 0.0038, 0.0055);
    dFace = smin(dFace, cheek, 0.010);
    dFace = smin(dFace, browRidge, 0.008);
    dFace = smin(dFace, lowerLip, 0.003);

    // Prominent cozy sculpted grandfather nose (bridge + warm rounded tip + subtle nostrils) + sculpted ears
    const noseBridge = sdCapsule(x, y, z, 0, 0.069, 0.041, 0, 0.055, 0.052, 0.0062, 0.0092);
    const noseTip = sdEllipsoid(x, y, z, 0, 0.053, 0.053, 0.0098, 0.0092, 0.0102);
    const nostrilWing = sdEllipsoid(ax, y, z, 0.0068, 0.0505, 0.0485, 0.0046, 0.0042, 0.0046);
    const ear = sdEllipsoid(ax, y, z, 0.041, 0.058, 0.001, 0.0085, 0.015, 0.010);
    dFace = smin(dFace, smin(smin(noseBridge, noseTip, 0.0045), nostrilWing, 0.0035), 0.0055);
    dFace = smin(dFace, ear, 0.006);

    // Bushy sculpted silver eyebrows, sideburns, rear hair, sweeping dual-lobe walrus mustache & deeply locked full beard!
    const brow = sdCapsule(ax, y, z, 0.0055, 0.0765, 0.045, 0.0275, 0.0750, 0.039, 0.0046, 0.0038);
    const rearHair = sdEllipsoid(x, y, z, 0, 0.060, -0.022, 0.043, 0.036, 0.028);
    const sideburn = sdCapsule(ax, y, z, 0.036, 0.062, 0.008, 0.032, 0.032, 0.024, 0.011, 0.013);
    // Distinct sweeping walrus mustache with subtle upturned ends (clearly separated from lower beard!)
    const stacheInner = sdCapsule(ax, y, z, 0.0025, 0.0425, 0.0505, 0.016, 0.0395, 0.0475, 0.0072, 0.0068);
    const stacheOuter = sdCapsule(ax, y, z, 0.016,  0.0395, 0.0475, 0.028, 0.0365, 0.0395, 0.0065, 0.0044);
    const dStache = smin(stacheInner, stacheOuter, 0.004);
    const beardCore = sdEllipsoid(x, y, z, 0, 0.019, 0.031, 0.032, 0.028, 0.024);
    const beardTip = sdEllipsoid(x, y, z, 0, 0.001, 0.031, 0.021, 0.017, 0.017);
    // Sculpted layered beard locks flowing downward (kills marshmallow blob look!)
    const lockWave = Math.sin(x * 230.0 + Math.sin(y * 65.0) * 1.1) * 0.0019
      + Math.sin(x * 420.0 - y * 48.0) * 0.0009
      + (fbm2D(x * 58.0, y * 42.0 + z * 48.0, 2, 731) - 0.5) * 0.0024;
    let dBeard = smin(smin(rearHair, sideburn, 0.011), smin(beardCore, beardTip, 0.013), 0.013) - lockWave;
    // Carve gentle warm smile crease right under the mustache (subtle & friendly, never a harsh dark bar!)
    const mouthHollow = sdEllipsoid(x, y, z, 0, 0.0355, 0.0472, 0.010, 0.0024, 0.0048);
    dBeard = smax(dBeard, -mouthHollow, 0.003);

    const stacheStrand = Math.sin((y - 0.040) * 280.0 + ax * 140.0) * 0.0009;
    let dHair = smin(dBeard, dStache - stacheStrand, 0.0035);
    dHair = smin(dHair, brow - Math.sin(ax * 260.0 + y * 120.0) * 0.0007, 0.003);

    const dAll = smin(dFace, dHair, 0.0038);
    return { dAll, dFace, dHair, dStache, lowerLip };
  };

  const geo = buildSDFSurfaceNetsGeometry({
    min: [-0.060, -0.026, -0.060],
    max: [ 0.060,  0.120,  0.072],
    res: [50, 56, 50],
    smoothIterations: 2,
    evalSDF: (x, y, z) => evalHead(x, y, z).dAll,
    evalColor: (x, y, z, _nx, ny, nz) => {
      const p = evalHead(x, y, z);
      const ao = 0.72 + 0.30 * Math.max(0, ny * 0.55 + nz * 0.25 + 0.35);
      const micro = 0.94 + 0.12 * fbm2D(x * 68.0 + 1.3, y * 68.0 + z * 68.0, 2, 743);

      // Smooth blend between face skin and weathered silver hair/beard
      const tHair = Math.max(0, Math.min(1, (p.dFace - p.dHair) * 320.0 + 0.5));
      // Warm rosy flush across cheeks & nose tip + soft warm shadow inside orbital hollows + subtle smile lip
      const cheekDist = Math.hypot(Math.abs(x) - 0.022, (y - 0.049) * 1.2, (z - 0.040) * 1.1);
      const noseDist = Math.hypot(x, y - 0.053, z - 0.054);
      const socketDist = Math.hypot(Math.abs(x) - 0.0158, (y - 0.0655) * 1.15, (z - 0.042) * 1.1);
      const socketAO = 1.0 - Math.max(0, 1 - socketDist / 0.013) * 0.28;
      const lipMask = Math.max(0, Math.min(1, (0.0025 - p.lowerLip) * 360.0));
      const blush = Math.max(
        Math.max(0, 1 - cheekDist / 0.022) * 0.55,
        Math.max(0, 1 - noseDist / 0.017) * 0.65
      );
      let sr = (cSkin[0] + (cCheek[0] - cSkin[0]) * blush) * ao * micro * socketAO;
      let sg = (cSkin[1] + (cCheek[1] - cSkin[1]) * blush) * ao * micro * socketAO;
      let sb = (cSkin[2] + (cCheek[2] - cSkin[2]) * blush) * ao * micro * socketAO;
      sr = sr + (cLip[0] * ao - sr) * lipMask * 0.72;
      sg = sg + (cLip[1] * ao - sg) * lipMask * 0.72;
      sb = sb + (cLip[2] * ao - sb) * lipMask * 0.72;

      // Rich combed silver-white hair with sculpted lock contrast & darker underside shadow under mustache & chin!
      const lock1 = 0.5 + 0.5 * Math.sin(x * 230.0 + Math.sin(y * 65.0) * 1.1);
      const lock2 = 0.5 + 0.5 * Math.sin(x * 420.0 - y * 48.0);
      const underStache = 1.0 - 0.15 * Math.exp(-Math.pow((y - 0.033) / 0.006, 2) - Math.pow(x / 0.018, 2));
      const hMix = Math.max(0, Math.min(1, (0.28 + 0.50 * lock1 + 0.22 * lock2) * (0.58 + 0.42 * Math.max(0, ny + 0.35))));
      const hr = (cHairShade[0] + (cHair[0] - cHairShade[0]) * hMix) * ao * underStache;
      const hg = (cHairShade[1] + (cHair[1] - cHairShade[1]) * hMix) * ao * underStache;
      const hb = (cHairShade[2] + (cHair[2] - cHairShade[2]) * hMix) * ao * underStache;

      return [
        sr + (hr - sr) * tHair,
        sg + (hg - sg) * tHair,
        sb + (hb - sb) * tHair,
      ];
    },
  });
  if (!geo.attributes.uv) {
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count * 2), 2));
  }
  return geo;
}

/**
 * Adds fine procedural combed silver-hair strand shading (for beard/mustache/eyebrows) and warm
 * micro-pore skin finish to the grandfather's sculpted head material (kills smooth clay look up close!).
 */
function enhanceGrandfatherHeadMaterial(mat: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  mat.customProgramCacheKey = () => 'grandfatherHeadHairSkinV1';
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vHeadObjPos;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vHeadObjPos = position;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vHeadObjPos;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          // Automatically distinguish low-saturation silver hair/beard from warm peach-rosy skin!
          float cMax = max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b));
          float cMin = min(diffuseColor.r, min(diffuseColor.g, diffuseColor.b));
          float sat = (cMax - cMin) / max(cMax, 1e-4);
          float hairMask = 1.0 - smoothstep(0.16, 0.32, sat);
          // Fine combed silver hair-strand striations following beard flow & mustache sweep
          vec3 hp = vHeadObjPos;
          float wave = sin(hp.y * 85.0 + hp.z * 70.0) * 0.0014;
          float s1 = sin((hp.x + wave) * 620.0 + hp.z * 140.0) * 0.5 + 0.5;
          float s2 = sin((hp.x - wave * 0.7) * 1180.0 - hp.y * 95.0) * 0.5 + 0.5;
          float s3 = sin((hp.y * 460.0 + abs(hp.x) * 280.0)) * 0.5 + 0.5;
          float isStache = smoothstep(0.032, 0.042, hp.y) * (1.0 - smoothstep(0.046, 0.054, hp.y)) * smoothstep(0.034, 0.046, hp.z);
          float strand = mix(s1 * 0.58 + s2 * 0.42, s3 * 0.65 + s2 * 0.35, isStache);
          float hairMod = mix(0.84, 1.09, strand);
          // Subtle warm skin micro-texture (zero smooth plastic look!)
          float pore = sin(hp.x * 920.0) * sin(hp.y * 920.0) * sin(hp.z * 920.0);
          float skinMod = 1.0 + pore * 0.022;
          diffuseColor.rgb *= mix(skinMod, hairMod, hairMask);
        }`
      );
  };
  return mat;
}

/**
 * Generates a crisp, soulful storybook eye texture (warm ivory sclera with soft orbital shadow,
 * rich hazel-amber radial iris fibers, dark limbal ring, velvety pupil & subtle sunlit catchlights).
 */
function createGrandfatherEyeTexture(track: <T extends { dispose: () => void }>(obj: T) => T): THREE.CanvasTexture {
  const sz = 256;
  const c = document.createElement('canvas');
  c.width = c.height = sz;
  const ctx = c.getContext('2d')!;
  const cx = sz * 0.5, cy = sz * 0.5;

  // 1. Warm ivory-cream sclera with soft rosy-warm orbital shading around the perimeter (never harsh chalk white!)
  const scGrad = ctx.createRadialGradient(cx, cy - 6, sz * 0.08, cx, cy, sz * 0.50);
  scGrad.addColorStop(0.0, '#f4efe6');
  scGrad.addColorStop(0.58, '#ece3d5');
  scGrad.addColorStop(0.84, '#d2b8a3');
  scGrad.addColorStop(1.0, '#9e7660');
  ctx.fillStyle = scGrad;
  ctx.fillRect(0, 0, sz, sz);

  // 2. Crisp dark limbal outer ring + rich warm hazel-amber iris
  const irisR = sz * 0.255;
  const irisGrad = ctx.createRadialGradient(cx, cy, irisR * 0.16, cx, cy, irisR);
  irisGrad.addColorStop(0.0, '#9e7642');
  irisGrad.addColorStop(0.42, '#7d562d');
  irisGrad.addColorStop(0.80, '#4f3720');
  irisGrad.addColorStop(0.92, '#2a1c11');
  irisGrad.addColorStop(1.0, '#1f150e');
  ctx.beginPath();
  ctx.arc(cx, cy, irisR, 0, Math.PI * 2);
  ctx.fillStyle = irisGrad;
  ctx.fill();

  // 3. Fine radial iris stroma fibers & golden inner sunburst flecks
  ctx.save();
  ctx.translate(cx, cy);
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    const bright = (i % 3 === 0);
    ctx.strokeStyle = bright ? 'rgba(205, 162, 96, 0.34)' : 'rgba(34, 21, 11, 0.28)';
    ctx.lineWidth = bright ? 1.8 : 1.3;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * irisR * 0.36, Math.sin(a) * irisR * 0.36);
    ctx.lineTo(Math.cos(a) * irisR * 0.88, Math.sin(a) * irisR * 0.88);
    ctx.stroke();
  }
  ctx.restore();

  // 4. Deep velvety black pupil
  const pupilR = irisR * 0.45;
  const pGrad = ctx.createRadialGradient(cx, cy, pupilR * 0.2, cx, cy, pupilR * 1.12);
  pGrad.addColorStop(0.0, '#070504');
  pGrad.addColorStop(0.84, '#0c0907');
  pGrad.addColorStop(1.0, 'rgba(18, 12, 8, 0)');
  ctx.beginPath();
  ctx.arc(cx, cy, pupilR * 1.12, 0, Math.PI * 2);
  ctx.fillStyle = pGrad;
  ctx.fill();

  // 5. Soft upper-eyelid ambient shadow gradient across top of sclera & iris
  const lidShad = ctx.createLinearGradient(0, cy - irisR * 1.45, 0, cy + irisR * 0.15);
  lidShad.addColorStop(0.0, 'rgba(38, 20, 12, 0.48)');
  lidShad.addColorStop(0.55, 'rgba(38, 20, 12, 0.14)');
  lidShad.addColorStop(1.0, 'rgba(38, 20, 12, 0.0)');
  ctx.fillStyle = lidShad;
  ctx.fillRect(0, 0, sz, sz);

  // 6. Warm storybook specular catchlights (primary sunlit glint + tiny sky bounce speck)
  ctx.fillStyle = 'rgba(255, 250, 238, 0.92)';
  ctx.beginPath();
  ctx.ellipse(cx + irisR * 0.28, cy - irisR * 0.28, irisR * 0.14, irisR * 0.11, -0.45, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = 'rgba(225, 236, 255, 0.58)';
  ctx.beginPath();
  ctx.arc(cx - irisR * 0.24, cy + irisR * 0.26, irisR * 0.055, 0, Math.PI * 2);
  ctx.fill();

  const tex = track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Adds soulful glossy 3D eyeballs, warm sculpted blinking upper/lower eyelids, and brass reading spectacles
 * with subtle clear lenses to a grandfather `headGroup`.
 */
function addGrandfatherEyesAndSpectacles(
  headGroup: THREE.Group,
  matBrass: THREE.Material,
  track: <T extends { dispose: () => void }>(obj: T) => T
): THREE.Object3D[] {
  const eyeTex = createGrandfatherEyeTexture(track);
  const eyeMat = track(new THREE.MeshStandardMaterial({
    map: eyeTex,
    roughness: 0.09,
    metalness: 0.02,
    envMapIntensity: 1.35,
  }));
  const lidMat = track(new THREE.MeshStandardMaterial({
    color: 0xc2835c,
    roughness: 0.78,
    metalness: 0.01,
  }));
  const lashMat = track(new THREE.MeshStandardMaterial({
    color: 0x4b3022,
    roughness: 0.82,
    metalness: 0.0,
  }));
  const specGlassMat = track(new THREE.MeshStandardMaterial({
    color: 0xeaf4ff,
    roughness: 0.06,
    metalness: 0.05,
    transparent: true,
    opacity: 0.14,
    depthWrite: false,
    envMapIntensity: 1.45,
  }));

  // Smooth glossy eyeball with distortion-free front-projected planar UVs (zero polar pinching on iris/pupil!)
  const eyeR = 0.0064;
  const eyeballGeo = track(new THREE.SphereGeometry(eyeR, 20, 16));
  {
    const pos = eyeballGeo.attributes.position;
    const uv = eyeballGeo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
      if (pz >= 0) {
        uv.setXY(i, 0.5 + (px / eyeR) * 0.48, 0.5 + (py / eyeR) * 0.48);
      } else {
        uv.setXY(i, 0.04, 0.04);
      }
    }
  }

  // Warm skin upper eyelid dome + subtle dark lash rim hugging the front lip
  const upperLidGeo = track(new THREE.SphereGeometry(eyeR + 0.0007, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.52));
  const lashRimGeo = track(new THREE.TorusGeometry(eyeR + 0.00075, 0.00048, 6, 16, Math.PI));
  const lowerLidGeo = track(new THREE.SphereGeometry(eyeR + 0.0006, 16, 8, 0, Math.PI * 2, Math.PI * 0.62, Math.PI * 0.38));

  const upperLids: THREE.Object3D[] = [];
  for (const sx of [-1, 1]) {
    const eyePivot = new THREE.Group();
    eyePivot.position.set(sx * 0.0156, 0.0655, 0.0410);
    eyePivot.rotation.y = sx * 0.06;

    const eyeball = new THREE.Mesh(eyeballGeo, eyeMat);
    eyeball.name = sx < 0 ? 'villagerEyeLeft' : 'villagerEyeRight';
    eyePivot.add(eyeball);

    // Relaxed smiling grandfather upper eyelid (rotates smoothly for natural blinking!)
    const upperLidPivot = new THREE.Group();
    upperLidPivot.rotation.x = -0.34;
    const upperLid = new THREE.Mesh(upperLidGeo, lidMat);
    upperLidPivot.add(upperLid);
    const lashRim = new THREE.Mesh(lashRimGeo, lashMat);
    lashRim.rotation.x = Math.PI * 0.5;
    upperLidPivot.add(lashRim);
    eyePivot.add(upperLidPivot);
    upperLids.push(upperLidPivot);

    // Gentle warm lower eyelid cradling the bottom of the eye (kind smiling cheek warmth!)
    const lowerLid = new THREE.Mesh(lowerLidGeo, lidMat);
    lowerLid.rotation.x = 0.24;
    eyePivot.add(lowerLid);

    headGroup.add(eyePivot);
  }

  // Delicate wire-rim brass reading spectacles seated cleanly in front of his eyes & nose bridge!
  const lensRimGeo = track(new THREE.TorusGeometry(0.0102, 0.00125, 6, 18));
  const lensDiskGeo = track(new THREE.CircleGeometry(0.0096, 16));
  const wireGeo = track(new THREE.CylinderGeometry(0.00105, 0.00105, 1.0, 6));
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
    rim.position.set(sx * 0.0160, 0.0652, 0.0525);
    rim.rotation.y = sx * 0.14;
    headGroup.add(rim);

    const glass = new THREE.Mesh(lensDiskGeo, specGlassMat);
    glass.position.copy(rim.position);
    glass.rotation.copy(rim.rotation);
    headGroup.add(glass);

    addWire(sx * 0.0258, 0.0660, 0.0505, sx * 0.0410, 0.0630, 0.003);
  }
  addWire(-0.0056, 0.0665, 0.0535, 0.0056, 0.0665, 0.0535);

  return upperLids;
}

function buildSculptedCapGeometry(): THREE.BufferGeometry {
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

  const geo = buildSDFSurfaceNetsGeometry({
    min: [-0.060, -0.022, -0.068],
    max: [ 0.060,  0.046,  0.080],
    res: [32, 20, 34],
    smoothIterations: 2,
    evalSDF: (x, y, z) => evalCap(x, y, z).dCap,
    evalColor: (x, y, z, _nx, ny) => {
      const { brim } = evalCap(x, y, z);
      const isTrim = brim < 0.004 || y < 0.002 ? 0.45 : 0.0;
      const ao = 0.74 + 0.28 * Math.max(0, ny * 0.65 + 0.35);
      const k = (1.0 - isTrim * 0.28) * ao;
      return [k, k, k];
    },
  });
  if (!geo.attributes.uv) {
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count * 2), 2));
  }
  return geo;
}

/**
 * Applies seamless object-space triplanar fabric color + per-pixel bump mapping to a StandardMaterial
 * so sculpted SDF garments (wool cardigan, herringbone tweed trousers & flat cap) show crisp tactile
 * weave with ZERO UV seams and ZERO texture swimming while the rocking chair sways.
 */
function applyObjectTriplanarFabric(
  mat: THREE.MeshStandardMaterial,
  scale: number,
  cacheKey: string
): THREE.MeshStandardMaterial {
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vFabPos;
        varying vec3 vFabNorm;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vFabPos = position;
        vFabNorm = objectNormal;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vFabPos;
        varying vec3 vFabNorm;`
      )
      .replace(
        '#include <bumpmap_pars_fragment>',
        `#include <bumpmap_pars_fragment>
        #ifdef USE_BUMPMAP
          float sampleFabBumpTri( vec3 p, vec3 w ) {
            float sc = ${scale.toFixed(2)};
            float bx = texture2D( bumpMap, p.zy * sc ).x;
            float by = texture2D( bumpMap, p.xz * sc ).x;
            float bz = texture2D( bumpMap, p.xy * sc ).x;
            return bx * w.x + by * w.y + bz * w.z;
          }
        #endif`
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
          vec3 fabN = abs( normalize( vFabNorm ) );
          vec3 fabW = pow( fabN, vec3( 3.2 ) );
          fabW /= max( fabW.x + fabW.y + fabW.z, 1e-4 );
          float fabSc = ${scale.toFixed(2)};
          vec3 fabCol = texture2D( map, vFabPos.zy * fabSc ).rgb * fabW.x
                      + texture2D( map, vFabPos.xz * fabSc ).rgb * fabW.y
                      + texture2D( map, vFabPos.xy * fabSc ).rgb * fabW.z;
          diffuseColor.rgb *= fabCol;
        #endif`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#ifdef USE_BUMPMAP
          vec3 fabBN = abs( normalize( vFabNorm ) );
          vec3 fabBW = pow( fabBN, vec3( 3.2 ) );
          fabBW /= max( fabBW.x + fabBW.y + fabBW.z, 1e-4 );
          vec3 fabDpX = dFdx( vFabPos );
          vec3 fabDpY = dFdy( vFabPos );
          float fabH0 = sampleFabBumpTri( vFabPos, fabBW );
          float fabHx = sampleFabBumpTri( vFabPos + fabDpX, fabBW );
          float fabHy = sampleFabBumpTri( vFabPos + fabDpY, fabBW );
          vec2 fabDh = vec2( fabHx - fabH0, fabHy - fabH0 ) * bumpScale;
          normal = perturbNormalArb( - vViewPosition, normal, fabDh, faceDirection );
        #endif`
      );
  };
  return mat;
}

interface GrandfatherFabricMaterials {
  cardiganMat: THREE.MeshStandardMaterial;
  cardiganLoftMat: THREE.MeshStandardMaterial;
  cardiganPlainMat: THREE.MeshStandardMaterial;
  cardiganTrimMat: THREE.MeshStandardMaterial;
  tweedMat: THREE.MeshStandardMaterial;
  tweedLoftMat: THREE.MeshStandardMaterial;
  tweedPlainMat: THREE.MeshStandardMaterial;
  capTweedMat: THREE.MeshStandardMaterial;
  scarfMat: THREE.MeshStandardMaterial;
  scarfStripeMat: THREE.MeshStandardMaterial;
  shirtMat: THREE.MeshStandardMaterial;
  leatherMat: THREE.MeshStandardMaterial;
  soleMat: THREE.MeshStandardMaterial;
  buttonMat: THREE.MeshStandardMaterial;
  skinMat: THREE.MeshStandardMaterial;
  handSkinMat: THREE.MeshStandardMaterial;
}

/**
 * Generates crisp 256x256 procedural cable-knit wool & herringbone country tweed textures
 * for the grandfather's tailored outfit (zero blurry Play-Doh surfaces!).
 */
function createGrandfatherFabricMaterials(
  track: <T extends { dispose: () => void }>(obj: T) => T
): GrandfatherFabricMaterials {
  const sz = 256;

  // 1. Cable-knit wool sweater albedo + bump (crisp vertical V-stitch knit wales + warm yarn heather!)
  const cKnit = document.createElement('canvas'); cKnit.width = cKnit.height = sz;
  const bKnit = document.createElement('canvas'); bKnit.width = bKnit.height = sz;
  const ck = cKnit.getContext('2d')!;
  const bk = bKnit.getContext('2d')!;
  ck.fillStyle = '#38543e'; ck.fillRect(0, 0, sz, sz);
  bk.fillStyle = '#707070'; bk.fillRect(0, 0, sz, sz);

  const cols = 16;
  const rows = 24;
  const cw = sz / cols;
  const rh = sz / rows;
  for (let col = 0; col < cols; col++) {
    const cx = (col + 0.5) * cw;
    const isCable = col % 4 === 1;
    // Soft valley shadow between vertical knit columns
    ck.fillStyle = 'rgba(18, 30, 21, 0.34)';
    ck.fillRect(col * cw, 0, 2.2, sz);
    bk.fillStyle = '#2c2c2c';
    bk.fillRect(col * cw, 0, 2.2, sz);

    for (let row = 0; row < rows; row++) {
      const cy = (row + 0.5) * rh;
      const sway = isCable ? Math.sin((row / rows) * Math.PI * 4) * 2.4 : 0;
      // Classic knitted V-loop stitches (left & right angled yarn strands)
      for (const s of [-1, 1]) {
        const shade = ((col * 7 + row * 13) % 5) * 4;
        ck.strokeStyle = isCable
          ? `rgb(${70 + shade}, ${102 + shade}, ${76 + shade})`
          : `rgb(${58 + shade}, ${88 + shade}, ${64 + shade})`;
        ck.lineWidth = 2.6;
        ck.lineCap = 'round';
        ck.beginPath();
        ck.moveTo(cx + sway + s * (cw * 0.32), cy - rh * 0.42);
        ck.lineTo(cx + sway + s * (cw * 0.08), cy + rh * 0.38);
        ck.stroke();

        bk.strokeStyle = isCable ? '#dcdcdc' : '#bcbcbc';
        bk.lineWidth = 2.6;
        bk.lineCap = 'round';
        bk.beginPath();
        bk.moveTo(cx + sway + s * (cw * 0.32), cy - rh * 0.42);
        bk.lineTo(cx + sway + s * (cw * 0.08), cy + rh * 0.38);
        bk.stroke();
      }
    }
  }
  const knitColorTex = track(new THREE.CanvasTexture(cKnit));
  knitColorTex.colorSpace = THREE.SRGBColorSpace;
  knitColorTex.wrapS = knitColorTex.wrapT = THREE.RepeatWrapping;
  knitColorTex.anisotropy = 4;
  const knitBumpTex = track(new THREE.CanvasTexture(bKnit));
  knitBumpTex.wrapS = knitBumpTex.wrapT = THREE.RepeatWrapping;
  knitBumpTex.anisotropy = 4;

  // 2. Classic Country Herringbone Tweed albedo + bump (warm charcoal-brown woven chevrons + yarn flecks!)
  const cTweed = document.createElement('canvas'); cTweed.width = cTweed.height = sz;
  const bTweed = document.createElement('canvas'); bTweed.width = bTweed.height = sz;
  const ct = cTweed.getContext('2d')!;
  const bt = bTweed.getContext('2d')!;
  ct.fillStyle = '#4f4135'; ct.fillRect(0, 0, sz, sz);
  bt.fillStyle = '#787878'; bt.fillRect(0, 0, sz, sz);

  const bands = 16;
  const bw = sz / bands;
  for (let b = 0; b < bands; b++) {
    const x0 = b * bw;
    const dir = b % 2 === 0 ? 1 : -1;
    for (let y = -bw; y < sz + bw; y += 6) {
      const alt = (Math.floor((y + sz) / 6) % 2) === 0;
      ct.strokeStyle = alt ? 'rgba(118, 100, 82, 0.52)' : 'rgba(42, 33, 26, 0.56)';
      ct.lineWidth = 2.4;
      ct.beginPath();
      ct.moveTo(x0, y);
      ct.lineTo(x0 + bw, y + dir * bw * 0.65);
      ct.stroke();

      bt.strokeStyle = alt ? '#c4c4c4' : '#3a3a3a';
      bt.lineWidth = 2.2;
      bt.beginPath();
      bt.moveTo(x0, y);
      bt.lineTo(x0 + bw, y + dir * bw * 0.65);
      bt.stroke();
    }
  }
  // Subtle Donegal tweed colorful wool flecks
  for (let f = 0; f < 140; f++) {
    const fx = ((f * 73) % sz);
    const fy = ((f * 139) % sz);
    ct.fillStyle = f % 3 === 0 ? 'rgba(182, 152, 114, 0.32)' : 'rgba(28, 22, 17, 0.32)';
    ct.fillRect(fx, fy, 2.2, 2.2);
  }
  const tweedColorTex = track(new THREE.CanvasTexture(cTweed));
  tweedColorTex.colorSpace = THREE.SRGBColorSpace;
  tweedColorTex.wrapS = tweedColorTex.wrapT = THREE.RepeatWrapping;
  tweedColorTex.anisotropy = 4;
  const tweedBumpTex = track(new THREE.CanvasTexture(bTweed));
  tweedBumpTex.wrapS = tweedBumpTex.wrapT = THREE.RepeatWrapping;
  tweedBumpTex.anisotropy = 4;

  const cardiganMat = applyObjectTriplanarFabric(
    track(new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: knitColorTex,
      bumpMap: knitBumpTex,
      bumpScale: 0.0085,
      roughness: 0.90,
      metalness: 0.01,
    })),
    16.5,
    'grandfatherCardiganKnitV1'
  );

  const cardiganLoftMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    map: knitColorTex,
    bumpMap: knitBumpTex,
    bumpScale: 0.009,
    roughness: 0.90,
    metalness: 0.01,
  }));

  const cardiganPlainMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: knitColorTex,
    bumpMap: knitBumpTex,
    bumpScale: 0.008,
    roughness: 0.90,
    metalness: 0.01,
  }));

  const cardiganTrimMat = track(new THREE.MeshStandardMaterial({
    color: 0x263b2a,
    bumpMap: knitBumpTex,
    bumpScale: 0.007,
    roughness: 0.92,
    metalness: 0.01,
  }));

  const tweedMat = applyObjectTriplanarFabric(
    track(new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: tweedColorTex,
      bumpMap: tweedBumpTex,
      bumpScale: 0.0075,
      roughness: 0.90,
      metalness: 0.01,
    })),
    17.5,
    'grandfatherTrouserTweedV1'
  );

  const tweedLoftMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    map: tweedColorTex,
    bumpMap: tweedBumpTex,
    bumpScale: 0.008,
    roughness: 0.90,
    metalness: 0.01,
  }));

  const tweedPlainMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: tweedColorTex,
    bumpMap: tweedBumpTex,
    bumpScale: 0.007,
    roughness: 0.90,
    metalness: 0.01,
  }));

  const capTweedMat = applyObjectTriplanarFabric(
    track(new THREE.MeshStandardMaterial({
      color: 0xc29e78,
      vertexColors: true,
      map: tweedColorTex,
      bumpMap: tweedBumpTex,
      bumpScale: 0.0075,
      roughness: 0.88,
      metalness: 0.01,
    })),
    19.0,
    'grandfatherCapTweedV1'
  );

  const scarfMat = track(new THREE.MeshStandardMaterial({
    color: 0x922f25,
    bumpMap: knitBumpTex,
    bumpScale: 0.011,
    roughness: 0.90,
    metalness: 0.01,
  }));

  const scarfStripeMat = track(new THREE.MeshStandardMaterial({
    color: 0xc78f3a,
    bumpMap: knitBumpTex,
    bumpScale: 0.007,
    roughness: 0.88,
    metalness: 0.01,
  }));

  const shirtMat = track(new THREE.MeshStandardMaterial({
    color: 0xe6dac4,
    bumpMap: tweedBumpTex,
    bumpScale: 0.0025,
    roughness: 0.84,
    metalness: 0.0,
  }));

  const leatherMat = track(new THREE.MeshStandardMaterial({
    color: 0x3b2214,
    roughness: 0.42,
    metalness: 0.04,
  }));

  const soleMat = track(new THREE.MeshStandardMaterial({
    color: 0x1a120d,
    roughness: 0.82,
    metalness: 0.02,
  }));

  const buttonMat = track(new THREE.MeshStandardMaterial({
    color: 0x362214,
    roughness: 0.34,
    metalness: 0.05,
  }));

  const skinMat = track(new THREE.MeshStandardMaterial({
    color: 0xc4865e,
    roughness: 0.72,
    metalness: 0.01,
  }));

  const handSkinMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.70,
    metalness: 0.01,
  }));

  return {
    cardiganMat,
    cardiganLoftMat,
    cardiganPlainMat,
    cardiganTrimMat,
    tweedMat,
    tweedLoftMat,
    tweedPlainMat,
    capTweedMat,
    scarfMat,
    scarfStripeMat,
    shirtMat,
    leatherMat,
    soleMat,
    buttonMat,
    skinMat,
    handSkinMat,
  };
}

interface AnatomicalLoftRing {
  center: THREE.Vector3;
  right: THREE.Vector3;
  fwd: THREE.Vector3;
  rx: number;
  rz: number;
  v: number;
  ao?: number;
  /** Optional custom contour modifier returning [scaleX, scaleZ] and optional vertex color [r,g,b] for angle theta */
  shape?: (theta: number) => { sx: number; sz: number; aoMul?: number; col?: [number, number, number] };
}

/**
 * Builds a clean, watertight, UV-continuous, outward-wound polygonal lofted mesh from
 * anatomical cross-section rings (zero SurfaceNets voxel mush, zero stretched UV seams!).
 */
function buildAnatomicalLoftGeo(
  rings: ReadonlyArray<AnatomicalLoftRing>,
  radialSegs: number,
  uRepeat: number,
  capStart = true,
  capEnd = true
): THREE.BufferGeometry {
  const nRings = rings.length;
  const cols = radialSegs + 1; // duplicate seam column so UVs wrap cleanly with zero backward stretch
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  for (let r = 0; r < nRings; r++) {
    const ring = rings[r];
    const baseAo = ring.ao ?? 1.0;
    for (let c = 0; c <= radialSegs; c++) {
      const uFrac = c / radialSegs;
      const theta = uFrac * Math.PI * 2;
      const ct = Math.cos(theta);
      const st = Math.sin(theta);
      const mod = ring.shape ? ring.shape(theta) : null;
      const sx = mod ? mod.sx : ct;
      const sz = mod ? mod.sz : st;
      const px = ring.center.x + ring.right.x * (sx * ring.rx) + ring.fwd.x * (sz * ring.rz);
      const py = ring.center.y + ring.right.y * (sx * ring.rx) + ring.fwd.y * (sz * ring.rz);
      const pz = ring.center.z + ring.right.z * (sx * ring.rx) + ring.fwd.z * (sz * ring.rz);
      positions.push(px, py, pz);
      uvs.push(uFrac * uRepeat, ring.v);
      const k = baseAo * (mod?.aoMul ?? 1.0);
      if (mod?.col) {
        colors.push(mod.col[0] * k, mod.col[1] * k, mod.col[2] * k);
      } else {
        colors.push(k, k, k);
      }
    }
  }

  // Auto-detect winding from first non-degenerate quad so normals ALWAYS face outward!
  let flip = false;
  if (nRings >= 2) {
    const r0 = Math.min(Math.floor(nRings / 2), nRings - 2);
    const i0 = (r0 * cols) * 3;
    const i1 = (r0 * cols + 1) * 3;
    const i2 = ((r0 + 1) * cols) * 3;
    const p0 = new THREE.Vector3(positions[i0], positions[i0 + 1], positions[i0 + 2]);
    const eC = new THREE.Vector3(positions[i1] - p0.x, positions[i1 + 1] - p0.y, positions[i1 + 2] - p0.z);
    const eR = new THREE.Vector3(positions[i2] - p0.x, positions[i2 + 1] - p0.y, positions[i2 + 2] - p0.z);
    const nrm = new THREE.Vector3().crossVectors(eR, eC);
    const rad = p0.clone().sub(rings[r0].center);
    if (nrm.dot(rad) < 0) flip = true;
  }

  for (let r = 0; r < nRings - 1; r++) {
    for (let c = 0; c < radialSegs; c++) {
      const a = r * cols + c;
      const b = r * cols + c + 1;
      const d = (r + 1) * cols + c;
      const e = (r + 1) * cols + c + 1;
      if (!flip) {
        indices.push(a, d, b, b, d, e);
      } else {
        indices.push(a, b, d, b, e, d);
      }
    }
  }

  if (capStart) {
    const cIdx = positions.length / 3;
    const r0 = rings[0];
    positions.push(r0.center.x, r0.center.y, r0.center.z);
    uvs.push(uRepeat * 0.5, r0.v);
    let cr = 0, cg = 0, cb = 0;
    for (let c = 0; c < radialSegs; c++) {
      cr += colors[c * 3];
      cg += colors[c * 3 + 1];
      cb += colors[c * 3 + 2];
    }
    colors.push(cr / radialSegs, cg / radialSegs, cb / radialSegs);
    for (let c = 0; c < radialSegs; c++) {
      if (!flip) indices.push(cIdx, c, c + 1);
      else indices.push(cIdx, c + 1, c);
    }
  }

  if (capEnd) {
    const cIdx = positions.length / 3;
    const rl = rings[nRings - 1];
    positions.push(rl.center.x, rl.center.y, rl.center.z);
    uvs.push(uRepeat * 0.5, rl.v);
    const base = (nRings - 1) * cols;
    let cr = 0, cg = 0, cb = 0;
    for (let c = 0; c < radialSegs; c++) {
      cr += colors[(base + c) * 3];
      cg += colors[(base + c) * 3 + 1];
      cb += colors[(base + c) * 3 + 2];
    }
    colors.push(cr / radialSegs, cg / radialSegs, cb / radialSegs);
    for (let c = 0; c < radialSegs; c++) {
      if (!flip) indices.push(cIdx, base + c + 1, base + c);
      else indices.push(cIdx, base + c, base + c + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Exact anatomical ring table for the seated grandfather's tailored adult-male cardigan torso.
 * Shared between the lofted torso geometry AND exact analytic front-surface sampling (placket,
 * buttons, pockets, shirt inset, and 3D draped winter scarf) for sub-millimeter zero-clip alignment!
 */
interface TorsoRingSpec {
  y: number;
  cz: number;
  rx: number;
  rz: number;
  pec: number;   // pectoral chest definition
  vDip: number;  // V-neck front cardigan recession
  ao: number;
}

const SEATED_TORSO_SPECS: ReadonlyArray<TorsoRingSpec> = [
  { y: 0.194, cz: -0.017, rx: 0.072, rz: 0.046, pec: 0.00, vDip: 0.000, ao: 0.78 }, // bottom hem tuck
  { y: 0.204, cz: -0.018, rx: 0.076, rz: 0.049, pec: 0.00, vDip: 0.000, ao: 0.88 }, // cardigan hip hem
  { y: 0.226, cz: -0.022, rx: 0.074, rz: 0.048, pec: 0.00, vDip: 0.000, ao: 0.94 }, // lower waist
  { y: 0.254, cz: -0.026, rx: 0.072, rz: 0.047, pec: 0.05, vDip: 0.000, ao: 0.97 }, // natural waist
  { y: 0.284, cz: -0.031, rx: 0.075, rz: 0.049, pec: 0.16, vDip: 0.000, ao: 0.99 }, // lower ribcage
  { y: 0.312, cz: -0.035, rx: 0.079, rz: 0.051, pec: 0.35, vDip: 0.012, ao: 1.00 }, // mid chest / V-neck apex
  { y: 0.338, cz: -0.038, rx: 0.082, rz: 0.051, pec: 0.52, vDip: 0.040, ao: 1.00 }, // broad pectoral chest
  { y: 0.360, cz: -0.040, rx: 0.082, rz: 0.047, pec: 0.42, vDip: 0.068, ao: 0.99 }, // upper chest / shoulder line
  { y: 0.378, cz: -0.041, rx: 0.076, rz: 0.040, pec: 0.18, vDip: 0.085, ao: 0.96 }, // clavicle / acromion
  { y: 0.392, cz: -0.041, rx: 0.058, rz: 0.034, pec: 0.04, vDip: 0.060, ao: 0.92 }, // trapezius slope
  { y: 0.404, cz: -0.039, rx: 0.034, rz: 0.028, pec: 0.00, vDip: 0.020, ao: 0.86 }, // neck collar ring
];

function evalTorsoContour(spec: TorsoRingSpec, theta: number): { sx: number; sz: number; aoMul: number } {
  const ct = Math.cos(theta);
  const st = Math.sin(theta);
  // Squared-anatomical ribcage cross-section (not a round balloon cylinder!)
  const superPow = 0.86;
  let sx = Math.sign(ct) * Math.pow(Math.abs(ct), superPow);
  let sz = Math.sign(st) * Math.pow(Math.abs(st), superPow);

  // Broad subtle male pectoral fullness + natural sternum valley on front (st > 0)
  if (st > 0) {
    const pecLobe = Math.exp(-Math.pow((Math.abs(ct) - 0.44) / 0.28, 2));
    const sternumDip = Math.exp(-Math.pow(ct / 0.16, 2));
    sz += st * (spec.pec * (0.075 * pecLobe - 0.045 * sternumDip));
    // Subtle V-neck opening recess in upper center chest so shirt sits crisply inside!
    if (spec.vDip > 0) {
      const vMask = Math.exp(-Math.pow(ct / 0.26, 2));
      sz -= st * spec.vDip * vMask;
    }
  } else {
    // Subtle dorsal spine groove down the back
    const spine = Math.exp(-Math.pow(ct / 0.20, 2));
    sz += (-st) * 0.055 * spine;
  }

  // Subtle natural seated cardigan drape crease near waist sides
  const aoMul = 0.88 + 0.12 * Math.max(0, st * 0.55 + 0.45);
  return { sx, sz, aoMul };
}

function interpTorsoSpec(y: number): TorsoRingSpec {
  const arr = SEATED_TORSO_SPECS;
  if (y <= arr[0].y) return arr[0];
  if (y >= arr[arr.length - 1].y) return arr[arr.length - 1];
  for (let i = 0; i < arr.length - 1; i++) {
    const a = arr[i], b = arr[i + 1];
    if (y >= a.y && y <= b.y) {
      const t = (y - a.y) / (b.y - a.y);
      return {
        y,
        cz: a.cz + (b.cz - a.cz) * t,
        rx: a.rx + (b.rx - a.rx) * t,
        rz: a.rz + (b.rz - a.rz) * t,
        pec: a.pec + (b.pec - a.pec) * t,
        vDip: a.vDip + (b.vDip - a.vDip) * t,
        ao: a.ao + (b.ao - a.ao) * t,
      };
    }
  }
  return arr[arr.length - 1];
}

/** Exact analytic front-surface Z on the lofted cardigan torso at (x, y) (ZERO SDF artifacts, ZERO clipping!). */
function sampleTorsoFrontZ(x: number, y: number, includeVDip = true): number {
  const sp = interpTorsoSpec(y);
  const clamped = Math.max(-0.96, Math.min(0.96, x / Math.max(0.012, sp.rx)));
  // Invert superellipse X -> cos(theta)
  const ct = Math.sign(clamped) * Math.pow(Math.abs(clamped), 1 / 0.86);
  const theta = Math.acos(Math.max(-1, Math.min(1, ct))); // [0..PI] -> front hemisphere (sin >= 0)
  const spEval = includeVDip ? sp : { ...sp, vDip: 0 };
  const c = evalTorsoContour(spEval, theta);
  return sp.cz + c.sz * sp.rz;
}

/** Exact surface normal on the front of the lofted cardigan torso at (x, y). */
function sampleTorsoFrontFrame(x: number, y: number, includeVDip = true): {
  z: number;
  out: THREE.Vector3;
  right: THREE.Vector3;
} {
  const eps = 0.005;
  const z0 = sampleTorsoFrontZ(x, y, includeVDip);
  const zR = sampleTorsoFrontZ(x + eps, y, includeVDip);
  const zU = sampleTorsoFrontZ(x, y + eps, includeVDip);
  const out = new THREE.Vector3(-(zR - z0) / eps, -(zU - z0) / eps, 1.0).normalize();
  const right = new THREE.Vector3(1.0, 0.0, (zR - z0) / eps).normalize();
  return { z: z0, out, right };
}

function buildHumanoidCardiganTorsoGeo(): THREE.BufferGeometry {
  const rightAxis = new THREE.Vector3(1, 0, 0);
  const fwdAxis = new THREE.Vector3(0, 0, 1);
  const y0 = SEATED_TORSO_SPECS[0].y;
  const rings: AnatomicalLoftRing[] = SEATED_TORSO_SPECS.map((sp) => ({
    center: new THREE.Vector3(0, sp.y, sp.cz),
    right: rightAxis,
    fwd: fwdAxis,
    rx: sp.rx,
    rz: sp.rz,
    v: (sp.y - y0) * 14.5, // vertical cable-knit wool grain!
    ao: sp.ao,
    shape: (theta) => {
      const c = evalTorsoContour(sp, theta);
      // Subtle underarm AO right below the shoulder armholes
      const sideMask = Math.pow(Math.abs(Math.cos(theta)), 3.0);
      const pitY = Math.exp(-Math.pow((sp.y - 0.326) / 0.028, 2));
      return { sx: c.sx, sz: c.sz, aoMul: c.aoMul * (1.0 - 0.16 * sideMask * pitY) };
    },
  }));
  return buildAnatomicalLoftGeo(rings, 32, 6.0, true, true);
}

interface LimbNode {
  pos: THREE.Vector3;
  rx: number; // cross-section semi-axis along local side
  ry: number; // cross-section semi-axis along local up/bend plane
  fold?: number; // localized inner-joint cloth compression ripple
  ao?: number;
}

/**
 * Builds a clean anatomical set-in sleeve (deltoid cap -> bicep/tricep -> structured bent elbow
 * with crisp inner-crook fabric folds -> brachioradialis forearm -> slim oval wrist!).
 */
function buildHumanoidSleeveGeo(
  nodes: ReadonlyArray<LimbNode>,
  sideSign: -1 | 1
): { sleeveGeo: THREE.BufferGeometry; elbowPatchGeo: THREE.BufferGeometry; endDir: THREE.Vector3 } {
  const pts = nodes.map((n) => n.pos);
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.45);
  const samples = 24;
  const rings: AnatomicalLoftRing[] = [];

  // Smooth parallel-transport frames so there is ZERO twisting along the bend!
  const tangents: THREE.Vector3[] = [];
  for (let i = 0; i <= samples; i++) {
    tangents.push(curve.getTangent(i / samples).normalize());
  }
  const initUp = new THREE.Vector3(0, 0, 1);
  let prevRight = new THREE.Vector3().crossVectors(tangents[0], initUp).normalize();
  if (prevRight.lengthSq() < 1e-4) prevRight.set(1, 0, 0);
  let prevFwd = new THREE.Vector3().crossVectors(prevRight, tangents[0]).normalize();

  let arcLen = 0;
  let prevPos = curve.getPoint(0);

  // Store elbow-region frame data so we can conform a flush 1.5mm suede patch right on the outer elbow!
  const elbowFrames: Array<{ pos: THREE.Vector3; out: THREE.Vector3; right: THREE.Vector3; rx: number; ry: number }> = [];

  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const pos = curve.getPoint(t);
    if (i > 0) arcLen += pos.distanceTo(prevPos);
    prevPos = pos;

    const tan = tangents[i];
    if (i > 0) {
      const q = new THREE.Quaternion().setFromUnitVectors(tangents[i - 1], tan);
      prevRight = prevRight.clone().applyQuaternion(q).normalize();
      prevFwd = new THREE.Vector3().crossVectors(prevRight, tan).normalize();
    }

    // Interpolate anatomical cross-section radii & fold intensity from control nodes
    const fIdx = t * (nodes.length - 1);
    const i0 = Math.min(Math.floor(fIdx), nodes.length - 2);
    const frac = fIdx - i0;
    const n0 = nodes[i0], n1 = nodes[i0 + 1];
    const rx = n0.rx + (n1.rx - n0.rx) * frac;
    const ry = n0.ry + (n1.ry - n0.ry) * frac;
    const fold = (n0.fold ?? 0) + ((n1.fold ?? 0) - (n0.fold ?? 0)) * frac;
    const ao = (n0.ao ?? 0.96) + ((n1.ao ?? 0.96) - (n0.ao ?? 0.96)) * frac;

    const rVec = prevRight.clone();
    const fVec = prevFwd.clone();
    const isShoulderSeam = Math.exp(-Math.pow((t - 0.14) / 0.055, 2));

    rings.push({
      center: pos,
      right: rVec,
      fwd: fVec,
      rx,
      ry: undefined as never,
      rz: ry,
      v: arcLen * 15.0,
      ao: ao * (1.0 - 0.07 * isShoulderSeam), // gentle natural armhole seam shadow (no Tudor pinch!)
      shape: (theta) => {
        const ct = Math.cos(theta);
        const st = Math.sin(theta);
        // Subtle knit compression folds on inner elbow crook, smooth taut wool on outer elbow!
        const ripple = fold * Math.sin(t * Math.PI * 16.0 + st * 2.2) * Math.max(0, st);
        const rScale = 1.0 + ripple;
        return {
          sx: ct * rScale,
          sz: st * rScale,
          aoMul: 0.90 + 0.10 * Math.max(0, 0.55 - st * 0.45) - Math.max(0, -ripple * 3.0),
        };
      },
    } as AnatomicalLoftRing);

    // Collect outer-back elbow frames around t in [0.43..0.58] for flush suede elbow patch
    if (t >= 0.43 && t <= 0.58) {
      const outDir = new THREE.Vector3(sideSign * 0.65, -0.25, -0.72).normalize();
      outDir.addScaledVector(tan, -outDir.dot(tan)).normalize();
      const sideAxis = new THREE.Vector3().crossVectors(tan, outDir).normalize();
      const surfDist = Math.max(rx, ry) * 1.04 + 0.0020;
      elbowFrames.push({
        pos: pos.clone().addScaledVector(outDir, surfDist),
        out: outDir,
        right: sideAxis,
        rx,
        ry,
      });
    }
  }

  const sleeveGeo = buildAnatomicalLoftGeo(rings, 22, 2.5, true, true);
  const endDir = tangents[samples].clone();

  // Build crisp curved oval suede elbow patch conforming smoothly (1.2mm thick) onto the outer elbow!
  const patchFrames = elbowFrames.map((ef, idx) => {
    const u = idx / Math.max(1, elbowFrames.length - 1);
    const oval = Math.sin(u * Math.PI);
    return {
      pos: ef.pos,
      out: ef.out,
      right: ef.right,
      hw: 0.0115 * Math.max(0.28, Math.sqrt(oval)),
      ht: 0.0012,
      v: u,
    };
  });
  const elbowPatchGeo = buildFlatRibbonGeo(patchFrames);

  return { sleeveGeo, elbowPatchGeo, endDir };
}

/**
 * Builds crisp tailored herringbone-tweed seated trousers (ZERO blobby clay U-pretzel!):
 *  - Seated pelvis/seat block nestled cleanly on the crimson chair cushion under the cardigan hem
 *  - Separate left & right lofted trouser legs with real hip fullness, crisp tailored front press
 *    creases down the thigh & shin, natural knee bend clearing the chair front edge, calf taper,
 *    and real folded turn-up trouser cuffs!
 */
function buildTailoredTrousersGroup(
  mats: GrandfatherFabricMaterials,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  castShadow: boolean
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'villagerTailoredTrousers';

  // 1. Seated pelvis / trouser seat resting on the crimson cushion (fills inner lap below cardigan hem cleanly!)
  const pelvRight = new THREE.Vector3(1, 0, 0);
  const pelvFwd = new THREE.Vector3(0, 0, 1);
  const pelvSpecs: Array<[number, number, number, number, number]> = [
    [0.172, -0.008, 0.068, 0.046, 0.76],
    [0.186, -0.006, 0.074, 0.050, 0.88],
    [0.195, -0.014, 0.070, 0.043, 0.84],
    [0.205, -0.020, 0.062, 0.036, 0.76],
  ];
  const pelvRings: AnatomicalLoftRing[] = pelvSpecs.map(([y, cz, rx, rz, ao], i) => ({
    center: new THREE.Vector3(0, y, cz),
    right: pelvRight,
    fwd: pelvFwd,
    rx,
    rz,
    v: i * 0.45,
    ao,
    shape: (theta) => {
      const ct = Math.cos(theta), st = Math.sin(theta);
      return {
        sx: Math.sign(ct) * Math.pow(Math.abs(ct), 0.84),
        sz: Math.sign(st) * Math.pow(Math.abs(st), 0.84),
      };
    },
  }));
  const pelvisMesh = new THREE.Mesh(track(buildAnatomicalLoftGeo(pelvRings, 24, 4.5, true, true)), mats.tweedLoftMat);
  pelvisMesh.castShadow = castShadow;
  pelvisMesh.receiveShadow = true;
  group.add(pelvisMesh);

  // 2. Separate Left & Right Tailored Trouser Legs with crisp pressed front creases & turn-up cuffs!
  const legSpecs: Array<{
    side: -1 | 1;
    nodes: Array<{ pos: THREE.Vector3; rx: number; ry: number; crease: number; ao: number }>;
  }> = [
    {
      side: -1,
      nodes: [
        { pos: new THREE.Vector3(-0.040, 0.195, -0.016), rx: 0.034, ry: 0.030, crease: 0.25, ao: 0.84 }, // hip socket tucked under cardigan hem
        { pos: new THREE.Vector3(-0.047, 0.197,  0.046), rx: 0.034, ry: 0.031, crease: 1.00, ao: 0.98 }, // mid-thigh
        { pos: new THREE.Vector3(-0.052, 0.194,  0.104), rx: 0.030, ry: 0.029, crease: 0.85, ao: 1.00 }, // above knee
        { pos: new THREE.Vector3(-0.054, 0.183,  0.128), rx: 0.028, ry: 0.028, crease: 0.65, ao: 0.98 }, // knee cap bend (clears seat!)
        { pos: new THREE.Vector3(-0.055, 0.146,  0.135), rx: 0.026, ry: 0.027, crease: 0.90, ao: 0.96 }, // upper calf
        { pos: new THREE.Vector3(-0.054, 0.104,  0.137), rx: 0.023, ry: 0.024, crease: 0.80, ao: 0.93 }, // lower shin
        { pos: new THREE.Vector3(-0.053, 0.072,  0.136), rx: 0.021, ry: 0.022, crease: 0.50, ao: 0.88 }, // ankle hem
      ],
    },
    {
      side: 1,
      nodes: [
        { pos: new THREE.Vector3( 0.040, 0.195, -0.016), rx: 0.034, ry: 0.030, crease: 0.25, ao: 0.84 }, // hip socket tucked under cardigan hem
        { pos: new THREE.Vector3( 0.046, 0.196,  0.044), rx: 0.034, ry: 0.031, crease: 1.00, ao: 0.98 }, // mid-thigh
        { pos: new THREE.Vector3( 0.050, 0.193,  0.099), rx: 0.030, ry: 0.029, crease: 0.85, ao: 1.00 }, // above knee
        { pos: new THREE.Vector3( 0.052, 0.182,  0.120), rx: 0.028, ry: 0.028, crease: 0.65, ao: 0.98 }, // knee cap bend
        { pos: new THREE.Vector3( 0.051, 0.145,  0.125), rx: 0.026, ry: 0.027, crease: 0.90, ao: 0.96 }, // upper calf
        { pos: new THREE.Vector3( 0.050, 0.102,  0.125), rx: 0.023, ry: 0.024, crease: 0.80, ao: 0.93 }, // lower shin
        { pos: new THREE.Vector3( 0.049, 0.070,  0.123), rx: 0.021, ry: 0.022, crease: 0.50, ao: 0.88 }, // ankle hem
      ],
    },
  ];

  for (const leg of legSpecs) {
    const curve = new THREE.CatmullRomCurve3(leg.nodes.map((n) => n.pos), false, 'centripetal', 0.4);
    const segs = 24;
    const rings: AnatomicalLoftRing[] = [];
    let arc = 0;
    let prevP = curve.getPoint(0);

    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const p = curve.getPoint(t);
      if (i > 0) arc += p.distanceTo(prevP);
      prevP = p;
      const tan = curve.getTangent(t).normalize();
      // Right axis stays horizontal (+X), front/top crease axis is orthogonal to tan & right!
      const right = new THREE.Vector3(1, 0, 0);
      right.addScaledVector(tan, -right.dot(tan)).normalize();
      const creaseDir = new THREE.Vector3().crossVectors(tan, right).normalize(); // points UP on thigh & FORWARD on shin!

      const fIdx = t * (leg.nodes.length - 1);
      const i0 = Math.min(Math.floor(fIdx), leg.nodes.length - 2);
      const frac = fIdx - i0;
      const a = leg.nodes[i0], b = leg.nodes[i0 + 1];
      const rx = a.rx + (b.rx - a.rx) * frac;
      const ry = a.ry + (b.ry - a.ry) * frac;
      const crease = a.crease + (b.crease - a.crease) * frac;
      const ao = a.ao + (b.ao - a.ao) * frac;

      rings.push({
        center: p,
        right,
        fwd: creaseDir,
        rx,
        rz: ry,
        v: arc * 15.5,
        ao,
        shape: (theta) => {
          const ct = Math.cos(theta);
          const st = Math.sin(theta);
          // Crisp pressed tailor's trouser crease along top of thigh & front of shin (st > 0)
          const frontPeak = st > 0 ? Math.pow(st, 6.0) * 0.105 * crease : 0;
          // Gentle inner-thigh AO shadow where legs sit near each other
          const innerMask = Math.max(0, -leg.side * ct);
          const lapShade = 1.0 - 0.14 * innerMask * Math.max(0, 1.0 - t * 1.8);
          return {
            sx: ct * (1.0 - frontPeak * 0.25),
            sz: st * (1.0 + frontPeak),
            aoMul: lapShade * (0.90 + 0.10 * Math.max(0, st * 0.5 + 0.5)),
          };
        },
      });
    }

    const legMesh = new THREE.Mesh(track(buildAnatomicalLoftGeo(rings, 24, 3.0, true, true)), mats.tweedLoftMat);
    legMesh.castShadow = castShadow;
    legMesh.receiveShadow = true;
    group.add(legMesh);

    // Crisp folded turn-up trouser cuff band at the ankle (real flat turned wool cuff, NOT a rubber donut!)
    const endPos = leg.nodes[leg.nodes.length - 1].pos;
    const cuffRings: AnatomicalLoftRing[] = [
      { center: new THREE.Vector3(endPos.x, endPos.y - 0.004, endPos.z), right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: 0.0225, rz: 0.0235, v: 0.0, ao: 0.82 },
      { center: new THREE.Vector3(endPos.x, endPos.y - 0.001, endPos.z), right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: 0.0242, rz: 0.0252, v: 0.15, ao: 0.94 },
      { center: new THREE.Vector3(endPos.x, endPos.y + 0.011, endPos.z), right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: 0.0244, rz: 0.0254, v: 0.65, ao: 0.96 },
      { center: new THREE.Vector3(endPos.x, endPos.y + 0.014, endPos.z), right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: 0.0218, rz: 0.0228, v: 0.80, ao: 0.84 },
    ];
    const cuffMesh = new THREE.Mesh(track(buildAnatomicalLoftGeo(cuffRings, 20, 2.8, false, false)), mats.tweedLoftMat);
    cuffMesh.castShadow = castShadow;
    cuffMesh.receiveShadow = true;
    group.add(cuffMesh);
  }

  return group;
}

/**
 * Clean sculpted herringbone-tweed trousers-only Lower Body SDF (used by Train Engineer Grandfather).
 * Both knees clear the front edge of the cab seat cleanly.
 */
function buildSculptedLowerBodyGeometry(): THREE.BufferGeometry {
  const evalLower = (x: number, y: number, z: number) => {
    const pelvis = sdRoundBox(x, y, z, 0, 0.200, -0.010, 0.056, 0.024, 0.044, 0.020);

    // Relaxed asymmetrical seated trousers bending cleanly OVER the seat front edge
    const lThigh = sdCapsule(x, y, z, -0.038, 0.202, -0.010, -0.048, 0.194, 0.118, 0.030, 0.024);
    const lShin  = sdCapsule(x, y, z, -0.048, 0.194,  0.118, -0.052, 0.072, 0.136, 0.023, 0.019);
    const lLeg = smin(lThigh, lShin, 0.015);

    const rThigh = sdCapsule(x, y, z, 0.038, 0.202, -0.010, 0.048, 0.192, 0.112, 0.030, 0.024);
    const rShin  = sdCapsule(x, y, z, 0.048, 0.192,  0.112, 0.048, 0.070, 0.122, 0.023, 0.019);
    const rLeg = smin(rThigh, rShin, 0.015);

    let dPants = smin(smin(pelvis, lLeg, 0.018), rLeg, 0.018);
    // Natural trouser knee & lap crease folds
    dPants -= (fbm2D(x * 34.0 + 1.1, y * 38.0 + z * 34.0, 2, 787) - 0.5) * 0.0022;
    return dPants;
  };

  const geo = buildSDFSurfaceNetsGeometry({
    min: [-0.100, 0.048, -0.082],
    max: [ 0.100, 0.248,  0.178],
    res: [42, 42, 42],
    smoothIterations: 2,
    evalSDF: evalLower,
    evalColor: (x, y, _z, _nx, ny, nz) => {
      const ao = 0.72 + 0.30 * Math.max(0, ny * 0.55 + nz * 0.20 + 0.40);
      const lapShade = 1.0 - 0.16 * Math.exp(-Math.pow(x / 0.026, 2) - Math.pow((y - 0.185) / 0.04, 2));
      const k = ao * lapShade;
      return [k, k, k];
    },
  });
  if (!geo.attributes.uv) {
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count * 2), 2));
  }
  return geo;
}

/**
 * Adds handcrafted cobbled leather ankle boots (welted sole, stacked heel, stitched toe cap,
 * tongue, laces & gleaming tiny brass eyelets) — plus optional folded cuff ring for the engineer.
 */
function addGrandfatherBootsAndBelt(
  g: THREE.Group,
  mats: GrandfatherFabricMaterials,
  _matBrass: THREE.Material,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  castShadow: boolean,
  customAnkles?: ReadonlyArray<{ x: number; y: number; z: number; yaw: number }>,
  includeTorusCuff = true
): void {
  const cuffGeo = includeTorusCuff ? track(new THREE.TorusGeometry(0.0195, 0.0042, 8, 18)) : null;
  if (cuffGeo) cuffGeo.rotateX(Math.PI * 0.5);

  const ankleSpecs = customAnkles ?? [
    { x: -0.052, y: 0.072, z: 0.136, yaw: -0.05 },
    { x:  0.048, y: 0.070, z: 0.122, yaw:  0.06 },
  ];

  // Shared boot sub-geometries (crisp silhouette, zero melted Play-Doh!)
  const collarGeo = track(new THREE.CylinderGeometry(0.0175, 0.0195, 0.032, 14));
  const vampGeo = track(new THREE.SphereGeometry(0.0185, 16, 12));
  vampGeo.scale(1.06, 0.82, 1.55);
  const toeCapGeo = track(new THREE.SphereGeometry(0.0155, 14, 10));
  toeCapGeo.scale(1.05, 0.72, 1.08);
  const soleGeo = track(new THREE.CapsuleGeometry(0.0185, 0.034, 6, 12));
  soleGeo.rotateX(Math.PI * 0.5);
  soleGeo.scale(1.08, 0.34, 1.0);
  const heelGeo = track(new THREE.CylinderGeometry(0.0165, 0.0175, 0.013, 12));
  const laceGeo = track(new THREE.CylinderGeometry(0.0014, 0.0014, 0.016, 6));
  laceGeo.rotateZ(Math.PI * 0.5);

  for (const a of ankleSpecs) {
    const footGrp = new THREE.Group();
    footGrp.position.set(a.x, a.y, a.z);
    footGrp.rotation.y = a.yaw;

    // Folded tweed trouser turn-up cuff right above the boot collar (when not built into tailored trousers)
    if (cuffGeo) {
      const cuff = new THREE.Mesh(cuffGeo, mats.tweedPlainMat);
      cuff.position.set(0, 0.002, 0);
      cuff.castShadow = castShadow;
      footGrp.add(cuff);
    }

    // Boot ankle shaft
    const shaft = new THREE.Mesh(collarGeo, mats.leatherMat);
    shaft.position.set(0, -0.016, 0.001);
    shaft.castShadow = castShadow;
    footGrp.add(shaft);

    // Burnished leather vamp & stitched rounded toe cap
    const vamp = new THREE.Mesh(vampGeo, mats.leatherMat);
    vamp.position.set(0, -0.025, 0.016);
    vamp.castShadow = castShadow;
    footGrp.add(vamp);

    const toeCap = new THREE.Mesh(toeCapGeo, mats.leatherMat);
    toeCap.position.set(0, -0.027, 0.031);
    footGrp.add(toeCap);

    // Thick dark welted leather sole + distinct stacked heel block
    const sole = new THREE.Mesh(soleGeo, mats.soleMat);
    sole.position.set(0, -0.036, 0.016);
    sole.castShadow = castShadow;
    footGrp.add(sole);

    const heel = new THREE.Mesh(heelGeo, mats.soleMat);
    heel.position.set(0, -0.037, -0.004);
    footGrp.add(heel);

    // 3 crisp boot laces across the instep + gleaming tiny brass eyelets!
    const eyeletGeo = track(new THREE.SphereGeometry(0.0014, 6, 5));
    for (let l = 0; l < 3; l++) {
      const ly = -0.009 - l * 0.0055;
      const lz = 0.016 + l * 0.0045;
      const lace = new THREE.Mesh(laceGeo, mats.soleMat);
      lace.position.set(0, ly, lz);
      lace.rotation.x = 0.25;
      footGrp.add(lace);
      for (const ex of [-0.0085, 0.0085]) {
        const eye = new THREE.Mesh(eyeletGeo, _matBrass);
        eye.position.set(ex, ly, lz - 0.0005);
        footGrp.add(eye);
      }
    }

    g.add(footGrp);
  }
}

/**
 * Builds a smooth, flat rounded-edge fabric ribbon conforming 1:1 to an explicit array of
 * center points + outward normals + half-widths + half-thicknesses (ZERO cylindrical sausage tubes!).
 */
function buildFlatRibbonGeo(
  frames: ReadonlyArray<{ pos: THREE.Vector3; out: THREE.Vector3; right: THREE.Vector3; hw: number; ht: number; v: number }>
): THREE.BufferGeometry {
  // Smooth rounded-rectangle cross-section (10 points around perimeter)
  const prof: Array<[number, number, number]> = [
    [-1.00,  0.00, 0.00],
    [-0.86,  0.80, 0.12],
    [-0.35,  1.00, 0.25],
    [ 0.35,  1.00, 0.38],
    [ 0.86,  0.80, 0.50],
    [ 1.00,  0.00, 0.62],
    [ 0.86, -0.80, 0.72],
    [ 0.35, -1.00, 0.82],
    [-0.35, -1.00, 0.90],
    [-0.86, -0.80, 0.96],
  ];
  const pCols = prof.length;
  const nRows = frames.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let r = 0; r < nRows; r++) {
    const f = frames[r];
    for (let c = 0; c < pCols; c++) {
      const [px, py, u] = prof[c];
      positions.push(
        f.pos.x + f.right.x * (px * f.hw) + f.out.x * (py * f.ht),
        f.pos.y + f.right.y * (px * f.hw) + f.out.y * (py * f.ht),
        f.pos.z + f.right.z * (px * f.hw) + f.out.z * (py * f.ht)
      );
      uvs.push(u, f.v);
    }
  }
  for (let r = 0; r < nRows - 1; r++) {
    for (let c = 0; c < pCols; c++) {
      const cn = (c + 1) % pCols;
      const a = r * pCols + c;
      const b = r * pCols + cn;
      const d = (r + 1) * pCols + c;
      const e = (r + 1) * pCols + cn;
      indices.push(a, d, b, b, d, e);
    }
  }
  // Cap start & end cleanly
  const startCenterIdx = positions.length / 3;
  positions.push(frames[0].pos.x, frames[0].pos.y, frames[0].pos.z);
  uvs.push(0.5, frames[0].v);
  for (let c = 0; c < pCols; c++) {
    indices.push(startCenterIdx, c, (c + 1) % pCols);
  }
  const endCenterIdx = positions.length / 3;
  const last = frames[nRows - 1];
  positions.push(last.pos.x, last.pos.y, last.pos.z);
  uvs.push(0.5, last.v);
  const lastBase = (nRows - 1) * pCols;
  for (let c = 0; c < pCols; c++) {
    indices.push(endCenterIdx, lastBase + ((c + 1) % pCols), lastBase + c);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a plush, softly pleated 3D knitted winter scarf loft from an explicit array of frames.
 * Uses an 18-point rounded thick-wool cross-section with soft longitudinal fabric pleats & valley AO
 * (ZERO flat cardboard bookmark look, ZERO cylindrical sausage tubes, auto outward-facing normals!).
 */
function buildPleatedScarfLoftGeo(
  frames: ReadonlyArray<{
    pos: THREE.Vector3;
    out: THREE.Vector3;
    right: THREE.Vector3;
    hw: number;
    ht: number;
    v: number;
    pleatAmp?: number;
    ao?: number;
  }>
): THREE.BufferGeometry {
  const nCols = 18;
  const cols = nCols + 1;
  const nRows = frames.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  for (let r = 0; r < nRows; r++) {
    const f = frames[r];
    const pleatAmp = f.pleatAmp ?? 0.34;
    const baseAo = f.ao ?? 1.0;
    for (let c = 0; c <= nCols; c++) {
      const frac = c / nCols;
      const theta = frac * Math.PI * 2;
      const ct = Math.cos(theta); // -1..+1 across width
      const st = Math.sin(theta); // -1..+1 across thickness (+1 = outer visible face)
      // Plush rounded wool-band cross-section (soft rounded edges, never razor flat!)
      const px = Math.sign(ct) * Math.pow(Math.abs(ct), 0.78);
      const basePy = Math.sign(st) * Math.pow(Math.abs(st), 0.68);
      // Soft longitudinal knit fabric pleats (3 gentle ripples across scarf width)
      const pleatWave = Math.sin(px * Math.PI * 2.5 + r * 0.14) * pleatAmp * (1.0 - px * px * 0.65);
      const py = basePy + pleatWave * (st >= 0 ? 1.0 : 0.45);

      positions.push(
        f.pos.x + f.right.x * (px * f.hw) + f.out.x * (py * f.ht),
        f.pos.y + f.right.y * (px * f.hw) + f.out.y * (py * f.ht),
        f.pos.z + f.right.z * (px * f.hw) + f.out.z * (py * f.ht)
      );
      // Map U continuously across width [0..1] on front & back so rib knit aligns straight along scarf
      uvs.push(0.5 + 0.5 * px, f.v);
      // Subtle AO shading inside the knit pleat valleys & tucked underside
      const foldShade = 0.90 + 0.12 * (pleatWave / Math.max(0.08, pleatAmp)) + 0.08 * Math.max(0, st);
      const k = Math.max(0.62, Math.min(1.06, baseAo * foldShade));
      colors.push(k, k, k);
    }
  }

  // Auto-detect outward normal winding!
  let flip = false;
  if (nRows >= 2) {
    const r0 = Math.min(Math.floor(nRows / 2), nRows - 2);
    const i0 = (r0 * cols) * 3;
    const i1 = (r0 * cols + 1) * 3;
    const i2 = ((r0 + 1) * cols) * 3;
    const p0 = new THREE.Vector3(positions[i0], positions[i0 + 1], positions[i0 + 2]);
    const eC = new THREE.Vector3(positions[i1] - p0.x, positions[i1 + 1] - p0.y, positions[i1 + 2] - p0.z);
    const eR = new THREE.Vector3(positions[i2] - p0.x, positions[i2 + 1] - p0.y, positions[i2 + 2] - p0.z);
    const nrm = new THREE.Vector3().crossVectors(eR, eC);
    const rad = p0.clone().sub(frames[r0].pos);
    if (nrm.dot(rad) < 0) flip = true;
  }

  for (let r = 0; r < nRows - 1; r++) {
    for (let c = 0; c < nCols; c++) {
      const a = r * cols + c;
      const b = r * cols + c + 1;
      const d = (r + 1) * cols + c;
      const e = (r + 1) * cols + c + 1;
      if (!flip) indices.push(a, d, b, b, d, e);
      else indices.push(a, b, d, b, e, d);
    }
  }

  // Watertight end caps
  const sIdx = positions.length / 3;
  positions.push(frames[0].pos.x, frames[0].pos.y, frames[0].pos.z);
  uvs.push(0.5, frames[0].v);
  const k0 = frames[0].ao ?? 0.9;
  colors.push(k0, k0, k0);
  for (let c = 0; c < nCols; c++) {
    if (!flip) indices.push(sIdx, c, c + 1);
    else indices.push(sIdx, c + 1, c);
  }

  const eIdx = positions.length / 3;
  const last = frames[nRows - 1];
  positions.push(last.pos.x, last.pos.y, last.pos.z);
  uvs.push(0.5, last.v);
  const kl = last.ao ?? 0.9;
  colors.push(kl, kl, kl);
  const base = (nRows - 1) * cols;
  for (let c = 0; c < nCols; c++) {
    if (!flip) indices.push(eIdx, base + c + 1, base + c);
    else indices.push(eIdx, base + c, base + c + 1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a single smooth, anatomically tapered 3-phalanx lofted humanoid finger (MCP knuckle ->
 * PIP joint -> DIP joint -> rounded fingertip with subtle dorsal fingernail tint).
 */
function buildLoftedFingerGeo(
  joints: ReadonlyArray<THREE.Vector3>,
  radii: ReadonlyArray<number>,
  upHint: THREE.Vector3
): THREE.BufferGeometry {
  const cSkin = hexToLinearRGB(0xb87852);
  const cKnuckle = hexToLinearRGB(0xa15d3e);
  const cTip = hexToLinearRGB(0xc48864);

  const curve = new THREE.CatmullRomCurve3([...joints], false, 'centripetal', 0.35);
  const segs = 16;
  const rings: AnatomicalLoftRing[] = [];
  const tangents: THREE.Vector3[] = [];
  for (let i = 0; i <= segs; i++) tangents.push(curve.getTangent(i / segs).normalize());

  let prevRight = new THREE.Vector3().crossVectors(tangents[0], upHint).normalize();
  if (prevRight.lengthSq() < 1e-4) prevRight.set(1, 0, 0);
  let prevUp = new THREE.Vector3().crossVectors(prevRight, tangents[0]).normalize();

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const p = curve.getPoint(t);
    const tan = tangents[i];
    if (i > 0) {
      const q = new THREE.Quaternion().setFromUnitVectors(tangents[i - 1], tan);
      prevRight = prevRight.clone().applyQuaternion(q).normalize();
      prevUp = new THREE.Vector3().crossVectors(prevRight, tan).normalize();
    }

    // Smooth anatomical finger taper + gentle PIP (0.40) & DIP (0.72) joint contours + rounded dome fingertip
    const fIdx = t * (radii.length - 1);
    const i0 = Math.min(Math.floor(fIdx), radii.length - 2);
    const frac = fIdx - i0;
    let rad = radii[i0] + (radii[i0 + 1] - radii[i0]) * frac;
    const pipSwell = 1.0 + 0.06 * Math.exp(-Math.pow((t - 0.40) / 0.08, 2));
    const dipSwell = 1.0 + 0.04 * Math.exp(-Math.pow((t - 0.72) / 0.07, 2));
    const tipCap = t > 0.88 ? Math.sqrt(Math.max(0.10, 1.0 - Math.pow((t - 0.88) / 0.125, 2))) : 1.0;
    rad *= pipSwell * dipSwell * tipCap;

    const rVec = prevRight.clone();
    const uVec = prevUp.clone();
    const isJointTint =
      Math.exp(-Math.pow((t - 0.14) / 0.09, 2)) * 0.34 +
      Math.exp(-Math.pow((t - 0.40) / 0.08, 2)) * 0.30 +
      Math.exp(-Math.pow((t - 0.72) / 0.07, 2)) * 0.24;
    const tipWarm = Math.max(0, Math.min(1, (t - 0.84) / 0.14)) * 0.25;

    rings.push({
      center: p,
      right: rVec,
      fwd: uVec,
      rx: rad * 1.04,
      rz: rad * 0.94,
      v: t,
      ao: 0.90 + 0.10 * t,
      shape: (theta) => {
        const ct = Math.cos(theta);
        const st = Math.sin(theta);
        const kw = isJointTint * (0.5 + 0.5 * Math.max(0, st));
        const r = cSkin[0] + (cKnuckle[0] - cSkin[0]) * kw + (cTip[0] - cSkin[0]) * tipWarm;
        const g = cSkin[1] + (cKnuckle[1] - cSkin[1]) * kw + (cTip[1] - cSkin[1]) * tipWarm;
        const b = cSkin[2] + (cKnuckle[2] - cSkin[2]) * kw + (cTip[2] - cSkin[2]) * tipWarm;
        const aoMul = 0.88 + 0.12 * (0.5 + 0.5 * st);
        return { sx: ct, sz: st, aoMul, col: [r, g, b] };
      },
    });
  }

  return buildAnatomicalLoftGeo(rings, 12, 1.0, true, true);
}

/**
 * Builds a proper articulated polygonal humanoid hand (ZERO SDF clay blobs, ZERO white seam caps!):
 *  - Tapered wrist tucking cleanly inside the knitted cuff
 *  - Sculpted arched metacarpal palm with fleshy thenar & hypothenar pads
 *  - 4 fleshy, closely nestled 3-phalanx articulated fingers (index, middle, ring, pinky)
 *  - 2-phalanx opposable thumb emerging smoothly from the thenar pad
 */
function buildArticulatedHumanoidHand(
  pose: 'armrest' | 'pipe',
  skinMat: THREE.Material,
  track: <T extends { dispose: () => void }>(obj: T) => T
): THREE.Group {
  const hand = new THREE.Group();
  hand.name = pose === 'armrest' ? 'villagerLeftHand' : 'villagerRightHand';
  const cSkin = hexToLinearRGB(0xb87852);
  const cKnuckle = hexToLinearRGB(0xa15d3e);

  const isArm = pose === 'armrest';

  // 1. Sculpted Wrist -> Metacarpal Palm Loft (softly rounded front knuckle edge, ZERO sharp lip!)
  const palmRight = isArm ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const palmUp    = isArm ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const palmSpecs: Array<{ z: number; rx: number; ry: number; yOff: number; thenar: number; knuck: number; ao: number }> = [
    { z: -0.015, rx: 0.0115, ry: 0.0094, yOff:  0.0000, thenar: 0.00, knuck: 0.00, ao: 0.82 }, // tucked inside sleeve cuff
    { z: -0.002, rx: 0.0120, ry: 0.0092, yOff: -0.0004, thenar: 0.18, knuck: 0.00, ao: 0.92 }, // wrist crease
    { z:  0.007, rx: 0.0146, ry: 0.0086, yOff: -0.0008, thenar: 0.85, knuck: 0.00, ao: 0.97 }, // heel of palm & thenar muscle
    { z:  0.015, rx: 0.0156, ry: 0.0078, yOff: -0.0008, thenar: 0.55, knuck: 0.30, ao: 1.00 }, // mid metacarpal arch
    { z:  0.022, rx: 0.0148, ry: 0.0066, yOff: -0.0010, thenar: 0.08, knuck: 0.78, ao: 0.98 }, // smooth MCP knuckle arch
    { z:  0.025, rx: 0.0124, ry: 0.0044, yOff: -0.0016, thenar: 0.00, knuck: 0.40, ao: 0.92 }, // softly tucked inter-finger web
  ];
  const palmRings: AnatomicalLoftRing[] = palmSpecs.map((sp, idx) => {
    const center = new THREE.Vector3(0, 0, sp.z).addScaledVector(palmUp, sp.yOff);
    return {
      center,
      right: palmRight,
      fwd: palmUp,
      rx: sp.rx,
      rz: sp.ry,
      v: idx / (palmSpecs.length - 1),
      ao: sp.ao,
      shape: (theta) => {
        const ct = Math.cos(theta);
        const st = Math.sin(theta);
        let sx = Math.sign(ct) * Math.pow(Math.abs(ct), 0.78);
        let sz = Math.sign(st) * Math.pow(Math.abs(st), 0.76);
        sz += (1.0 - ct * ct) * 0.14;
        if (sp.thenar > 0 && ct > 0 && st < 0) {
          const pad = Math.exp(-Math.pow((ct - 0.55) / 0.45, 2)) * (-st);
          sz -= pad * 0.34 * sp.thenar;
          sx += pad * 0.12 * sp.thenar;
        }
        const kw = sp.knuck * Math.max(0, st) * (0.5 + 0.5 * Math.cos(ct * Math.PI * 3.5));
        sz += kw * 0.10;
        const r = cSkin[0] + (cKnuckle[0] - cSkin[0]) * kw * 0.40;
        const g = cSkin[1] + (cKnuckle[1] - cSkin[1]) * kw * 0.40;
        const b = cSkin[2] + (cKnuckle[2] - cSkin[2]) * kw * 0.40;
        return { sx, sz, aoMul: 0.90 + 0.10 * (0.5 + 0.5 * st), col: [r, g, b] };
      },
    };
  });
  const palmMesh = new THREE.Mesh(track(buildAnatomicalLoftGeo(palmRings, 18, 1.0, true, true)), skinMat);
  palmMesh.castShadow = true;
  palmMesh.receiveShadow = true;
  hand.add(palmMesh);

  if (isArm) {
    // 2a. Left Hand Resting Naturally ON the Curved Wooden Windsor Armrest (4 fleshy closely-nestled fingers!)
    const fSpecs: ReadonlyArray<{ x: number; p1: number; p2: number; p3: number; r0: number; curl: number; splay: number }> = [
      { x:  0.0104, p1: 0.0135, p2: 0.0086, p3: 0.0068, r0: 0.0036, curl: 0.88, splay:  0.0005 }, // index
      { x:  0.0033, p1: 0.0148, p2: 0.0094, p3: 0.0072, r0: 0.0037, curl: 0.96, splay:  0.0000 }, // middle
      { x: -0.0038, p1: 0.0138, p2: 0.0088, p3: 0.0068, r0: 0.0035, curl: 1.06, splay: -0.0004 }, // ring
      { x: -0.0102, p1: 0.0112, p2: 0.0074, p3: 0.0058, r0: 0.0031, curl: 1.16, splay: -0.0008 }, // pinky
    ];
    for (const f of fSpecs) {
      // Anchor finger base 5mm INSIDE the metacarpal palm so knuckle transitions seamlessly!
      const kZ = 0.0195 - Math.abs(f.x - 0.003) * 0.22;
      const j0 = new THREE.Vector3(f.x, -0.0008, kZ);
      const a1 = 0.24 * f.curl;
      const a2 = 0.68 * f.curl;
      const a3 = 1.08 * f.curl;
      const j1 = j0.clone().add(new THREE.Vector3(f.splay * 0.4, -Math.sin(a1) * f.p1, Math.cos(a1) * f.p1));
      const j2 = j1.clone().add(new THREE.Vector3(f.splay * 0.3, -Math.sin(a2) * f.p2, Math.cos(a2) * f.p2));
      const j3 = j2.clone().add(new THREE.Vector3(f.splay * 0.2, -Math.sin(a3) * f.p3, Math.cos(a3) * f.p3));
      const fMesh = new THREE.Mesh(
        track(buildLoftedFingerGeo([j0, j1, j2, j3], [f.r0, f.r0 * 0.92, f.r0 * 0.84, f.r0 * 0.74], new THREE.Vector3(0, 1, 0))),
        skinMat
      );
      fMesh.castShadow = true;
      fMesh.receiveShadow = true;
      hand.add(fMesh);
    }

    // Opposable Left Thumb emerging smoothly from the fleshy thenar pad along the inner armrest rail
    const thJoints = [
      new THREE.Vector3(0.0095, -0.0022, 0.0060),
      new THREE.Vector3(0.0158, -0.0035, 0.0150),
      new THREE.Vector3(0.0180, -0.0062, 0.0238),
      new THREE.Vector3(0.0172, -0.0094, 0.0304),
    ];
    const thMesh = new THREE.Mesh(
      track(buildLoftedFingerGeo(thJoints, [0.0052, 0.0044, 0.0039, 0.0033], new THREE.Vector3(0, 1, 0))),
      skinMat
    );
    thMesh.castShadow = true;
    thMesh.receiveShadow = true;
    hand.add(thMesh);
  } else {
    // 2b. Right Hand Gripping the Carved Briarwood Pipe Stem Snugly (4 fleshy fingers side-by-side, ZERO fork gaps!)
    const fSpecs: ReadonlyArray<{ y: number; p1: number; p2: number; p3: number; r0: number }> = [
      { y:  0.0102, p1: 0.0136, p2: 0.0088, p3: 0.0068, r0: 0.0036 }, // index (top)
      { y:  0.0032, p1: 0.0148, p2: 0.0095, p3: 0.0072, r0: 0.0037 }, // middle
      { y: -0.0038, p1: 0.0138, p2: 0.0088, p3: 0.0068, r0: 0.0035 }, // ring
      { y: -0.0102, p1: 0.0114, p2: 0.0074, p3: 0.0058, r0: 0.0031 }, // pinky (bottom)
    ];
    for (const f of fSpecs) {
      const kZ = 0.0195 - Math.abs(f.y - 0.003) * 0.20;
      const j0 = new THREE.Vector3( 0.0008, f.y, kZ);
      // Clean fleshy C-curl wrapping snugly around the briarwood pipe stem at (-0.006, y, 0.030)
      const j1 = j0.clone().add(new THREE.Vector3(-f.p1 * 0.38, 0,  f.p1 * 0.92));
      const j2 = j1.clone().add(new THREE.Vector3(-f.p2 * 0.94, 0,  f.p2 * 0.28));
      const j3 = j2.clone().add(new THREE.Vector3(-f.p3 * 0.56, 0, -f.p3 * 0.80));
      const fMesh = new THREE.Mesh(
        track(buildLoftedFingerGeo([j0, j1, j2, j3], [f.r0, f.r0 * 0.92, f.r0 * 0.84, f.r0 * 0.74], new THREE.Vector3(1, 0, 0))),
        skinMat
      );
      fMesh.castShadow = true;
      fMesh.receiveShadow = true;
      hand.add(fMesh);
    }

    // Opposable Right Thumb resting warmly OVER the top of the pipe stem!
    const thJoints = [
      new THREE.Vector3(-0.0015, 0.0092, 0.0058),
      new THREE.Vector3(-0.0062, 0.0154, 0.0158),
      new THREE.Vector3(-0.0096, 0.0148, 0.0260),
      new THREE.Vector3(-0.0108, 0.0112, 0.0328),
    ];
    const thMesh = new THREE.Mesh(
      track(buildLoftedFingerGeo(thJoints, [0.0050, 0.0042, 0.0037, 0.0031], new THREE.Vector3(0, 1, 0))),
      skinMat
    );
    thMesh.castShadow = true;
    thMesh.receiveShadow = true;
    hand.add(thMesh);
  }

  return hand;
}

/**
 * Builds the seated grandfather's complete proper-humanoid upper body, set-in anatomical sleeves,
 * tailored shirt collar & cardigan details, plush 3D softly pleated & wrapped winter scarf,
 * articulated polygonal hands, and briarwood smoking pipe (returning pipeEmber for smoke!).
 */
function addSeatedGrandfatherUpperBodyAndScarf(
  g: THREE.Group,
  mats: GrandfatherFabricMaterials,
  matPipe: THREE.Material,
  matPipeEmber: THREE.MeshStandardMaterial,
  track: <T extends { dispose: () => void }>(obj: T) => T
): THREE.Mesh {
  const upperGrp = new THREE.Group();
  upperGrp.name = 'villagerHumanoidUpperBody';
  g.add(upperGrp);

  // 1. Real Anatomical Neck (eliminates any floating-head gap from every camera angle!)
  const neckRings: AnatomicalLoftRing[] = [
    { center: new THREE.Vector3(0, 0.388, -0.039), right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: 0.0245, rz: 0.0235, v: 0.0, ao: 0.78 },
    { center: new THREE.Vector3(0, 0.408, -0.037), right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: 0.0220, rz: 0.0215, v: 0.5, ao: 0.88 },
    { center: new THREE.Vector3(0, 0.432, -0.036), right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: 0.0215, rz: 0.0210, v: 1.0, ao: 0.86 },
  ];
  const neckMesh = new THREE.Mesh(track(buildAnatomicalLoftGeo(neckRings, 18, 1.0, false, false)), mats.skinMat);
  neckMesh.castShadow = true;
  neckMesh.receiveShadow = true;
  upperGrp.add(neckMesh);

  // 2. Proper Adult-Male Lofted Cable-Knit Cardigan Torso (broad shoulders, pectoral chest, waist taper!)
  const torsoMesh = new THREE.Mesh(track(buildHumanoidCardiganTorsoGeo()), mats.cardiganLoftMat);
  torsoMesh.name = 'villagerTorso';
  torsoMesh.castShadow = true;
  torsoMesh.receiveShadow = true;
  upperGrp.add(torsoMesh);

  // 3. Crisp Ribbed Knit Waistband Hem circling the entire bottom of the cardigan cleanly
  const hemBase = SEATED_TORSO_SPECS[1];
  const waistHemRings: AnatomicalLoftRing[] = [
    { center: new THREE.Vector3(0, 0.194, hemBase.cz + 0.001), right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: hemBase.rx * 0.99, rz: hemBase.rz * 0.99, v: 0.0, ao: 0.84, shape: (th) => evalTorsoContour(hemBase, th) },
    { center: new THREE.Vector3(0, 0.200, hemBase.cz),         right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: hemBase.rx * 1.025, rz: hemBase.rz * 1.025, v: 0.35, ao: 0.96, shape: (th) => evalTorsoContour(hemBase, th) },
    { center: new THREE.Vector3(0, 0.212, hemBase.cz - 0.001), right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: hemBase.rx * 1.020, rz: hemBase.rz * 1.020, v: 0.85, ao: 0.96, shape: (th) => evalTorsoContour(hemBase, th) },
    { center: new THREE.Vector3(0, 0.215, hemBase.cz - 0.002), right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: hemBase.rx * 0.985, rz: hemBase.rz * 0.985, v: 1.0, ao: 0.86, shape: (th) => evalTorsoContour(hemBase, th) },
  ];
  const waistHemMesh = new THREE.Mesh(track(buildAnatomicalLoftGeo(waistHemRings, 32, 6.0, false, false)), mats.cardiganTrimMat);
  waistHemMesh.castShadow = true;
  waistHemMesh.receiveShadow = true;
  upperGrp.add(waistHemMesh);

  // 4. Crisp Cream Button-Down Dress Shirt Inset + Turned-Down Shirt Collar Points!
  const shirtFrames: Array<{ pos: THREE.Vector3; out: THREE.Vector3; right: THREE.Vector3; hw: number; ht: number; v: number }> = [];
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    const y = 0.402 - t * 0.096; // 0.402 down cleanly past V-neck apex 0.306
    const vFrac = 1.0 - t;
    const fr = sampleTorsoFrontFrame(0, y, true);
    shirtFrames.push({
      pos: new THREE.Vector3(0, y, fr.z + 0.0012),
      out: fr.out,
      right: fr.right,
      hw: 0.004 + vFrac * 0.024,
      ht: 0.0022,
      v: t,
    });
  }
  const shirtInset = new THREE.Mesh(track(buildFlatRibbonGeo(shirtFrames)), mats.shirtMat);
  upperGrp.add(shirtInset);

  // Crisp left & right turned-down dress shirt collar points peeking cleanly above the V-neck
  for (const sx of [-1, 1]) {
    const colFrames = [
      { pos: new THREE.Vector3(sx * 0.025, 0.404, -0.024), out: new THREE.Vector3(sx * 0.55, 0.15, 0.82).normalize(), right: new THREE.Vector3(-sx * 0.3, 0.92, 0.25).normalize(), hw: 0.0065, ht: 0.0018, v: 0 },
      { pos: new THREE.Vector3(sx * 0.021, 0.394, -0.006), out: new THREE.Vector3(sx * 0.35, 0.05, 0.93).normalize(), right: new THREE.Vector3(-sx * 0.15, 0.98, 0.10).normalize(), hw: 0.0070, ht: 0.0018, v: 0.5 },
      { pos: new THREE.Vector3(sx * 0.011, 0.382,  0.006), out: new THREE.Vector3(sx * 0.15, 0.00, 0.99).normalize(), right: new THREE.Vector3(0, 1, 0), hw: 0.0042, ht: 0.0015, v: 1.0 },
    ];
    upperGrp.add(new THREE.Mesh(track(buildFlatRibbonGeo(colFrames)), mats.shirtMat));
  }

  // 5. Tailored Ribbed V-Neck Cardigan Placket (conforms analytically 1:1 to lofted torso!)
  for (const sx of [-1, 1]) {
    const frames: Array<{ pos: THREE.Vector3; out: THREE.Vector3; right: THREE.Vector3; hw: number; ht: number; v: number }> = [];
    const steps = 18;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const y = 0.394 - t * 0.194; // 0.394 down to 0.200
      const vFrac = Math.max(0, Math.min(1, (y - 0.308) / (0.394 - 0.308)));
      const x = sx * (0.0058 + Math.pow(vFrac, 1.45) * 0.0225);
      const fr = sampleTorsoFrontFrame(x, y, true);
      frames.push({
        pos: new THREE.Vector3(x, y, fr.z + 0.0018),
        out: fr.out,
        right: fr.right,
        hw: 0.0062,
        ht: 0.0024,
        v: t * 3.5,
      });
    }
    const pMesh = new THREE.Mesh(track(buildFlatRibbonGeo(frames)), mats.cardiganTrimMat);
    pMesh.castShadow = true;
    upperGrp.add(pMesh);
  }

  // 5 Carved dark horn buttons with crisp crossed cream thread stitches seated flush on center placket!
  const btnGeo = track(new THREE.CylinderGeometry(0.0048, 0.0051, 0.0026, 14));
  btnGeo.rotateX(Math.PI * 0.5);
  const stitchGeo = track(new THREE.BoxGeometry(0.0042, 0.0009, 0.0008));
  for (const by of [0.306, 0.282, 0.258, 0.234, 0.210]) {
    const fr = sampleTorsoFrontFrame(0, by, true);
    const btn = new THREE.Mesh(btnGeo, mats.buttonMat);
    btn.position.set(0.0004, by, fr.z + 0.0045);
    upperGrp.add(btn);
    for (const rotZ of [0.75, -0.75]) {
      const st = new THREE.Mesh(stitchGeo, mats.shirtMat);
      st.position.set(0.0004, by, fr.z + 0.0060);
      st.rotation.z = rotZ;
      upperGrp.add(st);
    }
  }

  // 6. 2 Curved Knitted Hip Patch Pockets conformed seamlessly to lower cardigan front!
  for (const sx of [-1, 1]) {
    const frames: Array<{ pos: THREE.Vector3; out: THREE.Vector3; right: THREE.Vector3; hw: number; ht: number; v: number }> = [];
    const cx = sx * 0.047;
    const steps = 8;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const y = 0.258 - t * 0.032;
      const fr = sampleTorsoFrontFrame(cx, y, false);
      frames.push({
        pos: new THREE.Vector3(cx, y, fr.z + 0.0022),
        out: fr.out,
        right: fr.right,
        hw: 0.0155 * (t > 0.8 ? 0.88 : 1.0),
        ht: 0.0026,
        v: t * 1.2,
      });
    }
    const pkt = new THREE.Mesh(track(buildFlatRibbonGeo(frames)), mats.cardiganPlainMat);
    pkt.castShadow = true;
    upperGrp.add(pkt);

    // Ribbed top pocket welt trim
    const frTop = sampleTorsoFrontFrame(cx, 0.259, false);
    const rimGeo = track(buildFlatRibbonGeo([
      { pos: new THREE.Vector3(cx, 0.261, frTop.z + 0.0028), out: frTop.out, right: frTop.right, hw: 0.0162, ht: 0.0028, v: 0 },
      { pos: new THREE.Vector3(cx, 0.256, frTop.z + 0.0028), out: frTop.out, right: frTop.right, hw: 0.0162, ht: 0.0028, v: 1 },
    ]));
    upperGrp.add(new THREE.Mesh(rimGeo, mats.cardiganTrimMat));
  }

  // 7. Proper Set-In Humanoid Sleeves (Smooth Natural Adult-Male Deltoid Slope — ZERO Puffed Shoulder Pads!)
  const suedeMat = track(new THREE.MeshStandardMaterial({ color: 0x5c3c24, roughness: 0.92, metalness: 0.0 }));

  const leftArmNodes: LimbNode[] = [
    { pos: new THREE.Vector3(-0.056, 0.354, -0.040), rx: 0.0220, ry: 0.0225, fold: 0.00, ao: 0.88 }, // tucked smoothly inside torso shoulder
    { pos: new THREE.Vector3(-0.080, 0.354, -0.039), rx: 0.0255, ry: 0.0255, fold: 0.00, ao: 0.99 }, // C1 tangent-continuous rounded deltoid!
    { pos: new THREE.Vector3(-0.096, 0.320, -0.028), rx: 0.0240, ry: 0.0245, fold: 0.01, ao: 0.99 }, // mid upper arm (bicep/tricep)
    { pos: new THREE.Vector3(-0.108, 0.290, -0.016), rx: 0.0225, ry: 0.0230, fold: 0.035, ao: 0.96 }, // structured bent elbow
    { pos: new THREE.Vector3(-0.110, 0.287,  0.016), rx: 0.0215, ry: 0.0220, fold: 0.015, ao: 0.98 }, // upper forearm (brachioradialis)
    { pos: new THREE.Vector3(-0.110, 0.284,  0.046), rx: 0.0172, ry: 0.0168, fold: 0.00, ao: 0.97 }, // tapered mid forearm
    { pos: new THREE.Vector3(-0.110, 0.283,  0.068), rx: 0.0138, ry: 0.0132, fold: 0.00, ao: 0.90 }, // slim oval wrist cleanly inside cuff
  ];
  const lSleeve = buildHumanoidSleeveGeo(leftArmNodes, -1);
  const lSleeveMesh = new THREE.Mesh(track(lSleeve.sleeveGeo), mats.cardiganLoftMat);
  lSleeveMesh.name = 'villagerLeftSleeve';
  lSleeveMesh.castShadow = true;
  lSleeveMesh.receiveShadow = true;
  upperGrp.add(lSleeveMesh);
  upperGrp.add(new THREE.Mesh(track(lSleeve.elbowPatchGeo), suedeMat));

  const rightArmNodes: LimbNode[] = [
    { pos: new THREE.Vector3( 0.056, 0.354, -0.040), rx: 0.0220, ry: 0.0225, fold: 0.00, ao: 0.88 }, // tucked smoothly inside torso shoulder
    { pos: new THREE.Vector3( 0.080, 0.354, -0.039), rx: 0.0255, ry: 0.0255, fold: 0.00, ao: 0.99 }, // C1 tangent-continuous rounded deltoid!
    { pos: new THREE.Vector3( 0.096, 0.320, -0.028), rx: 0.0240, ry: 0.0245, fold: 0.01, ao: 0.99 }, // mid upper arm
    { pos: new THREE.Vector3( 0.104, 0.290, -0.014), rx: 0.0225, ry: 0.0230, fold: 0.04, ao: 0.96 }, // structured elbow near armrest
    { pos: new THREE.Vector3( 0.091, 0.301,  0.017), rx: 0.0215, ry: 0.0220, fold: 0.02, ao: 0.98 }, // proximal forearm curving up
    { pos: new THREE.Vector3( 0.075, 0.318,  0.046), rx: 0.0172, ry: 0.0168, fold: 0.00, ao: 0.97 }, // mid forearm
    { pos: new THREE.Vector3( 0.062, 0.334,  0.068), rx: 0.0138, ry: 0.0132, fold: 0.00, ao: 0.90 }, // slim oval wrist cleanly inside cuff
  ];
  const rSleeve = buildHumanoidSleeveGeo(rightArmNodes, 1);
  const rSleeveMesh = new THREE.Mesh(track(rSleeve.sleeveGeo), mats.cardiganLoftMat);
  rSleeveMesh.name = 'villagerRightSleeve';
  rSleeveMesh.castShadow = true;
  rSleeveMesh.receiveShadow = true;
  upperGrp.add(rSleeveMesh);
  upperGrp.add(new THREE.Mesh(track(rSleeve.elbowPatchGeo), suedeMat));

  // Crisp Fitted Tapered Ribbed Knit Wrist Cuffs aligned 100% collinearly with sleeve wrist tangent!
  const cuffLathePts = [
    new THREE.Vector2(0.0138, -0.010),
    new THREE.Vector2(0.0168, -0.008),
    new THREE.Vector2(0.0166,  0.008),
    new THREE.Vector2(0.0136,  0.010),
  ];
  const sleekCuffGeo = track(new THREE.LatheGeometry(cuffLathePts, 18));

  const lCuff = new THREE.Mesh(sleekCuffGeo, mats.cardiganTrimMat);
  lCuff.position.set(-0.110, 0.283, 0.066);
  lCuff.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), lSleeve.endDir);
  lCuff.castShadow = true;
  upperGrp.add(lCuff);

  const rCuff = new THREE.Mesh(sleekCuffGeo, mats.cardiganTrimMat);
  rCuff.position.set(0.062, 0.334, 0.066);
  rCuff.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), rSleeve.endDir);
  rCuff.castShadow = true;
  upperGrp.add(rCuff);

  // 8. Proper 3D Softly Pleated & Wrapped Hand-Knitted Winter Scarf (ZERO flat bookmark, ZERO shoulder clipping!)
  const scW = 128, scH = 512;
  const scCan = document.createElement('canvas'); scCan.width = scW; scCan.height = scH;
  const scCtx = scCan.getContext('2d')!;
  scCtx.fillStyle = '#8b2921';
  scCtx.fillRect(0, 0, scW, scH);
  // Rich chunky fisherman's rib knit wales running lengthwise along the scarf
  for (let x = 0; x < scW; x += 8) {
    scCtx.fillStyle = 'rgba(30, 7, 5, 0.30)';
    scCtx.fillRect(x, 0, 2.6, scH);
    scCtx.fillStyle = 'rgba(224, 102, 86, 0.16)';
    scCtx.fillRect(x + 3, 0, 2.2, scH);
  }
  for (let y = 0; y < scH; y += 5) {
    scCtx.fillStyle = 'rgba(24, 6, 4, 0.13)';
    scCtx.fillRect(0, y, scW, 1.4);
  }
  // Crisp woven golden-ochre heritage stripe bands near the fringed ends (canvas bottom y = 0.80..0.93 -> UV v = 0.07..0.20)
  scCtx.fillStyle = '#cc953d';
  scCtx.fillRect(0, scH * 0.80, scW, scH * 0.050);
  scCtx.fillRect(0, scH * 0.875, scW, scH * 0.032);
  // Subtle dark knit ribs over the gold stripes so they look woven in, not pasted!
  scCtx.fillStyle = 'rgba(42, 18, 8, 0.24)';
  for (let x = 0; x < scW; x += 8) {
    scCtx.fillRect(x, scH * 0.80, 2.2, scH * 0.115);
  }
  const scarfTex = track(new THREE.CanvasTexture(scCan));
  scarfTex.colorSpace = THREE.SRGBColorSpace;
  scarfTex.anisotropy = 4;
  const scarfPleatedMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    map: scarfTex,
    bumpMap: mats.scarfMat.bumpMap,
    bumpScale: 0.0095,
    roughness: 0.91,
    metalness: 0.01,
  }));

  // 8a. Cozy Full 360-degree + Front Crossover Neck Wrap sitting cleanly ON TOP of trapezius & shoulders!
  // Parametric path wrapping behind neck -> right side -> crossing snugly across front throat -> tucking left!
  const wrapFrames: Array<{ pos: THREE.Vector3; out: THREE.Vector3; right: THREE.Vector3; hw: number; ht: number; v: number; pleatAmp: number; ao: number }> = [];
  const wrapSteps = 36;
  for (let i = 0; i <= wrapSteps; i++) {
    const t = i / wrapSteps;
    // Angle sweeps 410 deg: from left-front (-110 deg) -> back (270/-90 deg) -> right (0 deg) -> front crossover (+90 -> +155 deg)
    const ang = (-0.78 + t * 2.18) * Math.PI;
    const ca = Math.cos(ang), sa = Math.sin(ang); // +sa = front (+Z), -sa = back (-Z), +ca = right (+X)
    const isFrontOverlay = Math.max(0, (t - 0.65) / 0.35);
    const rx = 0.044 + isFrontOverlay * 0.004;
    const rz = 0.039 + isFrontOverlay * 0.010;
    const px = ca * rx;
    const pz = -0.036 + sa * rz;
    // Sits cleanly ABOVE trapezius/collar (y = 0.402..0.410 behind/sides, dipping softly to 0.391 under beard in front!)
    const py = 0.407 - Math.max(0, sa) * 0.014 - isFrontOverlay * 0.006;
    const out = new THREE.Vector3(ca, 0.24, sa).normalize();
    const tan = new THREE.Vector3(-sa * rx, -Math.max(0, ca) * 0.005, ca * rz).normalize();
    const right = new THREE.Vector3().crossVectors(tan, out).normalize();
    wrapFrames.push({
      pos: new THREE.Vector3(px, py, pz),
      out,
      right,
      hw: 0.0155 + isFrontOverlay * 0.0020, // plush 3.2cm tall cozy knit neck fold!
      ht: 0.0072 + isFrontOverlay * 0.0014, // genuinely thick plush winter wool, never paper!
      v: 0.36 + t * 0.42, // rich solid burgundy rib section around the neck
      pleatAmp: 0.32,
      ao: 0.90 + 0.10 * Math.max(0, sa * 0.5 + 0.5),
    });
  }
  const wrapMesh = new THREE.Mesh(track(buildPleatedScarfLoftGeo(wrapFrames)), scarfPleatedMat);
  wrapMesh.name = 'villagerScarfWrap';
  wrapMesh.castShadow = true;
  wrapMesh.receiveShadow = true;
  upperGrp.add(wrapMesh);

  // 8b. Long Softly Pleated & Billowing Left Front Scarf Drape emerging naturally from under the crossover fold!
  const leftTailFrames: Array<{ pos: THREE.Vector3; out: THREE.Vector3; right: THREE.Vector3; hw: number; ht: number; v: number; pleatAmp: number; ao: number }> = [];
  const lTailSteps = 26;
  for (let i = 0; i <= lTailSteps; i++) {
    const t = i / lTailSteps;
    const y = 0.390 - t * 0.152; // 0.390 tucked into left throat wrap -> drapes softly to 0.238!
    // Organic gentle cloth S-curve draping over left pectoral & lower cardigan without crossing buttons
    const x = -0.030 - Math.sin(t * Math.PI * 0.92) * 0.009 + Math.sin(t * Math.PI * 2.0) * 0.0025;
    const fr = sampleTorsoFrontFrame(x, y, false);
    const tuck = Math.max(0, 1.0 - t / 0.14);
    // Natural gravity drape billow over chest contour (ZERO flat pasted look, ZERO cardigan clipping!)
    const lift = 0.0082 + Math.sin(t * Math.PI) * 0.0042 - tuck * 0.0032;
    // Slight natural cloth twist across the drape so it catches warm directional light organically!
    const twist = Math.sin(t * Math.PI * 1.35) * 0.14;
    const right = fr.right.clone().addScaledVector(fr.out, twist).normalize();
    const out = fr.out.clone().addScaledVector(fr.right, -twist * 0.5).normalize();
    leftTailFrames.push({
      pos: new THREE.Vector3(x, y, fr.z + lift),
      out,
      right,
      hw: (0.0155 + t * 0.0052) * (1.0 - tuck * 0.18), // flares softly from 3.1cm to 4.1cm wide!
      ht: 0.0056 - t * 0.0008 + tuck * 0.0014,
      v: 1.0 - t, // flipY CanvasTexture: v=1 top -> v=0 bottom so gold stripes sit right above the fringe!
      pleatAmp: 0.38,
      ao: 0.92 + 0.08 * (1.0 - tuck),
    });
  }
  const leftTailMesh = new THREE.Mesh(track(buildPleatedScarfLoftGeo(leftTailFrames)), scarfPleatedMat);
  leftTailMesh.name = 'villagerScarfLeftTail';
  leftTailMesh.castShadow = true;
  leftTailMesh.receiveShadow = true;
  upperGrp.add(leftTailMesh);

  // 8c. Natural Asymmetrical Scarf End Draped Casually Over His Right Shoulder (NO stiff suspender symmetry, clean pipe silhouette!)
  const shoulderTailFrames: Array<{ pos: THREE.Vector3; out: THREE.Vector3; right: THREE.Vector3; hw: number; ht: number; v: number; pleatAmp: number; ao: number }> = [];
  const sTailSteps = 16;
  for (let i = 0; i <= sTailSteps; i++) {
    const t = i / sTailSteps;
    // Curves smoothly from right side of neck wrap (0.036, 0.402, -0.018) UP over the right trapezius -> down upper back!
    const px = 0.036 + Math.sin(t * Math.PI * 0.72) * 0.020;
    const py = 0.404 + Math.sin(t * Math.PI * 0.55) * 0.006 - Math.pow(t, 1.8) * 0.068;
    const pz = -0.018 - t * 0.072;
    const out = new THREE.Vector3(0.32, 0.85 * (1.0 - t) - 0.15 * t, -0.45 - t * 0.55).normalize();
    const right = new THREE.Vector3(0.92, -0.18, 0.22).normalize();
    const tuck = Math.max(0, 1.0 - t / 0.18);
    shoulderTailFrames.push({
      pos: new THREE.Vector3(px, py, pz),
      out,
      right,
      hw: (0.0150 + t * 0.0038) * (1.0 - tuck * 0.16),
      ht: 0.0056 - t * 0.0006,
      v: 0.50 - t * 0.50,
      pleatAmp: 0.34,
      ao: 0.86 + 0.10 * (1.0 - t),
    });
  }
  const shoulderTailMesh = new THREE.Mesh(track(buildPleatedScarfLoftGeo(shoulderTailFrames)), scarfPleatedMat);
  shoulderTailMesh.name = 'villagerScarfShoulderTail';
  shoulderTailMesh.castShadow = true;
  shoulderTailMesh.receiveShadow = true;
  upperGrp.add(shoulderTailMesh);

  // Softly splayed twisted yarn fringe tassels hanging cleanly along BOTH draped scarf ends!
  const fringeGeo = track(new THREE.CylinderGeometry(0.0012, 0.0008, 0.016, 5));
  const addFringe = (endF: typeof leftTailFrames[number], count: number) => {
    for (let f = 0; f < count; f++) {
      const u = (f / (count - 1)) * 2 - 1;
      const tas = new THREE.Mesh(fringeGeo, f % 2 === 0 ? mats.scarfStripeMat : mats.scarfMat);
      const waveOut = Math.sin(u * Math.PI * 2.5) * 0.0016;
      tas.position.set(
        endF.pos.x + endF.right.x * (u * endF.hw * 0.86) + endF.out.x * waveOut,
        endF.pos.y - 0.009,
        endF.pos.z + endF.right.z * (u * endF.hw * 0.86) + endF.out.z * waveOut
      );
      tas.rotation.set(0.06, 0, u * 0.11);
      upperGrp.add(tas);
    }
  };
  addFringe(leftTailFrames[leftTailFrames.length - 1], 9);
  addFringe(shoulderTailFrames[shoulderTailFrames.length - 1], 7);

  // 9. Proper Articulated Polygonal Humanoid Hands!
  // 9a. Left hand resting naturally on the curved wooden Windsor armrest with articulated fingers draping forward!
  const lHand = buildArticulatedHumanoidHand('armrest', mats.handSkinMat, track);
  lHand.position.set(-0.110, 0.283, 0.072);
  lHand.rotation.set(0.06, 0.05, -0.04);
  upperGrp.add(lHand);

  // 9b. Right hand emerging smoothly from right cuff & gripping the carved briarwood pipe cleanly!
  const rHand = buildArticulatedHumanoidHand('pipe', mats.handSkinMat, track);
  rHand.position.set(0.060, 0.335, 0.072);
  rHand.rotation.set(-0.22, -0.34, 0.10);
  upperGrp.add(rHand);

  // 10. Well-Proportioned Carved Briarwood Smoking Pipe Parented Directly Inside the Articulated Right Hand's Cradle!
  // Passes dead-center through the curled fingers at (-0.005, 0.002, 0.030) and directly under the thumb!
  const pipeCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.006,  0.005, 0.012), // bit end curving gently toward mouth
    new THREE.Vector3(-0.005,  0.002, 0.030), // shank seated dead-center inside curled fingers & thumb!
    new THREE.Vector3(-0.002, -0.004, 0.049), // graceful bent-billiard drop
    new THREE.Vector3( 0.002,  0.001, 0.060), // bowl heel turn-up
  ]);
  const pipeStem = new THREE.Mesh(track(new THREE.TubeGeometry(pipeCurve, 12, 0.0028, 7, false)), matPipe);
  pipeStem.castShadow = true;
  rHand.add(pipeStem);

  const bowlProfile = [
    new THREE.Vector2(0.001,  -0.0095),
    new THREE.Vector2(0.0068, -0.0085),
    new THREE.Vector2(0.0092, -0.0015),
    new THREE.Vector2(0.0088,  0.0098),
    new THREE.Vector2(0.0064,  0.0098),
    new THREE.Vector2(0.0062,  0.0055),
    new THREE.Vector2(0.001,   0.0055),
  ];
  const pipeBowl = new THREE.Mesh(track(new THREE.LatheGeometry(bowlProfile, 14)), matPipe);
  pipeBowl.position.set(0.003, 0.010, 0.062);
  pipeBowl.rotation.set(0.24, 0.25, -0.10);
  pipeBowl.castShadow = true;
  rHand.add(pipeBowl);

  const emberGeo = track(new THREE.CircleGeometry(0.0059, 10));
  emberGeo.rotateX(-Math.PI / 2);
  const pipeEmber = new THREE.Mesh(emberGeo, matPipeEmber);
  pipeEmber.position.set(0.003, 0.017, 0.063);
  pipeEmber.rotation.set(0.24, 0.25, -0.10);
  rHand.add(pipeEmber);

  return pipeEmber;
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
  _textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T
): VillagerRig {
  const g = new THREE.Group();
  g.name = 'seatedVillager';

  const fab = createGrandfatherFabricMaterials(track);
  const sculptedHeadMat = enhanceGrandfatherHeadMaterial(
    track(new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.78,
      metalness: 0.01,
    }))
  );
  const matBrass = track(new THREE.MeshStandardMaterial({ color: 0xc99a44, roughness: 0.26, metalness: 0.86 }));
  const matPipe = track(new THREE.MeshStandardMaterial({ color: 0x3b1f12, roughness: 0.40, metalness: 0.05 }));
  const matPipeEmber = track(new THREE.MeshStandardMaterial({
    color: 0x552208,
    emissive: new THREE.Color(0xff5a18),
    emissiveIntensity: 1.4,
    roughness: 0.8,
  }));

  // 1. Tailored Herringbone Tweed Seated Trousers (with crisp pressed creases & folded turn-up cuffs!) + Cobbled Boots!
  const trousersGroup = buildTailoredTrousersGroup(fab, track, true);
  g.add(trousersGroup);
  addGrandfatherBootsAndBelt(
    g,
    fab,
    matBrass,
    track,
    true,
    [
      { x: -0.053, y: 0.070, z: 0.136, yaw: -0.05 },
      { x:  0.049, y: 0.068, z: 0.123, yaw:  0.06 },
    ],
    false
  );

  // 2. Proper Humanoid Lofted Cardigan Torso, Set-In Sleeves, Plush 3D Wrapped Scarf, Articulated Hands & Briarwood Pipe!
  const pipeEmber = addSeatedGrandfatherUpperBodyAndScarf(g, fab, matPipe, matPipeEmber, track);

  // 3. Sculpted High-Res Head SDF + Sculpted Tweed Flat Cap SDF + Brass Reading Spectacles (adult humanoid scale 0.84!)
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.412, -0.036);
  headGroup.scale.setScalar(0.84);

  const headMesh = new THREE.Mesh(track(buildSculptedHeadGeometry()), sculptedHeadMat);
  headMesh.name = 'villagerHeadSDF';
  headMesh.castShadow = true;
  headMesh.receiveShadow = true;
  headGroup.add(headMesh);

  const capMesh = new THREE.Mesh(track(buildSculptedCapGeometry()), fab.capTweedMat);
  capMesh.name = 'villagerCapSDF';
  capMesh.position.set(0, 0.090, 0.004);
  capMesh.rotation.set(-0.14, 0.06, -0.05);
  capMesh.castShadow = true;
  capMesh.receiveShadow = true;
  headGroup.add(capMesh);

  // Glossy painted storybook eyes, warm blinking eyelids & brass reading spectacles!
  const upperLids = addGrandfatherEyesAndSpectacles(headGroup, matBrass, track);

  g.add(headGroup);

  return { group: g, headGroup, upperLids, pipeEmberMat: matPipeEmber, pipeEmber };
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

  const fab = createGrandfatherFabricMaterials(track);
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
  const sculptedHeadMat = enhanceGrandfatherHeadMaterial(
    track(new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.78,
      metalness: 0.01,
    }))
  );
  const matBrass = track(new THREE.MeshStandardMaterial({ color: 0xd4a44a, roughness: 0.26, metalness: 0.86 }));
  const matPipe = track(new THREE.MeshStandardMaterial({ color: 0x3b1f12, roughness: 0.40, metalness: 0.05 }));
  const matPipeEmber = track(new THREE.MeshStandardMaterial({
    color: 0x552208,
    emissive: new THREE.Color(0xff5a18),
    emissiveIntensity: 1.5,
    roughness: 0.8,
  }));

  // 1. Seated herringbone tweed trousers & cobbled boots planted on the locomotive cab deck
  const lowerMesh = new THREE.Mesh(track(buildSculptedLowerBodyGeometry()), fab.tweedMat);
  lowerMesh.name = 'engineerLowerBodySDF';
  lowerMesh.castShadow = false;
  lowerMesh.receiveShadow = true;
  g.add(lowerMesh);
  addGrandfatherBootsAndBelt(g, fab, matBrass, track, false);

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

  const capMesh = new THREE.Mesh(track(buildSculptedCapGeometry()), fab.capTweedMat);
  capMesh.name = 'engineerCapSDF';
  capMesh.position.set(0, 0.090, 0.004);
  capMesh.rotation.set(-0.12, 0.06, -0.04);
  headGroup.add(capMesh);

  // Glossy painted storybook eyes, warm eyelids & brass reading spectacles!
  const upperLids = addGrandfatherEyesAndSpectacles(headGroup, matBrass, track);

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

  return { group: g, headGroup, upperLids, pipeEmberMat: matPipeEmber, pipeEmber };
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

      // Soft natural blinking every ~4.6 s (relaxed smiling lid resting at -0.34 rad -> gentle blink closure)
      const blinkCycle = (time + 1.3) % 4.6;
      const blinkT = blinkCycle < 0.16 ? Math.sin((blinkCycle / 0.16) * Math.PI) : 0.0;
      const lidAngle = -0.34 + blinkT * 0.96;
      for (let i = 0; i < villagerRig.upperLids.length; i++) {
        villagerRig.upperLids[i].rotation.x = lidAngle;
      }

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
