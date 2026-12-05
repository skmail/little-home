import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { fbm2D, smoothstep } from './noise';
import {
  buildSDFSurfaceNetsGeometry,
  sdCapsule,
  sdEllipsoid,
  sdRoundBox,
  sdSphere,
  smax,
  smin,
} from './sdfSculpt';

/*
 * The SDF sculpts of life.ts (sheep, grandfather head, cap, lower and upper body, chair cushion).
 * They take plain numbers and touch no scene state, so the sculpt worker builds them off the main
 * thread (sculptJobs.ts) and life.ts builds the same geometry if the worker did not deliver it.
 */

export function hexToLinearRGB(hex: number): [number, number, number] {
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
export function buildSculptedSheepGeometry(headTilt = 0.28, headTurn = 0.08, seed = 212): THREE.BufferGeometry {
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
    // Broad soft fleece locks. No periodic term: a sine lattice drew parallel ridges that low sun
    // turned into stripes across the back.
    curl = (fbm2D(x * 25.0 + seed * 0.1, z * 25.0 + y * 21.0, 3, seed) - 0.5) * 0.010;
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
  const EYE_X = 0.021, EYE_Y = 0.013, EYE_Z = 0.0325, EYE_R = 0.0085;
  // Ear frame: a flat leaf blade, not a tube. u runs from the root to the drooping tip, n is the
  // blade normal (the inner face looks forward), w is the blade's width.
  const EAR0 = [-0.006, 0.011, 0.026], EAR1 = [-0.016, -0.024, 0.071];
  const earLen = Math.hypot(EAR1[0] - EAR0[0], EAR1[1] - EAR0[1], EAR1[2] - EAR0[2]);
  const eu = [(EAR1[0] - EAR0[0]) / earLen, (EAR1[1] - EAR0[1]) / earLen, (EAR1[2] - EAR0[2]) / earLen];
  const en0 = [1 - eu[0] * eu[0], -eu[0] * eu[1], -eu[0] * eu[2]];
  const enL = Math.hypot(en0[0], en0[1], en0[2]);
  const en = [en0[0] / enL, en0[1] / enL, en0[2] / enL];
  const ew = [eu[1] * en[2] - eu[2] * en[1], eu[2] * en[0] - eu[0] * en[2], eu[0] * en[1] - eu[1] * en[0]];
  const earC = [EAR0[0] + eu[0] * earLen * 0.54, EAR0[1] + eu[1] * earLen * 0.54, EAR0[2] + eu[2] * earLen * 0.54];
  let dEye = 0, dEar = 0, dEarHollow = 0, dNostril = 0, dMouth = 0;
  const evalHead = (): number => {
    const ahz = Math.abs(hz);
    // Rounded head, a soft full muzzle with a gentle nose line, and a lower jaw set back under it
    const cranium = sdEllipsoid(hx, hy, hz, 0.002, 0.008, 0.0, 0.043, 0.038, 0.037);
    const muzzle = sdCapsule(hx, hy, hz, 0.014, 0.002, 0.0, 0.056, -0.015, 0.0, 0.029, 0.021);
    const bridge = sdEllipsoid(hx, hy, hz, 0.034, 0.009, 0.0, 0.030, 0.013, 0.018);
    const nosePad = sdEllipsoid(hx, hy, hz, 0.066, -0.019, 0.0, 0.014, 0.0135, 0.018);
    const cheek = sdEllipsoid(hx, hy, ahz, 0.018, -0.005, 0.021, 0.024, 0.019, 0.017);
    const jaw = sdCapsule(hx, hy, hz, 0.006, -0.022, 0.0, 0.050, -0.028, 0.0, 0.016, 0.011);
    let d = smin(smin(cranium, muzzle, 0.022), nosePad, 0.014);
    d = smin(d, bridge, 0.018);
    d = smin(d, cheek, 0.016);
    d = smin(d, jaw, 0.013);

    // Mouth: a shallow soft crease between the muzzle and the jaw
    dMouth = sdEllipsoid(hx, hy, hz, 0.064, -0.0305, 0.0, 0.014, 0.0013, 0.020);
    d = smax(d, -dMouth, 0.003);
    // Nostrils: two small comma hollows on the front of the nose pad
    dNostril = sdEllipsoid(hx, hy, ahz, 0.0775, -0.0140, 0.0085, 0.0050, 0.0030, 0.0038);
    d = smax(d, -dNostril, 0.0025);

    // Eyes on the sides of the head: a low soft brow, and an almond eyeball that sits just proud of
    // the face under a thin upper lid. No socket: a carved socket ringed the eye like a hollow.
    const brow = sdEllipsoid(hx, hy, ahz, 0.020, 0.023, 0.022, 0.014, 0.0055, 0.008);
    d = smin(d, brow, 0.010);
    dEye = sdEllipsoid(hx, hy, ahz, EYE_X, EYE_Y, EYE_Z, EYE_R * 1.15, EYE_R * 0.92, EYE_R);
    const lid = smax(
      sdEllipsoid(hx, hy, ahz, EYE_X, EYE_Y, EYE_Z, EYE_R * 1.15 + 0.0015, EYE_R * 0.92 + 0.0015, EYE_R + 0.0015),
      EYE_Y + 0.0055 - hy, 0.003);
    d = smin(d, lid, 0.004);

    // Drooping leaf ears: a flat blade with a shallow cupped inner face, rooted by a small knob
    const px = hx - earC[0], py = hy - earC[1], pz = ahz - earC[2];
    const lu = px * eu[0] + py * eu[1] + pz * eu[2];
    const ln = px * en[0] + py * en[1] + pz * en[2];
    const lw = px * ew[0] + py * ew[1] + pz * ew[2];
    const blade = sdEllipsoid(lu, ln, lw, 0.0, 0.0, 0.0, earLen * 0.54, 0.0066, 0.0138);
    const root = sdSphere(hx, hy, ahz, EAR0[0], EAR0[1], EAR0[2], 0.0085);
    dEarHollow = sdEllipsoid(lu, ln, lw, 0.003, 0.0056, 0.0, earLen * 0.42, 0.0038, 0.0084);
    dEar = smax(smin(blade, root, 0.008), -dEarHollow, 0.003);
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

  // Palette: creamy lanolin wool with light oatmeal crevices, a warm dark brown-grey face, a soft
  // dark eye with a lighter lid ring, and a fringe tone where the face runs into the wool.
  const woolHi = hexToLinearRGB(0xf4ead4);
  const woolCrevice = hexToLinearRGB(0xd4c4a8);
  const faceDark = hexToLinearRGB(0x4a3d35);
  const muzzleLight = hexToLinearRGB(0x6e5e52);
  const nosePadCol = hexToLinearRGB(0x3e3431);
  const hollowDark = hexToLinearRGB(0x241c17);
  const innerEar = hexToLinearRGB(0x8c6a5e);
  const faceFringe = hexToLinearRGB(0x8d7d6d);
  const eyeIris = hexToLinearRGB(0x241812);
  const eyePupil = hexToLinearRGB(0x0f0a08);
  const eyeRing = hexToLinearRGB(0x7a6656);
  const eyeCatch = hexToLinearRGB(0x9c9088);
  const hoofBlack = hexToLinearRGB(0x231d19);

  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const out: [number, number, number] = [0, 0, 0];

  // Colour of any surface point. The same function colours both grids, so the tones agree at the join.
  const evalColor = (x: number, y: number, z: number, _nx: number, ny: number, nz: number): [number, number, number] => {
    toHead(x, y, z);
    const dWool = evalWool(x, y, z);
    const dSkin = evalHead();
    const dLegs = evalLegs(x, y, z);
    const ao = 0.70 + 0.32 * Math.max(0, ny * 0.62 + 0.38);

    // 1. Eye: a dark brown eye with a soft horizontal pupil, lightening at its edge into the lid ring.
    // eyeT ramps over about a vertex where the eyeball meets the lids, so the eye outline is smooth.
    const eyeT = dEye < dWool ? clamp01((dSkin + 0.0015 - dEye) / 0.0028) : 0;
    let er = 0, eg = 0, eb = 0;
    if (eyeT > 0) {
      const ex = Math.abs(hx - EYE_X - 0.001), ey = Math.abs(hy - EYE_Y);
      const pupil = (1 - clamp01((ex - 0.0035) / 0.0035)) * (1 - clamp01((ey - 0.0014) / 0.0032));
      const rim = clamp01((Math.sqrt(ex * ex + ey * ey) - EYE_R * 0.70) / (EYE_R * 0.30));
      const k = pupil * 0.8;
      er = eyeIris[0] + (eyePupil[0] - eyeIris[0]) * k;
      eg = eyeIris[1] + (eyePupil[1] - eyeIris[1]) * k;
      eb = eyeIris[2] + (eyePupil[2] - eyeIris[2]) * k;
      const r = rim * 0.25;
      er += (eyeRing[0] - er) * r; eg += (eyeRing[1] - eg) * r; eb += (eyeRing[2] - eb) * r;
      // One small soft catch-light, high and forward, so the eye reads as wet and alive
      const cx = hx - EYE_X - 0.0028, cy = hy - EYE_Y - 0.0030;
      const c = (1 - clamp01((Math.sqrt(cx * cx + cy * cy) - 0.0006) / 0.0020)) * 0.5;
      er += (eyeCatch[0] - er) * c; eg += (eyeCatch[1] - eg) * c; eb += (eyeCatch[2] - eb) * c;
      if (eyeT >= 1) { out[0] = er; out[1] = eg; out[2] = eb; return out; }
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
    const curlBright = clamp01(0.62 + curl * 80.0 + (f - 0.5) * 0.26);
    const wr = (woolCrevice[0] + (woolHi[0] - woolCrevice[0]) * curlBright) * ao;
    const wg = (woolCrevice[1] + (woolHi[1] - woolCrevice[1]) * curlBright) * ao;
    const wb = (woolCrevice[2] + (woolHi[2] - woolCrevice[2]) * curlBright) * ao;

    // 4. Face: lighter muzzle, soft nose pad, gentle nostril and mouth shading, a lid ring round the
    // eye, a fringe tone where the face meets the wool, and a dusty-pink inner ear. Every blend is a
    // ramp over a few vertices, so no colour edge steps along the grid.
    const onHead = dSkin < dLegs ? 1 : 0;
    const snoutT = clamp01((hx - 0.034) / 0.032) * onHead * 0.7;
    const padT = clamp01((hx - 0.064) / 0.010) * clamp01((hy + 0.030) / 0.010) * onHead * 0.8;
    const hollowT = Math.max((1 - clamp01(dNostril / 0.0045)) * 0.85, (1 - clamp01(dMouth / 0.0045)) * 0.45) * onHead;
    const ringT = (1 - clamp01((dEye - 0.0005) / 0.0035)) * onHead * 0.4;
    const fringeT = (1 - clamp01(dWool / 0.010)) * clamp01((dEar - 0.002) / 0.006) * onHead * 0.5;
    const earInT = (1 - clamp01((dEarHollow - 0.0005) / 0.0035)) * (1 - clamp01((dEar - 0.002) / 0.004)) * 0.6;
    let fr = faceDark[0] + (muzzleLight[0] - faceDark[0]) * snoutT;
    let fg = faceDark[1] + (muzzleLight[1] - faceDark[1]) * snoutT;
    let fb = faceDark[2] + (muzzleLight[2] - faceDark[2]) * snoutT;
    fr += (nosePadCol[0] - fr) * padT; fg += (nosePadCol[1] - fg) * padT; fb += (nosePadCol[2] - fb) * padT;
    fr += (hollowDark[0] - fr) * hollowT; fg += (hollowDark[1] - fg) * hollowT; fb += (hollowDark[2] - fb) * hollowT;
    fr += (eyeRing[0] - fr) * ringT; fg += (eyeRing[1] - fg) * ringT; fb += (eyeRing[2] - fb) * ringT;
    fr += (faceFringe[0] - fr) * fringeT; fg += (faceFringe[1] - fg) * fringeT; fb += (faceFringe[2] - fb) * fringeT;
    fr += (innerEar[0] - fr) * earInT; fg += (innerEar[1] - fg) * earInT; fb += (innerEar[2] - fb) * earInT;
    const fShade = (0.78 + 0.28 * Math.max(0, ny * 0.5 + nz * 0.2 + 0.4)) * (0.90 + 0.20 * f);

    out[0] = fr * fShade + (wr - fr * fShade) * tWool;
    out[1] = fg * fShade + (wg - fg * fShade) * tWool;
    out[2] = fb * fShade + (wb - fb * fShade) * tWool;
    out[0] += (er - out[0]) * eyeT; out[1] += (eg - out[1]) * eyeT; out[2] += (eb - out[2]) * eyeT;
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

export function buildSculptedHeadGeometry(): THREE.BufferGeometry {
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

export function buildSculptedCapGeometry(): THREE.BufferGeometry {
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
 * Clean sculpted herringbone-tweed trousers-only Lower Body SDF (used by Train Engineer Grandfather).
 * Both knees clear the front edge of the cab seat cleanly.
 */
export function buildSculptedLowerBodyGeometry(): THREE.BufferGeometry {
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

export function buildSculptedCushionGeometry(): THREE.BufferGeometry {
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

/**
 * Driving-pose Upper Body SDF for the beloved Grandfather inside the Steam Locomotive Cab:
 * - Outer (+X) arm rests comfortably along the open mahogany cab windowsill
 * - Inner (-X) arm reaches forward-inward with sculpted fingers gripping the brass steam throttle lever!
 */
export function buildSculptedEngineerUpperBodyGeometry(): THREE.BufferGeometry {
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
