import * as THREE from 'three';
import { buildRailwayProps } from './track/railwayProps';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

import { getRiverSample, getTerrainHeight } from './terrain';
import { mulberry32 } from './noise';
import type { ProceduralTextureSet } from './textures';
import { mergeIndexed, mergePart } from './mergeParts';
import { look, watchProgram } from '../look/layer';
import { lambertMaterial, triplanarMaterial } from '../look/material';
import {
  MASTER_TRACK_PTS,
  MOUNTAIN_CENTER,
  RAIL_TOP_OFFSET,
  TRACK_DECK,
  TRACK_GAUGE,
  buildTunnelFrames,
  ensureTrackCurve,
  findClosestU,
  isInsideTrainMountain2D,
  isNearTrainTrack2D,
  masterTunnelFrames,
  sampleTrackFrame,
  type PortalFrame,
  type TrackDeck,
  type TrainTrackSystem,
  type TunnelFrames,
} from './track/trackCurve';
import {
  GIRDER_UV_SCALE,
  ageIronLatticeMaterial,
  ageRailMaterial,
  ageSleeperMaterial,
  brushedFlat,
  buildSweptRailGeo,
  pushBeamMatrix,
  pushStrutMatrix,
} from './track/trackMaterials';

export {
  MOUNTAIN_CENTER,
  RAIL_TOP_OFFSET,
  TRACK_DECK,
  TRACK_GAUGE,
  buildTunnelFrames,
  isInsideTrainMountain2D,
  isNearTrainTrack2D,
  masterTunnelFrames,
  sampleTrackFrame,
  type PortalFrame,
  type TrackDeck,
  type TrainTrackSystem,
  type TunnelFrames,
};

export function* buildTrainTrack(
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T
): Generator<void, TrainTrackSystem, void> {
  const trackCurve = ensureTrackCurve();
  const trackLength = trackCurve.getLength();
  const rng = mulberry32(91427);

  const group = new THREE.Group();
  group.name = 'trainRailwaySystem';

  // =========================================================================
  // 1. TUNNEL PORTAL FRAMES & BORE DISTANCE FUNCTION (for Mountain Carving!)
  // =========================================================================
  // Along trackCurve:
  //   Leg 1 (u ~ 0.00..0.15): Hero high river viaduct
  //   Leg 2 (u ~ 0.15..0.44): Outer-left horseshoe & back forest perimeter
  //   Leg 3 (u ~ 0.44..0.49): Mountain stone tunnel (rear portal -> vaulted bore -> front portal)
  //   Leg 4 (u ~ 0.49..0.76): Far-right cove, wildflowers & foreground river timber trestle (passes under Leg 1!)
  //   Leg 5 (u ~ 0.76..1.00): Scenic inner-left forest climb -> high back-ridge lattice viaduct!
  const { heroLocomotiveU, tunnelFrontPortal, tunnelRearPortal, isInsideTunnelU, tunnelSamples, getTunnelBoreDist } =
    buildTunnelFrames(trackCurve);

  // =========================================================================
  // 2. PROCEDURAL MATERIALS (Burnished Steel Rails, Sunlit Oak & Riveted Iron!)
  // =========================================================================
  const railSteelMat = track(new THREE.MeshLambertMaterial());
  ageRailMaterial(railSteelMat, look('metal.railSteel'));
  if (import.meta.hot) {
    watchProgram(
      () => look('metal.railSteel'),
      (r) => {
        ageRailMaterial(railSteelMat, r);
        railSteelMat.needsUpdate = true;
      },
    );
  }

  const tiePlateIronMat = track(lambertMaterial('trestle.iron'));
  ageIronLatticeMaterial(tiePlateIronMat, true);

  const girderMat = track(lambertMaterial('track.girder'));
  brushedFlat(girderMat, GIRDER_UV_SCALE);

  // Matte pressed-steel sleepers; the shader paints the steel, the instance colour shades each tie.
  const sleeperMat = track(lambertMaterial('track.sleeper'));
  ageSleeperMaterial(sleeperMat, TRACK_GAUGE * 0.5, 0.268); // rails, guard-timber bolts

  const ironLatticeMat = track(lambertMaterial('viaduct.lattice'));
  ageIronLatticeMaterial(ironLatticeMat, false);

  const timberTrestleMat = track(lambertMaterial('trestle.timber', { map: textures.woodColor }));

  const pierStoneMat = track(triplanarMaterial('trestle.pier', textures));

  // =========================================================================
  // 3. CONTINUOUS SWEPT VIGNOLES I-BEAM STEEL RAILS + FLANGED DECK GIRDERS
  // =========================================================================
  const halfG = TRACK_GAUGE * 0.5;
  // Authentic 10-point Vignoles T-rail cross-section:
  //   flat wide base foot (resting on cast-iron tie plates at y=0.025) -> narrow vertical web -> crowned steel running head (y=0.068)!
  const makeRailProfile = (cx: number): Array<[number, number]> => [
    [cx - 0.019,  0.025], // bottom-left foot flange
    [cx + 0.019,  0.025], // bottom-right foot flange
    [cx + 0.019,  0.031], // top-right foot edge
    [cx + 0.0055, 0.035], // lower-right web fillet
    [cx + 0.0055, 0.052], // upper-right web fillet
    [cx + 0.0125, 0.055], // lower-right railhead cheek
    [cx + 0.0125, 0.064], // upper-right railhead shoulder
    [cx + 0.0095, 0.068], // crowned running top right (RAIL_TOP_OFFSET = 0.068!)
    [cx - 0.0095, 0.068], // crowned running top left
    [cx - 0.0125, 0.064], // upper-left railhead shoulder
    [cx - 0.0125, 0.055], // lower-left railhead cheek
    [cx - 0.0055, 0.052], // upper-left web fillet
    [cx - 0.0055, 0.035], // lower-left web fillet
    [cx - 0.019,  0.031], // top-left foot edge
  ];
  const railProfiles = [makeRailProfile(-halfG), makeRailProfile(halfG)];

  // Flanged twin longitudinal bridge deck girders strictly BELOW sleepers (y = -0.175 .. -0.022)
  // + outer bolted timber wheel-guard curbs strictly ON TOP OF sleepers (y = +0.022 .. +0.056) -> ZERO interpenetration!
  const makeFlangedGirderProfile = (cx: number, webW: number, flangeW: number, y0: number, y1: number): Array<[number, number]> => {
    const hw = webW * 0.5;
    const hf = flangeW * 0.5;
    const ft = 0.024;
    return [
      [cx - hf, y0],
      [cx + hf, y0],
      [cx + hf, y0 + ft],
      [cx + hw, y0 + ft + 0.008],
      [cx + hw, y1 - ft - 0.008],
      [cx + hf, y1 - ft],
      [cx + hf, y1],
      [cx - hf, y1],
      [cx - hf, y1 - ft],
      [cx - hw, y1 - ft - 0.008],
      [cx - hw, y0 + ft + 0.008],
      [cx - hf, y0 + ft],
    ];
  };
  const makeGuardTimberProfile = (cx: number, w: number, y0: number, y1: number): Array<[number, number]> => {
    const hw = w * 0.5;
    const ch = 0.006;
    return [
      [cx - hw, y0],
      [cx + hw, y0],
      [cx + hw, y1 - ch],
      [cx + hw - ch, y1],
      [cx - hw + ch, y1],
      [cx - hw, y1 - ch],
    ];
  };
  const masterGirderProfiles = [
    makeFlangedGirderProfile(-0.175, 0.056, 0.104, -0.175, -0.022),
    makeFlangedGirderProfile( 0.175, 0.056, 0.104, -0.175, -0.022),
    // Outer chamfered timber wheel-guard curbs resting cleanly ON TOP OF the oak sleepers!
    makeGuardTimberProfile(-0.268, 0.044, 0.022, 0.056),
    makeGuardTimberProfile( 0.268, 0.044, 0.022, 0.056),
  ];

  const masterRailsMesh = new THREE.Mesh(
    track(buildSweptRailGeo(trackCurve, 340, railProfiles, 0.5)),
    railSteelMat
  );
  masterRailsMesh.name = 'unifiedTrackRails';
  masterRailsMesh.castShadow = true;
  masterRailsMesh.receiveShadow = true;

  const masterGirdersMesh = new THREE.Mesh(
    track(buildSweptRailGeo(trackCurve, 300, masterGirderProfiles, GIRDER_UV_SCALE)),
    girderMat
  );
  masterGirdersMesh.name = 'unifiedTrackGirders';
  masterGirdersMesh.castShadow = true;
  masterGirdersMesh.receiveShadow = true;

  group.add(masterRailsMesh, masterGirdersMesh);

  yield;

  // =========================================================================
  // 4. PRESSED-STEEL TROUGH SLEEPERS + IRON TIE PLATES, HOOK CLAMPS & FLOOR DIAPHRAGMS
  // =========================================================================
  const sleeperSpacing = 0.155;
  const totalTies = Math.round(trackLength / sleeperSpacing);

  // Pressed-steel trough sleeper: a 5 mm top plate with sloped skirts, open underneath, closed by a
  // spade at each end that bites down past the girders. The top stays at y 0.022, so the rails,
  // plates and guard timbers keep their seats. Profile drawn in (z, y), extruded along the tie.
  const trough = new THREE.Shape();
  trough.moveTo(-0.046, -0.022);
  trough.lineTo(-0.041, -0.022);
  trough.lineTo(-0.0355, 0.017);
  trough.lineTo(0.0355, 0.017);
  trough.lineTo(0.041, -0.022);
  trough.lineTo(0.046, -0.022);
  trough.lineTo(0.040, 0.022);
  trough.lineTo(-0.040, 0.022);
  trough.closePath();
  const spade = new THREE.Shape();
  spade.moveTo(-0.047, -0.034);
  spade.lineTo(0.047, -0.034);
  spade.lineTo(0.040, 0.022);
  spade.lineTo(-0.040, 0.022);
  spade.closePath();
  const sleeperBody = new THREE.ExtrudeGeometry(trough, { depth: 0.630, bevelEnabled: false });
  const spadeA = new THREE.ExtrudeGeometry(spade, { depth: 0.005, bevelEnabled: false });
  const spadeB = spadeA.clone();
  // rotateY(+90 deg) turns the extrusion axis (z) into the tie axis (x).
  sleeperBody.rotateY(Math.PI * 0.5).translate(-0.315, 0, 0);
  spadeA.rotateY(Math.PI * 0.5).translate(0.315, 0, 0);
  spadeB.rotateY(Math.PI * 0.5).translate(-0.320, 0, 0);
  const sleeperGeo = track(mergeIndexed([sleeperBody, spadeA, spadeB], false)!);
  sleeperBody.dispose();
  spadeA.dispose();
  spadeB.dispose();
  const sleeperInst = new THREE.InstancedMesh(sleeperGeo, sleeperMat, totalTies);
  sleeperInst.name = 'railwaySleepers';
  sleeperInst.castShadow = true;
  sleeperInst.receiveShadow = true;

  // Tie hardware. The plate is a thin bed under the rail foot (sleeper top 0.022 -> foot 0.025), wider
  // than the foot, with a spike head biting the foot on each side; a box as tall as the foot read as
  // a lump of rock on the steel. The guard bolt is a square washer with a nut, seated on the timber.
  const plateGeoParts: THREE.BufferGeometry[] = [];
  const plateBase = new THREE.BoxGeometry(0.058, 0.0045, 0.066);
  const spikeHead = new THREE.BoxGeometry(0.008, 0.005, 0.010);
  const boltWasher = new THREE.BoxGeometry(0.020, 0.0022, 0.020);
  const boltNut = new THREE.BoxGeometry(0.010, 0.0045, 0.010);
  const hookClamp = new THREE.BoxGeometry(0.022, 0.032, 0.024);
  const pushNormPart = (target: THREE.BufferGeometry[], src: THREE.BufferGeometry, px: number, py: number, pz: number) => {
    const g = mergePart(src);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
    g.translate(px, py, pz);
    target.push(g);
  };
  for (const s of [-1, 1]) {
    const rx = s * halfG;
    // Sunk 1 mm into the tie so the joint has no gap; the top meets the rail foot underside.
    pushNormPart(plateGeoParts, plateBase, rx, 0.02275, 0);
    // Spike heads lap 2 mm over the foot edge (foot half-width 0.019), staggered along the track.
    pushNormPart(plateGeoParts, spikeHead, rx - 0.021, 0.0275, -0.016);
    pushNormPart(plateGeoParts, spikeHead, rx + 0.021, 0.0275, 0.016);
    // Washer and nut on the guard timber top (0.056).
    pushNormPart(plateGeoParts, boltWasher, s * 0.268, 0.0569, 0);
    pushNormPart(plateGeoParts, boltNut, s * 0.268, 0.0600, 0);
    // Forged iron bridge-tie hook clamp securing the oak sleeper onto the longitudinal girder top flange!
    pushNormPart(plateGeoParts, hookClamp, s * 0.232, -0.028, 0);
  }
  plateBase.dispose();
  spikeHead.dispose();
  boltWasher.dispose();
  boltNut.dispose();
  hookClamp.dispose();
  const tieHardwareGeo = track(mergeIndexed(plateGeoParts, false)!);
  for (const g of plateGeoParts) g.dispose();

  const tieHardwareMat = track(lambertMaterial('track.tieHardware'));
  const tieHardwareInst = new THREE.InstancedMesh(tieHardwareGeo, tieHardwareMat, totalTies);
  tieHardwareInst.name = 'railwayTiePlatesAndSpikes';
  tieHardwareInst.castShadow = false; // 1cm spikes/plates seated flush on sleepers don't cast visible exterior shadows
  tieHardwareInst.receiveShadow = true;

  // Transverse Bridge Deck Floor Diaphragms + Vertical Girder Web Stiffener Ribs (36 tris/instance vs 324 -> -45k tris!)
  const diaphParts: THREE.BufferGeometry[] = [];
  const crossBeam = new THREE.BoxGeometry(0.32, 0.115, 0.036);
  const webStiff = new THREE.BoxGeometry(0.024, 0.132, 0.032);
  pushNormPart(diaphParts, crossBeam, 0, -0.098, 0);
  for (const s of [-1, 1]) {
    // Exterior vertical girder web stiffener brackets seated cleanly between top & bottom girder flanges!
    pushNormPart(diaphParts, webStiff, s * 0.212, -0.098, 0);
  }
  crossBeam.dispose();
  webStiff.dispose();
  const diaphGeo = track(mergeIndexed(diaphParts, false)!);
  for (const g of diaphParts) g.dispose();

  const diaphStep = 3;
  const diaphCount = Math.ceil(totalTies / diaphStep);
  const diaphInst = new THREE.InstancedMesh(diaphGeo, tiePlateIronMat, diaphCount);
  diaphInst.name = 'railwayDeckDiaphragms';
  diaphInst.castShadow = true;
  diaphInst.receiveShadow = true;

  const pos = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const negTan = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const rotMat = new THREE.Matrix4();
  const instMat = new THREE.Matrix4();
  const tieCol = new THREE.Color();

  let dIdx = 0;
  for (let i = 0; i < totalTies; i++) {
    const u = i / totalTies;
    sampleTrackFrame(trackCurve, u, pos, tan, right, up);
    // CRITICAL: right x up = -tan, so makeBasis(right, up, -tan) guarantees a RIGHT-HANDED matrix (det = +1)
    // and prevents backface-culling / inside-out shading on sleepers, tie plates, and deck diaphragms!
    negTan.copy(tan).negate();
    rotMat.makeBasis(right, up, negTan);
    instMat.copy(rotMat);
    instMat.setPosition(pos.x, pos.y, pos.z);
    sleeperInst.setMatrixAt(i, instMat);
    tieHardwareInst.setMatrixAt(i, instMat);
    if (i % diaphStep === 0 && dIdx < diaphCount) {
      diaphInst.setMatrixAt(dIdx++, instMat);
    }
    // Neighbours differ in shade only; the stains carry the detail.
    const shade = 0.86 + rng() * 0.18;
    tieCol.setRGB(shade, shade * 0.97, shade * 0.93);
    sleeperInst.setColorAt(i, tieCol);
  }
  sleeperInst.instanceMatrix.needsUpdate = true;
  if (sleeperInst.instanceColor) sleeperInst.instanceColor.needsUpdate = true;
  tieHardwareInst.instanceMatrix.needsUpdate = true;
  diaphInst.instanceMatrix.needsUpdate = true;
  group.add(sleeperInst, tieHardwareInst, diaphInst);

  // A repaint point for the async build (one ~57 ms task before, measured 2026-12-04).
  yield;

  // =========================================================================
  // 5. HERO STONE MASONRY PIER + STEEL LATTICE TOWERS + TIMBER TRESTLES
  // =========================================================================
  const ironStrutMatrices: THREE.Matrix4[] = [];
  const timberStrutMatrices: THREE.Matrix4[] = [];
  const footingMatrices: THREE.Matrix4[] = [];

  // Dense centerline lookup used to ensure NO pier or trestle bent EVER drops through a lower track crossing!
  const crossCheckSamples: THREE.Vector3[] = [];
  for (let i = 0; i < 360; i++) crossCheckSamples.push(trackCurve.getPointAt(i / 360));
  const hasLowerTrackBeneath = (x: number, z: number, topY: number, minPad = 0.78): boolean => {
    const padSq = minPad * minPad;
    for (let i = 0; i < crossCheckSamples.length; i++) {
      const s = crossCheckSamples[i];
      if (topY - s.y > 0.35) {
        const dx = x - s.x;
        const dz = z - s.z;
        if (dx * dx + dz * dz < padSq) return true;
      }
    }
    return false;
  };

  // 5a. Hero Dressed-Stone Masonry Viaduct Pier with Beveled Corbels, Cast-Iron Bridge Bearing Shoes & Arch Skewbacks!
  const stonePierU = findClosestU(trackCurve, new THREE.Vector3(-1.12, 2.96, 3.25));
  const spFrame = sampleTrackFrame(trackCurve, stonePierU);
  const spGroundY = Math.min(getTerrainHeight(spFrame.pos.x, spFrame.pos.z), 1.02) - 0.25;
  // Seat stone pier cap cleanly BELOW the lowest downhill edge of the sloped viaduct girders (-0.175)
  // so cast-iron bridge bearing shoes bridge the exact slope without stone clipping into wood!
  const spSeatY = spFrame.pos.y - 0.275;
  const spH = Math.max(0.5, spSeatY - spGroundY);
  const pierYaw = Math.atan2(spFrame.tan.x, spFrame.tan.z);

  const stonePierGroup = new THREE.Group();
  stonePierGroup.name = 'heroStoneViaductPier';
  stonePierGroup.position.set(spFrame.pos.x, spGroundY, spFrame.pos.z);
  stonePierGroup.rotation.y = pierYaw;

  // Merge all 5 dressed-stone blocks + 8 cast-iron bearing shoes into 2 single draw calls (instead of 13!)
  const pierStoneParts: THREE.BufferGeometry[] = [];
  const pierIronParts: THREE.BufferGeometry[] = [];
  const pushPierPart = (target: THREE.BufferGeometry[], src: THREE.BufferGeometry, px: number, py: number, pz: number, rx = 0) => {
    const g = mergePart(src);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
    if (rx !== 0) g.rotateX(rx);
    g.translate(px, py, pz);
    target.push(g);
  };

  // A 4-sided cylinder keeps smooth radial normals: they lean 45 deg at each arris, so the masonry
  // blend projected half the face along an axis parallel to it and smeared the stones. Flat faces.
  const shaftGeo = new THREE.CylinderGeometry(0.28, 0.37, spH, 4).toNonIndexed();
  shaftGeo.deleteAttribute('normal');
  shaftGeo.rotateY(Math.PI * 0.25);
  shaftGeo.scale(1.24, 1.0, 0.90);
  pushPierPart(pierStoneParts, shaftGeo, 0, spH * 0.5, 0);
  shaftGeo.dispose();

  const cap1Geo = new RoundedBoxGeometry(0.68, 0.13, 0.52, 1, 0.018);
  pushPierPart(pierStoneParts, cap1Geo, 0, spH - 0.11, 0);
  cap1Geo.dispose();

  const cap2Geo = new RoundedBoxGeometry(0.76, 0.105, 0.60, 1, 0.020);
  pushPierPart(pierStoneParts, cap2Geo, 0, spH - 0.025, 0);
  cap2Geo.dispose();

  const skewY = spH - 0.72;
  const skewCorbelGeo = new RoundedBoxGeometry(0.62, 0.20, 0.22, 1, 0.020);
  pushPierPart(pierStoneParts, skewCorbelGeo, 0, skewY, -0.25);
  skewCorbelGeo.dispose();

  const plinthGeo = new RoundedBoxGeometry(0.80, 0.30, 0.64, 1, 0.022);
  pushPierPart(pierStoneParts, plinthGeo, 0, 0.18, 0);
  plinthGeo.dispose();

  const trackPitch = Math.atan2(spFrame.tan.y, Math.hypot(spFrame.tan.x, spFrame.tan.z));
  const bedPlateGeo = new THREE.BoxGeometry(0.18, 0.028, 0.34);
  const shoePedestalGeo = new THREE.BoxGeometry(0.125, 0.088, 0.22);
  const solePlateGeo = new THREE.BoxGeometry(0.145, 0.024, 0.30);
  const archShoeGeo = new THREE.BoxGeometry(0.11, 0.11, 0.13);

  for (const side of [-1, 1]) {
    const bx = side * 0.175;
    pushPierPart(pierIronParts, bedPlateGeo, bx, spH + 0.036, 0);
    pushPierPart(pierIronParts, shoePedestalGeo, bx, spH + 0.076, 0);
    pushPierPart(pierIronParts, solePlateGeo, bx, spH + 0.102, 0, -trackPitch);
    pushPierPart(pierIronParts, archShoeGeo, bx, skewY + 0.05, -0.33, 0.55);
  }
  bedPlateGeo.dispose();
  shoePedestalGeo.dispose();
  solePlateGeo.dispose();
  archShoeGeo.dispose();

  const mergedPierStone = track(mergeIndexed(pierStoneParts, false)!);
  for (const g of pierStoneParts) g.dispose();
  const pierStoneMesh = new THREE.Mesh(mergedPierStone, pierStoneMat);
  pierStoneMesh.castShadow = true;
  pierStoneMesh.receiveShadow = true;

  const mergedPierIron = track(mergeIndexed(pierIronParts, false)!);
  for (const g of pierIronParts) g.dispose();
  const pierIronMesh = new THREE.Mesh(mergedPierIron, tiePlateIronMat);
  pierIronMesh.castShadow = true;
  pierIronMesh.receiveShadow = true;

  stonePierGroup.add(pierStoneMesh, pierIronMesh);
  group.add(stonePierGroup);

  // 5b. Tall Iron/Steel Lattice Trestle Towers along the High Viaduct, Outer-Left Horseshoe & High Back Ridge!
  //     Note: The pier hugging sculptedCragMountain's steep cliff shoulder at [4.25, 3.78, -2.35] uses a
  //     custom alpine cliff-anchored stone corbel & forged-iron cantilever bracket instead of a straight tower!
  const rightPierU = findClosestU(trackCurve, new THREE.Vector3(3.18, 3.56, -0.62));
  const cragCorbelU = findClosestU(trackCurve, new THREE.Vector3(4.25, 3.78, -2.35));
  const ironTowerTargets: Array<{ pt: [number, number, number]; wide?: boolean }> = [
    { pt: [ 3.18, 3.56, -0.62], wide: true },                 // Right riverbank hero viaduct pier!
    { pt: [ 2.15, 4.20, -4.42], wide: true },                 // Tall back-right lattice tower beside upper river!
    { pt: [-0.05, 4.34, -4.78], wide: true },                 // Tall back-center lattice tower!
    { pt: [-2.05, 4.06, -4.55], wide: true },                 // Tall back-left-center lattice tower!
    { pt: [-3.68, 3.52, -3.55] },                             // Back-left climbing lattice tower
    { pt: [-4.95, 2.94, -1.80] },                             // Inner-left forest clearing lattice tower
    { pt: [-5.95, 2.28, -3.15] },                             // Outer back-left perimeter tower
    { pt: [-7.45, 2.38, -0.60] },                             // Outer-left back tower
    { pt: [-7.80, 2.52,  1.95] },                             // Far-left horseshoe tower
    { pt: [-6.75, 2.66,  3.60] },                             // Outer-left lower curve tower
    { pt: [-5.15, 2.80,  4.50] },                             // Outer-left front tower (clears lower track!)
    { pt: [-2.18, 2.93,  4.00] },                             // Left of stone pier tower (clears under-crossing!)
  ];

  // Battered tower size at a track frame; the arch span reads it to spring from the tower face.
  const latticeTowerShape = (f: ReturnType<typeof sampleTrackFrame>, wide: boolean) => {
    const topY = f.pos.y - 0.174;
    const h = topY - (getTerrainHeight(f.pos.x, f.pos.z) - 0.24);
    const topHalfW = 0.24;
    const topHalfD = wide ? 0.20 : 0.16;
    const batter = Math.min(0.24, h * 0.065);
    return { topY, h, topHalfW, topHalfD, botHalfW: topHalfW + batter, botHalfD: topHalfD + batter * 0.7 };
  };

  const addLatticeTower = (
    curve: THREE.CatmullRomCurve3,
    u: number,
    outStruts: THREE.Matrix4[],
    opts: { wide?: boolean } = {}
  ) => {
    const f = sampleTrackFrame(curve, u);
    if (hasLowerTrackBeneath(f.pos.x, f.pos.z, f.pos.y, 0.85)) return;
    const { topY, h, topHalfW, topHalfD, botHalfW, botHalfD } = latticeTowerShape(f, !!opts.wide);
    if (h < 0.32) return;

    const corners = [
      [-1, -1],
      [ 1, -1],
      [ 1,  1],
      [-1,  1],
    ] as const;

    const makePt = (sx: number, sz: number, fracY: number) => {
      const hw = topHalfW + (botHalfW - topHalfW) * fracY;
      const hd = topHalfD + (botHalfD - topHalfD) * fracY;
      return new THREE.Vector3(
        f.pos.x + f.right.x * (sx * hw) + f.tan.x * (sz * hd),
        topY - h * fracY,
        f.pos.z + f.right.z * (sx * hw) + f.tan.z * (sz * hd)
      );
    };

    // 4 main battered corner posts
    for (const [sx, sz] of corners) {
      pushStrutMatrix(outStruts, makePt(sx, sz, 0), makePt(sx, sz, 1), 0.048, 0.048);
    }

    // Horizontal girts & X-bracing bays every ~0.58m
    const bays = Math.max(1, Math.round(h / 0.58));
    for (let b = 0; b <= bays; b++) {
      const fy = b / bays;
      const pts = corners.map(([sx, sz]) => makePt(sx, sz, fy));
      for (let c = 0; c < 4; c++) {
        pushStrutMatrix(outStruts, pts[c], pts[(c + 1) % 4], 0.030, 0.030);
      }
      if (b < bays) {
        const fyNext = (b + 1) / bays;
        const nextPts = corners.map(([sx, sz]) => makePt(sx, sz, fyNext));
        for (let c = 0; c < 4; c++) {
          const nc = (c + 1) % 4;
          pushStrutMatrix(outStruts, pts[c], nextPts[nc], 0.022, 0.022);
          pushStrutMatrix(outStruts, pts[nc], nextPts[c], 0.022, 0.022);
        }
      }
    }

    // Top cross-cap beam
    const capL = f.pos.clone().addScaledVector(f.right, -0.32).setY(topY + 0.01);
    const capR = f.pos.clone().addScaledVector(f.right,  0.32).setY(topY + 0.01);
    pushBeamMatrix(outStruts, capL, capR, 0.085, 0.14);

    // Small stone footing plinth seated into ground
    const footYaw = Math.atan2(f.tan.x, f.tan.z);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), footYaw);
    const footPos = new THREE.Vector3(f.pos.x, topY - h + 0.14, f.pos.z);
    footingMatrices.push(new THREE.Matrix4().compose(footPos, q, new THREE.Vector3(botHalfW * 2.3, 0.34, botHalfD * 2.3)));
  };

  for (const t of ironTowerTargets) {
    const u = findClosestU(trackCurve, new THREE.Vector3(...t.pt));
    addLatticeTower(trackCurve, u, ironStrutMatrices, { wide: t.wide });
  }

  // 5c. Custom Alpine Rock-Bolted Forged-Iron Cantilever Bracket Pier at [4.25, 3.78, -2.35]:
  //     Replaces the straight lattice tower (and bulky masonry blocks) with sleek forged-iron cantilever
  //     brackets & riveted cast-iron anchor shoes bolted directly onto sculptedCragMountain's rock shoulder!
  {
    const f = sampleTrackFrame(trackCurve, cragCorbelU);
    const topY = f.pos.y - 0.174;
    const xAxis = f.right.clone().setY(0).normalize(); // +X = river drop, -X = into mountain cliff shoulder
    const zAxis = f.tan.clone().setY(0).normalize();   // +Z = along track tangent
    const zNeg = zAxis.clone().negate();
    const yAxis = new THREE.Vector3(0, 1, 0);

    // Local-to-world point helper (lx = +river/-mountain, ly = offset from girder underside, lz = along track)
    const ptW = (lx: number, ly: number, lz: number) =>
      new THREE.Vector3(
        f.pos.x + xAxis.x * lx + zAxis.x * lz,
        topY + ly,
        f.pos.z + xAxis.z * lx + zAxis.z * lz
      );

    // Riveted cast-iron rock-anchor plates & girder bearing shoes bolted directly onto the natural crag rock!
    const bracketShoeParts: THREE.BufferGeometry[] = [];
    const pushShoePart = (
      src: THREE.BufferGeometry,
      lx: number,
      ly: number,
      lz: number,
      rz = 0
    ) => {
      const g = mergePart(src);
      if (!g.attributes.normal) g.computeVertexNormals();
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
      if (rz !== 0) g.rotateZ(rz);
      // makeBasis(xAxis, yAxis, zNeg) maps local +Z to -zAxis, so negate lz for exact placement
      g.translate(lx, ly, -lz);
      bracketShoeParts.push(g);
    };

    // Cast-iron track girder bearing saddles directly under both rails
    const girderShoe = new THREE.BoxGeometry(0.14, 0.055, 0.44);
    pushShoePart(girderShoe, -0.175, -0.020, 0);
    pushShoePart(girderShoe,  0.175, -0.020, 0);
    girderShoe.dispose();

    // Heavy cast-iron rock-bolted anchor plates seated 100% flush onto the upper rock shoulder & cliff face!
    const upperRockPlate = new THREE.BoxGeometry(0.14, 0.055, 0.42);
    pushShoePart(upperRockPlate, -0.15, -0.37, 0, -0.36);
    upperRockPlate.dispose();

    const lowerRockPlate = new THREE.BoxGeometry(0.10, 0.18, 0.42);
    pushShoePart(lowerRockPlate, 0.015, -0.76, 0, 0.18);
    lowerRockPlate.dispose();

    // Riveted rock-anchor bolt bosses on the outer cliff plate for close-up industrial authenticity
    const boltBoss = new THREE.BoxGeometry(0.030, 0.030, 0.030);
    for (const sz of [-0.15, 0.15]) {
      pushShoePart(boltBoss, 0.062, -0.72, sz, 0.18);
      pushShoePart(boltBoss, 0.054, -0.80, sz, 0.18);
    }
    boltBoss.dispose();

    const bracketGroup = new THREE.Group();
    bracketGroup.name = 'cragRockBracketShoes';
    bracketGroup.position.set(f.pos.x, topY, f.pos.z);
    bracketGroup.setRotationFromMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, zNeg));

    const mergedShoes = track(mergeIndexed(bracketShoeParts, false)!);
    for (const g of bracketShoeParts) g.dispose();
    const shoeMesh = new THREE.Mesh(mergedShoes, tiePlateIronMat);
    shoeMesh.castShadow = true;
    shoeMesh.receiveShadow = true;
    bracketGroup.add(shoeMesh);
    group.add(bracketGroup);

    // Twin Forged-Iron Rock-Anchored Cantilever Knee-Brace Brackets supporting the curved deck over the cliff!
    for (const sz of [-0.175, 0.175]) {
      // Heavy top cantilever cross-beam supporting both inner & outer track girders
      pushStrutMatrix(ironStrutMatrices, ptW(-0.24, -0.032, sz), ptW(0.28, -0.032, sz), 0.058, 0.068);
      // Short sturdy mountain-side steel leg anchored flush into the upper rock shoulder plate!
      pushStrutMatrix(ironStrutMatrices, ptW(-0.15, -0.38, sz), ptW(-0.175, -0.025, sz), 0.052, 0.052);
      // Primary diagonal compression knee-brace from cliff-face rock-anchor shoe up to outer river girder!
      pushStrutMatrix(ironStrutMatrices, ptW(0.02, -0.78, sz), ptW(0.24, -0.045, sz), 0.054, 0.054);
      // Mid-level horizontal compression strut bracing the knee-brace directly into the upper rock shoulder
      pushStrutMatrix(ironStrutMatrices, ptW(-0.15, -0.37, sz), ptW(0.14, -0.37, sz), 0.038, 0.038);
      // Secondary diagonal web strut bracing the outer tip against vertical shear
      pushStrutMatrix(ironStrutMatrices, ptW(-0.14, -0.37, sz), ptW(0.23, -0.045, sz), 0.030, 0.030);
      // Short outer bearing hanger post right under the river-side girder flange
      pushStrutMatrix(ironStrutMatrices, ptW(0.18, -0.22, sz), ptW(0.18, -0.020, sz), 0.038, 0.038);
    }
    // Lateral wind-bracing ties & X-bracing uniting front & rear rock-anchored steel brackets into a rigid 3D truss!
    pushStrutMatrix(ironStrutMatrices, ptW(-0.16, -0.37, -0.175), ptW(-0.16, -0.37, 0.175), 0.036, 0.036);
    pushStrutMatrix(ironStrutMatrices, ptW(0.24, -0.045, -0.175), ptW(0.24, -0.045, 0.175), 0.042, 0.050);
    pushStrutMatrix(ironStrutMatrices, ptW(0.14, -0.37, -0.175), ptW(0.14, -0.37, 0.175), 0.032, 0.032);
    pushStrutMatrix(ironStrutMatrices, ptW(0.02, -0.78, -0.175), ptW(0.02, -0.78, 0.175), 0.036, 0.036);
    pushStrutMatrix(ironStrutMatrices, ptW(0.14, -0.37, -0.175), ptW(0.24, -0.045, 0.175), 0.022, 0.022);
    pushStrutMatrix(ironStrutMatrices, ptW(0.14, -0.37,  0.175), ptW(0.24, -0.045, -0.175), 0.022, 0.022);
    pushStrutMatrix(ironStrutMatrices, ptW(0.02, -0.78, -0.175), ptW(0.14, -0.37, 0.175), 0.022, 0.022);
    pushStrutMatrix(ironStrutMatrices, ptW(0.02, -0.78,  0.175), ptW(0.14, -0.37, -0.175), 0.022, 0.022);
  }

  // Physically Accurate 3D Braced Twin-Rib Iron Arch Viaduct Span (sampled along ACTUAL trackCurve!)
  // Springs squarely from the right pier's iron springers to the left stone pier's skewback cast-iron shoes,
  // with deep structural arch ribs, exact overhead spandrel columns, haunch X-bracing & lateral wind ties!
  {
    const spanU = stonePierU >= rightPierU ? (stonePierU - rightPierU) : (1.0 - rightPierU + stonePierU);
    // The ribs spring from the right tower's river face. The tower is battered, so its face sits
    // further out at the spring height than at the top; a fixed 0.30 inset left the ribs hanging
    // short of it. A springer beam spans the face from leg to leg, and the ribs bear on it.
    const springDrop = 0.94;
    const rightFr = sampleTrackFrame(trackCurve, rightPierU);
    const rt = latticeTowerShape(rightFr, true);
    const springFrac = Math.min(1, (rightFr.pos.y - springDrop - rt.topY) / -rt.h);
    const springHalfD = rt.topHalfD + (rt.botHalfD - rt.topHalfD) * springFrac;
    const springHalfW = rt.topHalfW + (rt.botHalfW - rt.topHalfW) * springFrac;
    const springY = rightFr.pos.y - springDrop;
    const springerEnd = (sx: number) => rightFr.pos.clone()
      .addScaledVector(rightFr.right, sx * springHalfW)
      .addScaledVector(rightFr.tan, springHalfD)
      .setY(springY);
    pushStrutMatrix(ironStrutMatrices, springerEnd(-1), springerEnd(1), 0.064, 0.072);
    const uStart = (rightPierU + springHalfD / trackLength) % 1;
    const uEnd = (stonePierU - 0.32 / trackLength + 1) % 1;
    const netSpanU = uEnd >= uStart ? (uEnd - uStart) : (1.0 - uStart + uEnd);
    const segs = 14;
    const leftArchPts: THREE.Vector3[] = [];
    const rightArchPts: THREE.Vector3[] = [];
    const leftDeckPts: THREE.Vector3[] = [];
    const rightDeckPts: THREE.Vector3[] = [];

    for (let i = 0; i <= segs; i++) {
      const f = i / segs;
      const u = (uStart + f * netSpanU) % 1;
      const fr = sampleTrackFrame(trackCurve, u);
      // Smooth parabolic arch profile: -0.94m at pier skewbacks -> -0.22m at midspan crown (just beneath girders!)
      const archRise = 4 * f * (1 - f);
      const dropBelowTrack = springDrop - archRise * 0.72;
      const deckY = fr.pos.y - 0.172;
      const archY = fr.pos.y - dropBelowTrack;

      const lDeck = fr.pos.clone().addScaledVector(fr.right, -0.175).setY(deckY);
      const rDeck = fr.pos.clone().addScaledVector(fr.right,  0.175).setY(deckY);
      const lArch = fr.pos.clone().addScaledVector(fr.right, -0.175).setY(archY);
      const rArch = fr.pos.clone().addScaledVector(fr.right,  0.175).setY(archY);
      leftDeckPts.push(lDeck);
      rightDeckPts.push(rDeck);
      leftArchPts.push(lArch);
      rightArchPts.push(rArch);
    }
    void spanU;

    for (let i = 0; i < segs; i++) {
      // Substantial deep twin curved arch-rib chords (upper + inner depth chord for real cast-iron profile!)
      pushStrutMatrix(ironStrutMatrices, leftArchPts[i], leftArchPts[i + 1], 0.056, 0.072);
      pushStrutMatrix(ironStrutMatrices, rightArchPts[i], rightArchPts[i + 1], 0.056, 0.072);

      // Vertical spandrel columns connecting arch ribs cleanly up to the exact underside of the curved deck girders!
      if (i > 0 && i < segs) {
        const colH = leftDeckPts[i].y - leftArchPts[i].y;
        if (colH > 0.08) {
          pushStrutMatrix(ironStrutMatrices, leftArchPts[i], leftDeckPts[i], 0.036, 0.036);
          pushStrutMatrix(ironStrutMatrices, rightArchPts[i], rightDeckPts[i], 0.036, 0.036);
        }
        // Transverse lateral wind-bracing strut tying left & right arch ribs together into a rigid 3D steel bridge!
        pushStrutMatrix(ironStrutMatrices, leftArchPts[i], rightArchPts[i], 0.032, 0.032);
      }

      // Diagonal spandrel X-bracing inside taller haunch bays near both piers!
      const avgH = ((leftDeckPts[i].y - leftArchPts[i].y) + (leftDeckPts[i + 1].y - leftArchPts[i + 1].y)) * 0.5;
      if (avgH > 0.24 && i > 0 && i < segs - 1) {
        pushStrutMatrix(ironStrutMatrices, leftArchPts[i], leftDeckPts[i + 1], 0.020, 0.020);
        pushStrutMatrix(ironStrutMatrices, leftDeckPts[i], leftArchPts[i + 1], 0.020, 0.020);
        pushStrutMatrix(ironStrutMatrices, rightArchPts[i], rightDeckPts[i + 1], 0.020, 0.020);
        pushStrutMatrix(ironStrutMatrices, rightDeckPts[i], rightArchPts[i + 1], 0.020, 0.020);
      }
    }
  }

  // 5c. Weathered Timber X-Braced Trestle Bents along the lower/mid sections of the unified loop!
  //     Covers: back forest behind waterfall, far-right rocky cove, foreground X-braced wooden river bridge,
  //     under-crossing, front-left pines, and lower inner-left climb — automatically skipping the tunnel bore,
  //     high iron viaduct spans, and any lower-track overlap!
  const timberBentCount = 86;
  const riverBentFrames: Array<{ topL: THREE.Vector3; topR: THREE.Vector3; botL: THREE.Vector3; botR: THREE.Vector3; isRiver: boolean }> = [];

  // Arc-length boundaries of the high iron-viaduct sections (where iron lattice towers & stone pier carry the rails)
  const backPerimeterStartU = findClosestU(trackCurve, new THREE.Vector3(-4.60, 2.24, -4.40));
  const innerClimbIronStartU = findClosestU(trackCurve, new THREE.Vector3(-5.25, 2.74, -1.20));

  for (let i = 0; i < timberBentCount; i++) {
    const uw = i / timberBentCount;
    // Skip high viaduct + outer-left horseshoe (u < backPerimeterStartU) and high back ridge (u > innerClimbIronStartU)
    if (uw < backPerimeterStartU || uw > innerClimbIronStartU) continue;
    // Skip trestle posts inside the mountain tunnel bore and immediately inside either stone portal abutment!
    if (isInsideTunnelU(uw) || isInsideTunnelU(uw + 0.015) || isInsideTunnelU(uw - 0.015)) continue;

    const f = sampleTrackFrame(trackCurve, uw);
    if (hasLowerTrackBeneath(f.pos.x, f.pos.z, f.pos.y, 0.80)) continue;

    const topY = f.pos.y - 0.174;
    const terrainY = getTerrainHeight(f.pos.x, f.pos.z);
    const riv = getRiverSample(f.pos.x, f.pos.z);
    const inRiver = riv.dist < riv.halfWidth * 1.18 && f.pos.z > 2.5;
    const gY = (inRiver ? Math.min(terrainY, riv.waterY - 0.35) : terrainY) - 0.18;
    const h = topY - gY;
    if (h < 0.22) continue;

    const topHW = 0.25;
    const batter = Math.min(0.20, h * 0.11);
    const botHW = topHW + batter;

    const topL = f.pos.clone().addScaledVector(f.right, -topHW).setY(topY);
    const topR = f.pos.clone().addScaledVector(f.right,  topHW).setY(topY);
    const botL = f.pos.clone().addScaledVector(f.right, -botHW).setY(gY);
    const botR = f.pos.clone().addScaledVector(f.right,  botHW).setY(gY);

    // Outer battered timber posts
    pushStrutMatrix(timberStrutMatrices, topL, botL, 0.056, 0.056);
    pushStrutMatrix(timberStrutMatrices, topR, botR, 0.056, 0.056);

    // Inner plumb posts on taller / river bents
    if (h > 0.72) {
      const inL0 = f.pos.clone().addScaledVector(f.right, -0.10).setY(topY);
      const inL1 = f.pos.clone().addScaledVector(f.right, -0.10).setY(gY);
      const inR0 = f.pos.clone().addScaledVector(f.right,  0.10).setY(topY);
      const inR1 = f.pos.clone().addScaledVector(f.right,  0.10).setY(gY);
      pushStrutMatrix(timberStrutMatrices, inL0, inL1, 0.044, 0.044);
      pushStrutMatrix(timberStrutMatrices, inR0, inR1, 0.044, 0.044);
    }

    // Transverse heavy timber cap beam
    const capL = f.pos.clone().addScaledVector(f.right, -0.34).setY(topY + 0.01);
    const capR = f.pos.clone().addScaledVector(f.right,  0.34).setY(topY + 0.01);
    pushStrutMatrix(timberStrutMatrices, capL, capR, 0.078, 0.092);

    // Transverse X-bracing across the bent
    if (h > 0.45) {
      const midFrac = 0.84;
      const braceBotL = topL.clone().lerp(botL, midFrac);
      const braceBotR = topR.clone().lerp(botR, midFrac);
      pushStrutMatrix(timberStrutMatrices, topL, braceBotR, 0.036, 0.030);
      pushStrutMatrix(timberStrutMatrices, topR, braceBotL, 0.036, 0.030);
      // Mid horizontal ledger tie
      const midL = topL.clone().lerp(botL, 0.50);
      const midR = topR.clone().lerp(botR, 0.50);
      pushStrutMatrix(timberStrutMatrices, midL, midR, 0.038, 0.038);
    }

    // Track bents along the visible foreground river & far-right curve for longitudinal X-braces!
    const isVisibleSpan = (f.pos.z > 3.6 && f.pos.x > -3.5 && f.pos.x < 4.5) || (f.pos.x > 6.4 && f.pos.z > -0.2);
    riverBentFrames.push({ topL, topR, botL, botR, isRiver: isVisibleSpan });
  }

  // Add longitudinal diagonal X-braces between adjacent foreground river trestle bents (matches front_trestle.png!)
  for (let i = 0; i < riverBentFrames.length - 1; i++) {
    const a = riverBentFrames[i];
    const b = riverBentFrames[i + 1];
    if (!a.isRiver || !b.isRiver) continue;
    if (a.topL.distanceTo(b.topL) > 1.35) continue;
    const aMidL = a.topL.clone().lerp(a.botL, 0.68);
    const bMidL = b.topL.clone().lerp(b.botL, 0.68);
    const aMidR = a.topR.clone().lerp(a.botR, 0.68);
    const bMidR = b.topR.clone().lerp(b.botR, 0.68);
    pushStrutMatrix(timberStrutMatrices, a.topL, bMidL, 0.034, 0.030);
    pushStrutMatrix(timberStrutMatrices, b.topL, aMidL, 0.034, 0.030);
    pushStrutMatrix(timberStrutMatrices, a.topR, bMidR, 0.034, 0.030);
    pushStrutMatrix(timberStrutMatrices, b.topR, aMidR, 0.034, 0.030);
    pushStrutMatrix(timberStrutMatrices, aMidL, bMidL, 0.036, 0.036);
    pushStrutMatrix(timberStrutMatrices, aMidR, bMidR, 0.036, 0.036);
  }

  // Emit batched InstancedMeshes for all iron lattice struts, timber trestles, and stone footings!
  const unitBoxGeo = track(new THREE.BoxGeometry(1, 1, 1));

  const ironInst = new THREE.InstancedMesh(unitBoxGeo, ironLatticeMat, ironStrutMatrices.length);
  ironInst.name = 'railwayIronLatticeTowers';
  ironInst.castShadow = true;
  ironInst.receiveShadow = true;
  ironStrutMatrices.forEach((m, i) => ironInst.setMatrixAt(i, m));
  ironInst.instanceMatrix.needsUpdate = true;
  group.add(ironInst);

  const timberInst = new THREE.InstancedMesh(unitBoxGeo, timberTrestleMat, timberStrutMatrices.length);
  timberInst.name = 'railwayTimberTrestles';
  timberInst.castShadow = true;
  timberInst.receiveShadow = true;
  timberStrutMatrices.forEach((m, i) => timberInst.setMatrixAt(i, m));
  timberInst.instanceMatrix.needsUpdate = true;
  group.add(timberInst);

  if (footingMatrices.length > 0) {
    const footInst = new THREE.InstancedMesh(unitBoxGeo, pierStoneMat, footingMatrices.length);
    footInst.name = 'railwayPierFootings';
    footInst.castShadow = true;
    footInst.receiveShadow = true;
    footingMatrices.forEach((m, i) => footInst.setMatrixAt(i, m));
    footInst.instanceMatrix.needsUpdate = true;
    group.add(footInst);
  }

  // 5d. Deck along the loop, from the same rules that placed the structures: the rails stand on a
  // bridge where the deck is clearly above the ground or water, iron on the viaduct sections the
  // timber bents skip, timber elsewhere.
  const DECK_BINS = 1024;
  const deckTable = new Uint8Array(DECK_BINS);
  const deckP = new THREE.Vector3();
  for (let i = 0; i < DECK_BINS; i++) {
    const u = (i + 0.5) / DECK_BINS;
    if (isInsideTunnelU(u)) {
      deckTable[i] = TRACK_DECK.tunnel;
      continue;
    }
    trackCurve.getPointAt(u, deckP);
    const riv = getRiverSample(deckP.x, deckP.z);
    const terrainY = getTerrainHeight(deckP.x, deckP.z);
    const groundY = riv.dist < riv.halfWidth ? Math.min(terrainY, riv.waterY) : terrainY;
    if (deckP.y - groundY < 0.45) deckTable[i] = TRACK_DECK.ground;
    else deckTable[i] = u < backPerimeterStartU || u > innerClimbIronStartU ? TRACK_DECK.iron : TRACK_DECK.timber;
  }
  const deckAtU = (u: number): TrackDeck =>
    deckTable[Math.min(DECK_BINS - 1, Math.floor((((u % 1) + 1) % 1) * DECK_BINS))] as TrackDeck;

  yield;

  const { signalLampMat, towerCabinGlassMat } = yield* buildRailwayProps({ group, textures, track, trackCurve, unitBoxGeo, timberTrestleMat, pierStoneMat });

  return {
    group,
    trackCurve,
    trackLength,
    upperCurve: trackCurve,
    upperLength: trackLength,
    heroLocomotiveU,
    tunnelFrontPortal,
    tunnelRearPortal,
    tunnelSamples,
    getTunnelBoreDist,
    isInsideTunnelU,
    deckAtU,
    setNight: (nightE: number) => {
      signalLampMat.emissiveIntensity = 0.42 + nightE * 3.4;
      towerCabinGlassMat.emissiveIntensity = 0.10 + nightE * 1.65;
    },
  };
}

if (import.meta.hot) {
  // Dev (docs/plan.md 13b): a save to this file rebuilds the track in the running page
  // (dev/hotSection.ts; architecture.ts says how). What other modules took from this one at load
  // cannot follow: the sculpt worker's tunnel frames, vegetation's clearance, the mountain, the
  // train and the sound (the curve, the constants, the code that derives them). A change to any of
  // that reloads the page, found by comparing them, as text, with the new module's.
  const loadReads = JSON.stringify([
    MASTER_TRACK_PTS,
    TRACK_GAUGE,
    TRACK_DECK,
    RAIL_TOP_OFFSET,
    MOUNTAIN_CENTER,
    [ensureTrackCurve, isNearTrainTrack2D, isInsideTrainMountain2D, sampleTrackFrame, findClosestU, buildTunnelFrames, masterTunnelFrames].map(String),
  ]);
  const hot = import.meta.hot;
  // hot.data outlives the module: the new module writes its reads here before Vite calls the old one's accept.
  hot.data.loadReads = loadReads;
  // Written out in full: Vite finds a module that accepts itself by this text.
  import.meta.hot.accept((next) => {
    const same = hot.data.loadReads === loadReads;
    void import('../dev/hotSection').then((s) => s.updateSection('trainTrack', next, same, (why) => hot.invalidate(why)));
  });
}
