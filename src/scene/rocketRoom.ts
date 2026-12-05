// The round room behind the rocket's front door (docs/rocket-doors.md, "Round room"): the inside of
// the hull at that level, with a stair curving up the wall to a loft through the ceiling deck.
//
// Self-contained on purpose: one group with its own origin (the floor's centre on the tower's axis,
// +Z out through the doorway), its own lamp shading in that frame, and its own walls, which are also
// the walker's colliders. Nothing in it reads the hull at run time, so the room can later move out of
// the hull to a hidden place (a doorway that shows a bigger inside) without a rebuild.
import * as THREE from 'three';

import { lampUniforms } from '../look/glow';
import { standardMaterial } from '../look/material';
import { roundedRectSdf, type HullOpening } from './hatchDoor';
import { rocketRadiusAtY } from './rocketPaint';

type Track = <T extends { dispose: () => void }>(obj: T) => T;
type Maps = { map: THREE.Texture; normalMap: THREE.Texture };
/** rocketTower's rounded-rectangle outline (CCW, or CW for a hole). */
type RoundedRect = (w: number, h: number, r: number, cw?: boolean, edgeSubs?: number, cornerSubs?: number) => THREE.Vector2[];

export interface RoundRoom {
  /** Its matrix places the room in the tower's frame; move it and everything in it goes along. */
  group: THREE.Group;
  setNight: (nightE: number) => void;
  /**
   * Presses the parts of other meshes under `roots` that reach into the room (fin roots, a boulder:
   * all hidden inside the hull until the room opened it up) out between the room's wall and the
   * hull's skin. Call once everything is built, before merging; their outsides do not move.
   */
  clearOut: (roots: readonly THREE.Object3D[]) => void;
}

// Room-local heights (floor = 0). The walker is 0.6 tall: a 1.0 room reads as ~3 m to it.
const CEIL = 1.0;
const DECK = 0.04;
const LOFT = CEIL + DECK; // the loft floor, which is the stair's last riser
const LOFT_CEIL = LOFT + 0.72;
const WALL = 0.05; // the hull's thickness: the room's wall is this far inside the hull
const LAP = 0.008; // surfaces run this far past a joint, behind the surface they meet
// The stair: 16 even risers to the loft (6.5 cm, as the outside stair's 6.6 cm), along the wall.
const RISERS = 16;
const RISE = LOFT / RISERS;
const STEP = 0.135; // radians a tread: an 11 cm run on the walking line (r 0.8)
const R_IN = 0.6; // the stair's open side (the inner stringer's face)
const TREAD_T = 0.028;
const RAIL_H = 0.3; // handrail over the nosing line (~0.9 m to the walker)

/** Light the room's materials read, in the room's own frame (the meshes' object space). */
interface RoomLight {
  uRoomLamp: { value: THREE.Vector3 };
  uRoomLampColor: { value: THREE.Color };
  uRoomLampRange: { value: number };
  /** Ceiling, loft floor, loft ceiling heights. */
  uRoomY: { value: THREE.Vector3 };
  /** The wall's radius at four heights (uRoomRadY): the hull flares out going up. */
  uRoomRadY: { value: THREE.Vector4 };
  uRoomRad: { value: THREE.Vector4 };
  /** The doorway's centre: daylight comes in there. */
  uRoomDoor: { value: THREE.Vector3 };
  /** How much of the outdoor sky light reaches inside away from the doorway. */
  uRoomSky: { value: number };
}

/**
 * Lights a room material by the room's lamp without a three.js light (a point light more would go
 * into every material's shader in the scene). The lamp is a point light in three's units, softened
 * near the globe and unshadowed; the ceiling deck keeps it out of the loft. Corners take a little
 * occlusion from the round wall, the floors and the ceilings, and the sky light is turned down
 * inside except near the doorway, where the daylight comes in.
 */
function applyRoomLight(mat: THREE.MeshStandardMaterial, u: RoomLight): void {
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRoomPos;\nvarying vec3 vRoomNrm;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRoomPos = position;\nvRoomNrm = objectNormal;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vRoomPos;
varying vec3 vRoomNrm;
uniform vec3 uRoomLamp;
uniform vec3 uRoomLampColor;
uniform float uRoomLampRange;
uniform vec3 uRoomY;
uniform vec4 uRoomRadY;
uniform vec4 uRoomRad;
uniform vec3 uRoomDoor;
uniform float uRoomSky;
// Occlusion of a surface by a wall at distance d, for a surface at right angles to it (w = 1).
float roomEdge(float d, float w) { return 1.0 - 0.42 * w * (1.0 - smoothstep(0.0, 0.17, max(d, 0.0))); }
float roomRadius(float y) {
  if (y < uRoomRadY.y) return mix(uRoomRad.x, uRoomRad.y, clamp((y - uRoomRadY.x) / (uRoomRadY.y - uRoomRadY.x), 0.0, 1.0));
  if (y < uRoomRadY.z) return mix(uRoomRad.y, uRoomRad.z, (y - uRoomRadY.y) / (uRoomRadY.z - uRoomRadY.y));
  return mix(uRoomRad.z, uRoomRad.w, clamp((y - uRoomRadY.z) / (uRoomRadY.w - uRoomRadY.z), 0.0, 1.0));
}`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
{
  vec3 p = vRoomPos;
  vec3 nN = normalize(vRoomNrm);
  float rr = length(p.xz);
  vec2 radial = rr > 1e-4 ? p.xz / rr : vec2(0.0, 1.0);
  // Above the ceiling deck is the loft: its own floor and ceiling.
  float loft = step(uRoomY.x + 0.005, p.y);
  float floorY = mix(0.0, uRoomY.y, loft);
  float ceilY = mix(uRoomY.x, uRoomY.z, loft);
  float ao = roomEdge(roomRadius(p.y) - rr, 1.0 - abs(dot(nN.xz, radial)))
    * roomEdge(p.y - floorY, 1.0 - abs(nN.y)) * roomEdge(ceilY - p.y, 1.0 - abs(nN.y));
  vec3 toL = uRoomLamp - p;
  float d = length(toL);
  // Half-Lambert wrap: the lamp is a small globe, not a point, so faces edge-on to it still catch light.
  float ndl = clamp(dot(nN, toL / d) * 0.8 + 0.2, 0.0, 1.0);
  // Inverse square with three's range window, softened over the globe's size.
  float fall = pow2(saturate(1.0 - pow4(d / uRoomLampRange))) / (d * d + 0.03);
  // The fixture's base shades what is level with it and above (the ceiling round it would burn
  // out to a saturated orange), and the deck keeps the lamp out of the loft but for a little bounce.
  float shade = mix(1.0, 0.14, smoothstep(-0.25, 0.35, (p.y - uRoomLamp.y) / d));
  shade *= mix(1.0, 0.1, smoothstep(uRoomY.x - 0.005, uRoomY.x + 0.06, p.y));
  vec3 lamp = uRoomLampColor * fall * ndl * shade;
  reflectedLight.directDiffuse += lamp * BRDF_Lambert(diffuseColor.rgb) * ao;
  // Daylight through the doorway: the reveal and the floor and walls just inside get the sky, and
  // the reveal no corner shade (it would read as a black frame against the day).
  float spill = 1.0 - smoothstep(0.12, 0.75, distance(p, uRoomDoor));
  float sky = mix(uRoomSky, 1.0, spill) * mix(1.0, 0.45, loft) * mix(ao, 1.0, spill);
  reflectedLight.indirectDiffuse *= sky;
  reflectedLight.indirectSpecular *= sky;
  // Inside, the fill is the lamp's light come back off the warm walls, not the blue sky: a little
  // of it everywhere, less in the loft, which only the stairwell lets it into.
  reflectedLight.indirectDiffuse += uRoomLampColor * 0.06 * mix(1.0, 0.35, loft) * ao * BRDF_Lambert(diffuseColor.rgb);
}`
      );
  };
  mat.customProgramCacheKey = () => 'rocket_round_room_light_v2';
}

/**
 * Sweeps a closed profile (a: out from the path's side, b: up) along a path: `at(t, a, b)` gives the
 * point for path parameter t in [0, 1]. Ends are capped. UVs run `len` metres along, the profile's
 * perimeter across, one paint tile per 0.9 m.
 */
function sweep(
  n: number,
  profile: ReadonlyArray<readonly [number, number]>,
  at: (t: number, a: number, b: number, out: THREE.Vector3) => void,
  len: number
): THREE.BufferGeometry {
  const m = profile.length;
  const per: number[] = [0];
  for (let k = 1; k <= m; k++) {
    const [a0, b0] = profile[k - 1], [a1, b1] = profile[k % m];
    per.push(per[k - 1] + Math.hypot(a1 - a0, b1 - b0));
  }
  const pos: number[] = [];
  const uv: number[] = [];
  const p = new THREE.Vector3();
  for (let i = 0; i <= n; i++) {
    for (let k = 0; k <= m; k++) {
      const [a, b] = profile[k % m];
      at(i / n, a, b, p);
      pos.push(p.x, p.y, p.z);
      uv.push(((i / n) * len) / 0.9, per[k] / 0.9);
    }
  }
  const index: number[] = [];
  const id = (i: number, k: number) => i * (m + 1) + k;
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < m; k++) index.push(id(i, k), id(i + 1, k), id(i, k + 1), id(i + 1, k + 1), id(i, k + 1), id(i + 1, k));
  }
  // Caps: a fan from each end ring's centre, wound to face away from the path.
  const centre = (i: number) => {
    const c = new THREE.Vector3();
    for (let k = 0; k < m; k++) c.add(new THREE.Vector3().fromArray(pos, id(i, k) * 3));
    return c.divideScalar(m);
  };
  const caps: Array<[number, number, number]> = [];
  for (const [i, j] of [[0, 1], [n, n - 1]] as const) {
    const c = centre(i);
    const away = c.clone().sub(centre(j));
    const ci = pos.length / 3;
    pos.push(c.x, c.y, c.z);
    uv.push(0, 0);
    const v = (k: number) => new THREE.Vector3().fromArray(pos, id(i, k) * 3);
    const flip = new THREE.Vector3().crossVectors(v(0).sub(c), v(1).sub(c)).dot(away) < 0;
    for (let k = 0; k < m; k++) caps.push(flip ? [ci, id(i, k + 1), id(i, k)] : [ci, id(i, k), id(i, k + 1)]);
  }
  // The sides' winding follows the profile's turn: face them out of the profile.
  const v = (q: number) => new THREE.Vector3().fromArray(pos, q * 3);
  const c0 = centre(0);
  const sideN = new THREE.Vector3().crossVectors(v(index[1]).sub(v(index[0])), v(index[2]).sub(v(index[0])));
  if (sideN.dot(v(index[0]).sub(c0)) < 0) {
    for (let q = 0; q < index.length; q += 3) [index[q + 1], index[q + 2]] = [index[q + 2], index[q + 1]];
  }
  // Caps get their own vertices so their normals stay flat (a rolled edge, not a dome).
  const g = new THREE.BufferGeometry();
  const capBase = pos.length / 3;
  for (const tri of caps) {
    for (const q of tri) {
      pos.push(pos[q * 3], pos[q * 3 + 1], pos[q * 3 + 2]);
      uv.push(uv[q * 2], uv[q * 2 + 1]);
    }
  }
  for (let q = 0; q < caps.length * 3; q++) index.push(capBase + q);
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

/** A rounded rectangle profile, a in [a0, a1], b in [b0, b1], corner radius r. */
function roundedProfile(a0: number, a1: number, b0: number, b1: number, r: number, seg = 3): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const corners: Array<[number, number, number]> = [
    [a1 - r, b0 + r, -Math.PI / 2],
    [a1 - r, b1 - r, 0],
    [a0 + r, b1 - r, Math.PI / 2],
    [a0 + r, b0 + r, Math.PI],
  ];
  for (const [ca, cb, start] of corners) {
    for (let k = 0; k <= seg; k++) {
      const t = start + (k / seg) * (Math.PI / 2);
      out.push([ca + Math.cos(t) * r, cb + Math.sin(t) * r]);
    }
  }
  return out;
}

export function buildRoundRoom(
  o: HullOpening,
  maps: { wall: Maps; deck: Maps },
  glowMat: THREE.Material,
  roundedRect: RoundedRect,
  track: Track
): RoundRoom {
  const room = new THREE.Group();
  room.name = 'rocketRoundRoom';
  // The room's frame in the tower's: origin on the axis at the floor (level with the frame's sill
  // lip), +Z out through the doorway. A room point at angle phi from +Z is at tower angle theta + phi.
  const yF = o.y - o.h / 2 + 0.008;
  const tx = new THREE.Vector3(Math.cos(o.theta), 0, -Math.sin(o.theta));
  const nz = new THREE.Vector3(Math.sin(o.theta), 0, Math.cos(o.theta));
  room.matrix.makeBasis(tx, new THREE.Vector3(0, 1, 0), nz).setPosition(0, yF, 0);
  room.matrix.decompose(room.position, room.quaternion, room.scale);

  const hullR = (y: number) => Math.max(0.18, rocketRadiusAtY(yF + y));
  const wallR = (y: number) => hullR(y) - WALL;
  const polar = (r: number, phi: number, y: number, out: THREE.Vector3) => out.set(r * Math.sin(phi), y, r * Math.cos(phi));
  /** A hull-local point at the door (lx arc length, ly from the door's centre, lz out of the hull). */
  const doorPoint = (lx: number, ly: number, lz: number, out: THREE.Vector3) => {
    const y = o.y + ly - yF;
    const r = hullR(y);
    return polar(r + lz, lx / r, y, out);
  };

  const u: RoomLight = {
    uRoomLamp: { value: new THREE.Vector3(0, CEIL - 0.062, 0) },
    uRoomLampColor: { value: new THREE.Color() },
    uRoomLampRange: { value: 1 },
    uRoomY: { value: new THREE.Vector3(CEIL, LOFT, LOFT_CEIL) },
    uRoomRadY: { value: new THREE.Vector4(0, 0.3, CEIL, LOFT_CEIL) },
    uRoomRad: { value: new THREE.Vector4(wallR(0), wallR(0.3), wallR(CEIL), wallR(LOFT_CEIL)) },
    uRoomDoor: { value: doorPoint(0, 0, -WALL, new THREE.Vector3()) },
    uRoomSky: { value: 0.28 },
  };
  const roomMat = (mat: THREE.MeshStandardMaterial) => {
    applyRoomLight(mat, u);
    return track(mat);
  };
  const wallMat = roomMat(standardMaterial('rocket.nookWall', maps.wall));
  const trimMat = roomMat(standardMaterial('rocket.nookTrim', maps.wall));
  const floorMat = roomMat(standardMaterial('rocket.nookFloor', maps.deck));

  const put = (geo: THREE.BufferGeometry, mat: THREE.Material, castShadow = false) => {
    const m = new THREE.Mesh(track(geo), mat);
    // The room is its own shadow caster: the hull's shell does not shade its inside from the sun.
    m.castShadow = castShadow;
    m.receiveShadow = true;
    room.add(m);
  };

  // ---- The wall: one grid round the room from the floor to the loft ceiling, fine round the
  // doorway (its cut is ragged by at most one cell, under the coaming) and coarse elsewhere. Every
  // row has every column, so no edge has a T-junction (they sparkle).
  {
    const doorPhi = (o.w / 2 + 0.09) / hullR(o.y - yF);
    const doorTop = o.y + o.h / 2 - yF + 0.08;
    const FINE = 0.022;
    const phis: number[] = [];
    const nFine = Math.ceil((2 * doorPhi * wallR(0.4)) / FINE);
    const nCoarse = Math.ceil(((Math.PI * 2 - 2 * doorPhi) * wallR(0.4)) / 0.09);
    for (let i = 0; i <= nFine; i++) phis.push(-doorPhi + (2 * doorPhi * i) / nFine);
    for (let i = 1; i <= nCoarse; i++) phis.push(doorPhi + ((Math.PI * 2 - 2 * doorPhi) * i) / nCoarse);
    const ys: number[] = [];
    const nLow = Math.ceil((doorTop + LAP) / FINE);
    const nHigh = Math.ceil((LOFT_CEIL - doorTop) / 0.1);
    for (let j = 0; j <= nLow; j++) ys.push(-LAP + ((doorTop + LAP) * j) / nLow);
    for (let j = 1; j <= nHigh; j++) ys.push(doorTop + ((LOFT_CEIL + LAP - doorTop) * j) / nHigh);
    // A whole number of paint tiles round the room, so the paint meets itself at the back.
    const tiles = Math.round((Math.PI * 2 * wallR(0.5)) / 0.9);
    const pos: number[] = [];
    const nrm: number[] = [];
    const uv: number[] = [];
    const p = new THREE.Vector3();
    for (const y of ys) {
      const r = wallR(y);
      const dr = (wallR(y + 0.01) - wallR(y - 0.01)) / 0.02;
      for (const phi of phis) {
        polar(r, phi, y, p);
        pos.push(p.x, p.y, p.z);
        // Into the room, leaning with the hull's flare.
        const k = 1 / Math.hypot(1, dr);
        nrm.push(-Math.sin(phi) * k, dr * k, -Math.cos(phi) * k);
        uv.push(((phi + Math.PI) / (Math.PI * 2)) * tiles, y / 0.9);
      }
    }
    const nc = phis.length;
    const index: number[] = [];
    const half = 0.5 * Math.hypot(FINE * 1.1, FINE * 1.1);
    for (let j = 0; j < ys.length - 1; j++) {
      for (let i = 0; i < nc - 1; i++) {
        const phi = (phis[i] + phis[i + 1]) / 2;
        const y = (ys[j] + ys[j + 1]) / 2;
        if (Math.abs(phi) < doorPhi && roundedRectSdf(phi * hullR(y), y + yF - o.y, o.w / 2, o.h / 2, o.cr) < half + 0.003) continue;
        const a = j * nc + i, b = a + 1, c = a + nc, d = c + 1;
        index.push(a, c, b, b, c, d);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(index);
    put(g, wallMat, true);
  }

  // ---- Floor, ceiling deck, loft ceiling: flat discs run LAP into the wall. The deck has a notch
  // over the stair (the stairwell); it starts where the walker's head on the stair would reach it.
  const phi0 = (o.w / 2 + 0.13) / hullR(0.36); // the first riser, beside the door's coaming
  const riserPhi = (k: number) => phi0 + (k - 1) * STEP; // riser k of 1..RISERS
  const phiTop = riserPhi(RISERS);
  const phiWell = riserPhi(6) - 0.12;
  const R_WELL = R_IN - 0.05;
  const disc = (y: number, up: boolean, notch: boolean): THREE.BufferGeometry => {
    const r = wallR(y) + LAP;
    const pts: THREE.Vector2[] = [];
    // (x, z) to shape space: the shape is turned flat below, facing up or down.
    const v2 = (rad: number, phi: number) => new THREE.Vector2(rad * Math.sin(phi), (up ? -1 : 1) * rad * Math.cos(phi));
    const N = 96;
    if (notch) {
      for (let i = 0; i <= N; i++) pts.push(v2(r, phiTop + ((Math.PI * 2 - (phiTop - phiWell)) * i) / N));
      for (let i = 0; i <= 24; i++) pts.push(v2(R_WELL, phiWell + ((phiTop - phiWell) * i) / 24));
    } else {
      for (let i = 0; i < N; i++) pts.push(v2(r, (Math.PI * 2 * i) / N));
    }
    const g = new THREE.ShapeGeometry(new THREE.Shape(pts), 1);
    g.rotateX(up ? -Math.PI / 2 : Math.PI / 2);
    g.translate(0, y, 0);
    return g;
  };
  const scaleUv = (g: THREE.BufferGeometry, f: (x: number, z: number) => [number, number]) => {
    const pos = g.attributes.position, uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, ...f(pos.getX(i), pos.getZ(i)));
    return g;
  };
  // Deck plate is the fin rust map, clamped: one patch over the whole floor, at half scale.
  const deckUv = (ox: number, oy: number) => (x: number, z: number): [number, number] => [ox + x / 2.3, oy + (z * 1.15) / (2.84 * 2.3)];
  put(scaleUv(disc(0, true, false), deckUv(0.5, 0.5)), floorMat);
  put(scaleUv(disc(CEIL, false, true), (x, z) => [x / 0.9, z / 0.9]), wallMat, true);
  put(scaleUv(disc(LOFT, true, true), deckUv(0.5, 0.55)), floorMat);
  put(scaleUv(disc(LOFT_CEIL, false, false), (x, z) => [x / 0.9, z / 0.9]), wallMat, true);
  // The stairwell's edge: a rolled fascia round the notch, over the deck's cut edge.
  {
    const prof = roundedProfile(-0.012, 0.012, -0.008, DECK + 0.008, 0.008);
    const arcLen = (phiTop - phiWell) * R_WELL;
    put(sweep(24, prof, (t, a, b, out) => polar(R_WELL - a, phiWell + t * (phiTop - phiWell), CEIL + b, out), arcLen), trimMat);
    for (const phi of [phiWell, phiTop]) {
      const r1 = wallR(CEIL) + LAP;
      put(sweep(4, prof, (t, a, b, out) => {
        const r = R_WELL - 0.012 + t * (r1 - R_WELL + 0.012);
        return polar(r, phi + a / r, CEIL + b, out);
      }, r1 - R_WELL), trimMat);
    }
  }

  // ---- The doorway's reveal: a sleeve round the opening from the room's wall out behind the
  // frame, and a riveted coaming on the inside, like the frame outside.
  const toDoor = (geo: THREE.BufferGeometry) => {
    const pos = geo.attributes.position;
    const p = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      doorPoint(pos.getX(i), pos.getY(i), pos.getZ(i), p);
      pos.setXYZ(i, p.x, p.y, p.z);
    }
    geo.computeVertexNormals();
    return geo;
  };
  {
    const sleeve = new THREE.Shape(roundedRect(o.w + 0.03, o.h + 0.03, o.cr + 0.015, false, 6, 6));
    sleeve.holes.push(new THREE.Path(roundedRect(o.w + 0.002, o.h + 0.002, o.cr + 0.001, true, 6, 6)));
    const sleeveGeo = new THREE.ExtrudeGeometry(sleeve, { depth: WALL + 0.022, bevelEnabled: false });
    sleeveGeo.translate(0, 0, -WALL - 0.012);
    put(toDoor(sleeveGeo), trimMat);
    const coaming = new THREE.Shape(roundedRect(o.w + 0.13, o.h + 0.13, o.cr + 0.05, false, 6, 6));
    coaming.holes.push(new THREE.Path(roundedRect(o.w + 0.004, o.h + 0.004, o.cr + 0.002, true, 6, 6)));
    const coamingGeo = new THREE.ExtrudeGeometry(coaming, { depth: 0.016, bevelEnabled: true, bevelSize: 0.004, bevelThickness: 0.004, bevelSegments: 2 });
    coamingGeo.translate(0, 0, -WALL - 0.018);
    put(toDoor(coamingGeo), trimMat);
    const ring = roundedRect(o.w + 0.085, o.h + 0.085, o.cr + 0.035, false, 4, 4);
    const COUNT = 14;
    for (let i = 0; i < COUNT; i++) {
      const q = ring[Math.floor((i / COUNT) * ring.length) % ring.length];
      const g = new THREE.SphereGeometry(0.0065, 6, 5);
      g.scale(1, 1, 0.58);
      g.translate(q.x, q.y, -WALL - 0.022);
      put(toDoor(g), trimMat);
    }
  }

  // ---- The stair: open steel treads with rolled nosings between two curved stringers (the open
  // side's and one along the wall), and a handrail on posts over the open side.
  const nosingY = (phi: number) => RISE * ((phi - phi0) / STEP + 1); // tread k's front edge at riser k
  for (let k = 1; k < RISERS; k++) {
    const a0 = riserPhi(k), a1 = riserPhi(k + 1) + 0.02;
    const top = k * RISE;
    const BEV = 0.004;
    const rOut = wallR(top) + LAP;
    const pts: THREE.Vector2[] = [];
    const ri = R_IN - 0.004 + BEV, ro = rOut - BEV;
    const b0 = a0 + BEV / ri, b1 = a1 - BEV / ri;
    // Shape space (x, -z): turned flat and extruded up below.
    for (let i = 0; i <= 6; i++) { const t = b0 + ((b1 - b0) * i) / 6; pts.push(new THREE.Vector2(ro * Math.sin(t), -ro * Math.cos(t))); }
    for (let i = 6; i >= 0; i--) { const t = b0 + ((b1 - b0) * i) / 6; pts.push(new THREE.Vector2(ri * Math.sin(t), -ri * Math.cos(t))); }
    const geo = new THREE.ExtrudeGeometry(new THREE.Shape(pts), {
      depth: TREAD_T - 2 * BEV, bevelEnabled: true, bevelSize: BEV, bevelThickness: BEV, bevelSegments: 2, curveSegments: 4,
    });
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, top - TREAD_T + BEV, 0);
    // Tread texture: the deck map at its own scale, a different patch per step.
    scaleUv(geo, (x, z) => [0.3 + (x + 1.1) / 4.6 + k * 0.013, 0.2 + (z + 1.1) / 9.0 + k * 0.021]);
    put(geo, floorMat, true);
    // A rolled steel nosing on the front edge (worn treads keep their edges in steel).
    const nose = new THREE.CylinderGeometry(0.01, 0.01, rOut - R_IN, 10);
    nose.rotateZ(Math.PI / 2);
    nose.translate((R_IN + rOut) / 2, top - 0.009, 0);
    nose.rotateY(a0 + 0.008 / 0.8 - Math.PI / 2); // +X to the radial at phi
    put(nose, trimMat);
  }
  const STR_TOP = 0.026, STR_BOT = 0.09; // ~0.35 m deep to the walker
  const strStart = phi0 - 0.6 * STEP;
  const strLen = (phiTop - strStart) * 0.8;
  const stringerAt = (rOf: (y: number) => number) => (t: number, a: number, b: number, out: THREE.Vector3) => {
    const phi = strStart + t * (phiTop - strStart);
    const h = nosingY(phi);
    const y = b > 0.5 ? h + STR_TOP : Math.max(-LAP, h - STR_BOT);
    return polar(rOf(y) + a, phi, y, out);
  };
  // Profile: a across the plate (+ out from the room's axis), b picks the top (1) or bottom (0) edge.
  const plate = (a0: number, a1: number): Array<[number, number]> => [[a0, 0], [a1, 0], [a1, 1], [a0, 1]];
  put(sweep(40, plate(-0.012, 0), stringerAt(() => R_IN), strLen), trimMat, true);
  put(sweep(40, plate(-0.018, LAP), stringerAt((y) => wallR(y)), strLen * 1.3), trimMat);
  // Rivets where each tread is bolted to the open stringer.
  const rivet = (r: number, phi: number, y: number) => {
    const g = new THREE.SphereGeometry(0.006, 7, 4, 0, Math.PI * 2, 0, Math.PI / 2);
    g.scale(1, 0.6, 1);
    // The dome along -X, then +X turned to the radial at phi (rotateY(phi - pi/2)): it faces the axis.
    g.rotateZ(Math.PI / 2);
    g.translate(r, y, 0);
    g.rotateY(phi - Math.PI / 2);
    put(g, trimMat);
  };
  for (let k = 1; k < RISERS; k++) rivet(R_IN - 0.012, (riserPhi(k) + riserPhi(k + 1)) / 2, k * RISE - 0.05);
  // Handrail: a rolled bar on posts, ends on the first and last posts under a ball.
  {
    const rRail = R_IN - 0.006;
    const p1 = riserPhi(1) + 0.4 * STEP, p2 = phiTop - 0.3 * STEP;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 40; i++) {
      const phi = p1 + ((p2 - p1) * i) / 40;
      pts.push(polar(rRail, phi, nosingY(phi) + RAIL_H, new THREE.Vector3()));
    }
    const rail = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 64, 0.009, 8, false);
    put(rail, trimMat);
    const posts = [p1, ...[4, 7, 10, 13].map((k) => (riserPhi(k) + riserPhi(k + 1)) / 2), p2];
    for (const phi of posts) {
      const y0 = nosingY(phi) + STR_TOP - 0.004;
      const y1 = nosingY(phi) + RAIL_H;
      const post = new THREE.CylinderGeometry(0.0065, 0.0065, y1 - y0, 8);
      post.translate(0, (y0 + y1) / 2, 0);
      const at = polar(rRail, phi, 0, new THREE.Vector3());
      post.translate(at.x, 0, at.z);
      put(post, trimMat);
    }
    for (const phi of [p1, p2]) {
      const ball = new THREE.SphereGeometry(0.014, 12, 8);
      ball.translate(...polar(rRail, phi, nosingY(phi) + RAIL_H, new THREE.Vector3()).toArray());
      put(ball, trimMat);
    }
  }

  // ---- Wall trim: a skirting round the floor and a riveted seam strap at mid-height. Both stop
  // inside the wall stringer where the stair crosses them, and at the door's coaming.
  const coamingPhi = (o.w / 2 + 0.065) / hullR(0.36);
  const ring = (prof: Array<[number, number]>, y0: number, pA: number, pB: number) => {
    const n = Math.max(2, Math.ceil(((pB - pA) * wallR(y0)) / 0.06));
    return sweep(n, prof, (t, a, b, out) => polar(wallR(y0 + b) - a, pA + t * (pB - pA), y0 + b, out), (pB - pA) * wallR(y0));
  };
  // Profiles: a out of the wall, b up.
  const skirt: Array<[number, number]> = [[-LAP, 0], [0.014, 0], [0.014, 0.036], [0.01, 0.046], [0.0, 0.05], [-LAP, 0.05]];
  const strap = roundedProfile(-LAP, 0.01, -0.018, 0.018, 0.005, 2);
  // Where the wall stringer's foot is up off a height y (its bottom edge = nosing - STR_BOT).
  const clearOf = (y: number) => phi0 + ((y + STR_BOT) / RISE - 1) * STEP;
  const skirtStart = clearOf(0.03);
  put(ring(skirt, -0.004, skirtStart, Math.PI * 2 - coamingPhi), trimMat);
  const STRAP_Y = 0.44;
  const strapA = phi0 + ((STRAP_Y - 0.006 - STR_TOP) / RISE - 1) * STEP; // into the stringer from below
  const strapB = clearOf(STRAP_Y + 0.004); // out of it above
  put(ring(strap, STRAP_Y, coamingPhi, strapA), trimMat);
  put(ring(strap, STRAP_Y, strapB, Math.PI * 2 - coamingPhi), trimMat);
  for (const [pA, pB] of [[coamingPhi, strapA], [strapB, Math.PI * 2 - coamingPhi]]) {
    const n = Math.floor(((pB - pA) * wallR(STRAP_Y)) / 0.1);
    for (let i = 1; i < n; i++) {
      const phi = pA + ((pB - pA) * i) / n;
      const g = new THREE.SphereGeometry(0.0052, 7, 4, 0, Math.PI * 2, 0, Math.PI / 2);
      g.scale(1, 0.6, 1);
      g.rotateZ(Math.PI / 2); // the dome along -X: into the room once turned to phi
      g.translate(wallR(STRAP_Y) - 0.0095, STRAP_Y, 0);
      g.rotateY(phi - Math.PI / 2);
      put(g, trimMat);
    }
  }

  // ---- The lamp: a caged bulkhead globe on the ceiling at the room's centre.
  {
    const lampY = u.uRoomLamp.value.y;
    const base = new THREE.CylinderGeometry(0.042, 0.046, 0.014, 20);
    base.translate(0, CEIL - 0.007, 0);
    put(base, trimMat);
    const body = new THREE.CylinderGeometry(0.026, 0.03, 0.024, 16);
    body.translate(0, CEIL - 0.026, 0);
    put(body, trimMat);
    const globe = new THREE.SphereGeometry(0.026, 16, 12);
    globe.scale(1, 1.15, 1);
    globe.translate(0, lampY, 0);
    put(globe, glowMat);
    for (const turn of [0, Math.PI / 2]) {
      const hoop = new THREE.TorusGeometry(0.036, 0.0028, 6, 20, Math.PI);
      hoop.rotateX(Math.PI); // the half-ring hangs below its diameter
      hoop.rotateY(turn);
      hoop.scale(1, 1.6, 1);
      hoop.translate(0, CEIL - 0.036, 0);
      put(hoop, trimMat);
    }
  }

  const clearOut = (roots: readonly THREE.Object3D[]) => {
    room.updateWorldMatrix(true, false);
    const toRoom = new THREE.Matrix4();
    const fromRoom = new THREE.Matrix4();
    const p = new THREE.Vector3();
    const done = new Set<THREE.BufferGeometry>();
    for (const root of roots) {
      root.updateMatrixWorld(true);
      root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || (mesh as THREE.InstancedMesh).isInstancedMesh || done.has(mesh.geometry)) return;
        for (let a: THREE.Object3D | null = mesh; a; a = a.parent) if (a === room) return;
        done.add(mesh.geometry);
        toRoom.copy(room.matrixWorld).invert().multiply(mesh.matrixWorld);
        fromRoom.copy(toRoom).invert();
        const pos = mesh.geometry.attributes.position;
        let moved = false;
        for (let i = 0; i < pos.count; i++) {
          p.fromBufferAttribute(pos, i).applyMatrix4(toRoom);
          // From a little under the floor (a face from there up would still cross it) to the top.
          if (p.y < -0.2 || p.y > LOFT_CEIL + 0.1) continue;
          const r = Math.hypot(p.x, p.z);
          const out = hullR(Math.max(0, p.y)) - 0.012;
          if (r >= out) continue;
          const k = out / Math.max(r, 1e-4);
          p.set(p.x * k, p.y, p.z * k).applyMatrix4(fromRoom);
          pos.setXYZ(i, p.x, p.y, p.z);
          moved = true;
        }
        if (moved) {
          pos.needsUpdate = true;
          mesh.geometry.computeBoundingSphere();
        }
      });
    }
  };

  const lamp = lampUniforms('light.rocketNook', u.uRoomLampColor, u.uRoomLampRange);
  return { group: room, setNight: lamp, clearOut };
}
