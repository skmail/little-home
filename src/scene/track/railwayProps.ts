// Storytelling railway props: semaphore signal, timber interlocking watchtowers, and front-right fence.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { getTerrainHeight } from '../terrain';
import { mulberry32 } from '../noise';
import type { ProceduralTextureSet } from '../textures';
import { mergeIndexed, mergePart } from '../mergeParts';
import { lambertMaterial, standardMaterial, tinted, watchTints, type Tinted } from '../../look/material';
import { findClosestU } from './trackCurve';
import { pushStrutMatrix } from './trackMaterials';

export interface RailwayPropsCtx {
  group: THREE.Group;
  textures: ProceduralTextureSet;
  track: <T extends { dispose: () => void }>(obj: T) => T;
  trackCurve: THREE.CatmullRomCurve3;
  unitBoxGeo: THREE.BoxGeometry;
  timberTrestleMat: THREE.Material;
  pierStoneMat: THREE.Material;
}

export function* buildRailwayProps(ctx: RailwayPropsCtx): Generator<
  void,
  { signalLampMat: THREE.MeshStandardMaterial; towerCabinGlassMat: THREE.MeshStandardMaterial },
  void
> {
  const { group, textures, track, trackCurve, unitBoxGeo, timberTrestleMat, pierStoneMat } = ctx;
  // =========================================================================
  // 6. STORYTELLING RAILWAY PROPS (Detailed Semaphore Signal & Timber Interlocking Watchtowers!)
  // =========================================================================
  const propsGroup = new THREE.Group();
  propsGroup.name = 'railwayProps';

  const signalLampMat = track(new THREE.MeshStandardMaterial({
    color: 0xffd796,
    emissive: new THREE.Color(0xffaa38),
    emissiveIntensity: 0.42,
    roughness: 0.20,
  }));

  const towerCabinGlassMat = track(new THREE.MeshStandardMaterial({
    color: 0x263238,
    emissive: new THREE.Color(0xffb454),
    emissiveIntensity: 0.10,
    roughness: 0.14,
    metalness: 0.34,
    transparent: true,
    opacity: 0.50,
    envMapIntensity: 1.35,
  }));

  const towerShingleMat = track(lambertMaterial('signalTower.shingle', { map: textures.roofColor, bumpMap: textures.roofBump }));

  // Tag materials (keys into propMatRedirects, never drawn): each is a tint use of a shared batch.
  const towerTimberMat = track(new THREE.MeshBasicMaterial());
  const towerPaintMat = track(new THREE.MeshBasicMaterial());
  const towerTrimMat = track(new THREE.MeshBasicMaterial());
  const towerIronMat = track(new THREE.MeshBasicMaterial());
  const towerBrassMat = track(new THREE.MeshBasicMaterial());
  const towerLeverRedMat = track(new THREE.MeshBasicMaterial());

  // Consolidate railway prop matte/wood/metal materials via vertex colors inside sharedPropsBatch (-8 draw calls!)
  const propBatches = {
    'trackProps.wood': track(lambertMaterial('trackProps.wood', { map: textures.woodColor })),
    'trackProps.metal': track(standardMaterial('trackProps.metal')),
    'trackProps.matte': track(lambertMaterial('trackProps.matte')),
  };
  const propMatRedirects = new Map<THREE.Material, Tinted>([
    [towerTimberMat,   tinted('signalTower.timber', propBatches)],
    [towerPaintMat,    tinted('signalTower.cabin', propBatches)],
    [towerTrimMat,     tinted('signalTower.trim', propBatches)],
    [towerIronMat,     tinted('signalTower.iron', propBatches)],
    [towerBrassMat,    tinted('signalTower.brass', propBatches)],
    [towerLeverRedMat, tinted('signalTower.lever', propBatches)],
  ]);

  // Helper: shared world-space per-material geometry batcher across semaphore, all 3 watchtowers & hay bales
  const createPropBatcher = () => {
    const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
    const frameMat = new THREE.Matrix4();
    let hasFrame = false;
    const setFrame = (pos: [number, number, number] | null, yaw = 0) => {
      if (!pos) {
        hasFrame = false;
        frameMat.identity();
      } else {
        hasFrame = true;
        frameMat.compose(
          new THREE.Vector3(...pos),
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw),
          new THREE.Vector3(1, 1, 1)
        );
      }
    };
    const stampColor = (g: THREE.BufferGeometry, c: THREE.Color) => {
      const cnt = g.attributes.position.count;
      const arr = new Float32Array(cnt * 3);
      for (let i = 0; i < cnt; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    };
    const add = (
      src: THREE.BufferGeometry,
      mat: THREE.Material,
      pos: [number, number, number] = [0, 0, 0],
      rot: [number, number, number] = [0, 0, 0],
      scale: [number, number, number] = [1, 1, 1]
    ) => {
      const redir = propMatRedirects.get(mat);
      const targetMat = redir ? redir.target : mat;
      const g = mergePart(src);
      if (!g.attributes.normal) g.computeVertexNormals();
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      for (const k of Object.keys(g.attributes)) {
        if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
      }
      if (redir) stampColor(g, redir.color);
      if (import.meta.hot && redir) g.userData.tint = redir.use;
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(...pos),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)),
        new THREE.Vector3(...scale)
      );
      if (hasFrame) m.premultiply(frameMat);
      g.applyMatrix4(m);
      let list = buckets.get(targetMat);
      if (!list) { list = []; buckets.set(targetMat, list); }
      list.push(g);
    };
    const addSegment = (
      src: THREE.BufferGeometry,
      mat: THREE.Material,
      a: THREE.Vector3,
      b: THREE.Vector3,
      thickX: number,
      thickZ: number
    ) => {
      const dir = b.clone().sub(a);
      const len = dir.length();
      if (len < 1e-4) return;
      const mid = a.clone().add(b).multiplyScalar(0.5);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.divideScalar(len));
      const redir = propMatRedirects.get(mat);
      const targetMat = redir ? redir.target : mat;
      const g = mergePart(src);
      if (!g.attributes.normal) g.computeVertexNormals();
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      for (const k of Object.keys(g.attributes)) {
        if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
      }
      if (redir) stampColor(g, redir.color);
      if (import.meta.hot && redir) g.userData.tint = redir.use;
      const m = new THREE.Matrix4().compose(mid, q, new THREE.Vector3(thickX, len, thickZ));
      if (hasFrame) m.premultiply(frameMat);
      g.applyMatrix4(m);
      let list = buckets.get(targetMat);
      if (!list) { list = []; buckets.set(targetMat, list); }
      list.push(g);
    };
    const flush = (parent: THREE.Object3D) => {
      for (const [mat, geos] of buckets.entries()) {
        if (!geos.length) continue;
        const merged = mergeIndexed(geos, false);
        if (import.meta.hot && merged) watchTints(merged, geos);
        for (const g of geos) g.dispose();
        if (!merged) continue;
        track(merged);
        const mesh = new THREE.Mesh(merged, mat);
        mesh.castShadow = !(mat as THREE.Material).transparent;
        mesh.receiveShadow = true;
        parent.add(mesh);
      }
      buckets.clear();
    };
    return { setFrame, add, addSegment, flush };
  };

  const sharedPropsBatch = createPropBatcher();
  const softPropBox = track(new RoundedBoxGeometry(1, 1, 1, 1, 0.12));
  const propCyl = track(new THREE.CylinderGeometry(1, 1, 1, 8));
  const propSphere = track(new THREE.SphereGeometry(1, 8, 6));

  // 6a. Detailed Vintage Semaphore Railway Signal Post (placed trackside on Leg 5 right next to the left signal watchtower,
  //     facing the oncoming train climbing from the under-crossing with clean train clearance!)
  {
    const semU = findClosestU(trackCurve, new THREE.Vector3(-5.68, 2.08, 1.42));
    const semPt = trackCurve.getPointAt(semU);
    const semTan = trackCurve.getTangentAt(semU).setY(0).normalize();
    // Right-hand side of the track in train travel direction (local +Z faces oncoming train -semTan, +X extends away from rails!)
    const semRightX = -semTan.z;
    const semRightZ = semTan.x;
    const semLatOffset = 0.66;
    const sx = semPt.x + semRightX * semLatOffset;
    const sz = semPt.z + semRightZ * semLatOffset;
    const sy = getTerrainHeight(sx, sz) - 0.04;
    const semYaw = Math.atan2(-semTan.x, -semTan.z);
    sharedPropsBatch.setFrame([sx, sy, sz], semYaw);
    const sb = sharedPropsBatch;

    const whiteMat = track(new THREE.MeshStandardMaterial({ color: 0xddd6c4, roughness: 0.72 }));
    const emeraldGlassMat = track(new THREE.MeshStandardMaterial({
      color: 0x268854,
      emissive: new THREE.Color(0x28c86a),
      emissiveIntensity: 0.35,
      roughness: 0.20,
    }));

    // Grounded stone base plinth + cast-iron base collar + pull-rod crank box
    sb.add(softPropBox, pierStoneMat, [0, 0.04, 0], [0, 0, 0], [0.22, 0.22, 0.22]);
    sb.add(propCyl, towerIronMat, [0, 0.18, 0], [0, 0, 0], [0.055, 0.12, 0.055]);
    sb.add(softPropBox, towerIronMat, [0.06, 0.22, 0], [0, 0, 0], [0.08, 0.10, 0.06]);

    // Tapered mast + finial spire + painted bands
    const mastGeo = new THREE.CylinderGeometry(0.022, 0.036, 1.88, 10);
    sb.add(mastGeo, towerIronMat, [0, 0.98, 0]);
    mastGeo.dispose();
    const finGeo = new THREE.ConeGeometry(0.026, 0.11, 8);
    sb.add(finGeo, towerBrassMat, [0, 1.97, 0]);
    finGeo.dispose();
    for (let k = 0; k < 3; k++) {
      sb.add(propCyl, whiteMat, [0, 1.12 + k * 0.24, 0], [0, 0, 0], [0.027, 0.13, 0.027]);
    }

    // Iron maintenance climbing ladder on rear of mast + service platform!
    for (const lx of [-0.036, 0.036]) {
      sb.add(propCyl, towerIronMat, [lx, 0.88, -0.048], [0, 0, 0], [0.005, 1.62, 0.005]);
    }
    for (let r = 0; r < 11; r++) {
      sb.add(propCyl, towerIronMat, [0, 0.18 + r * 0.145, -0.048], [0, 0, Math.PI * 0.5], [0.004, 0.072, 0.004]);
    }
    sb.add(softPropBox, towerIronMat, [0, 1.56, -0.055], [0, 0, 0], [0.16, 0.016, 0.12]);
    // Wire pull-rod running up to blade pivot
    sb.add(propCyl, towerIronMat, [0.045, 0.96, 0], [0, 0, 0], [0.004, 1.48, 0.004]);

    // Angled beveled semaphore blade + white band + cast spectacle counterweight with colored lenses!
    sb.add(softPropBox, towerLeverRedMat, [0.19, 1.74, 0.016], [0, 0, 0.34], [0.40, 0.082, 0.018]);
    sb.add(softPropBox, whiteMat, [0.29, 1.775, 0.017], [0, 0, 0.34], [0.052, 0.084, 0.021]);
    // Spectacle counterbalance casting + red & green signal roundels
    sb.add(softPropBox, towerIronMat, [-0.04, 1.68, 0.018], [0, 0, 0.34], [0.14, 0.13, 0.018]);
    sb.add(propCyl, towerLeverRedMat, [-0.05, 1.71, 0.022], [Math.PI * 0.5, 0, 0], [0.024, 0.020, 0.024]);
    sb.add(propCyl, emeraldGlassMat, [-0.06, 1.64, 0.022], [Math.PI * 0.5, 0, 0], [0.024, 0.020, 0.024]);
    // Signal lantern box with conical vent cap!
    sb.add(softPropBox, towerIronMat, [0.01, 1.68, -0.032], [0, 0, 0], [0.075, 0.095, 0.075]);
    sb.add(propSphere, signalLampMat, [0.01, 1.68, 0.008], [0, 0, 0], [0.028, 0.028, 0.022]);
    const capGeo = new THREE.ConeGeometry(0.054, 0.045, 8);
    sb.add(capGeo, towerIronMat, [0.01, 1.75, -0.032]);
    capGeo.dispose();
  }

  // 6b. Museum-Grade 19th-Century Timber Railway Signal / Interlocking Watchtowers!
  //     Grounded fieldstone plinths, heavy chamfered timber trestle with double X-bracing & bolted iron gussets,
  //     climbing ladder, cantilevered planked balcony with balustrade, hollow mullioned-window signal cabin
  //     with interior switch levers & glowing brass oil lantern, and layered shingle hip roof with rafters & stove pipe!
  const addSignalTower = (tx: number, tz: number, totalH: number, baseW: number, yaw: number) => {
    const ty = getTerrainHeight(tx, tz);
    sharedPropsBatch.setFrame([tx, ty, tz], yaw);
    const tb = sharedPropsBatch;

    const deckY = totalH * 0.72;
    const cabinH = Math.max(0.32, totalH * 0.34);
    const cabinW = baseW * 0.94;
    const hwTop = baseW * 0.48;
    const hwBot = baseW * 0.58;
    const c = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const;

    // 1. Grounded fieldstone foundation piers & cast-iron post-shoe base plates!
    for (const [sx, sz] of c) {
      const fx = sx * hwBot;
      const fz = sz * hwBot;
      tb.add(softPropBox, pierStoneMat, [fx, -0.06, fz], [0, 0, 0], [0.12, 0.28, 0.12]);
      tb.add(softPropBox, towerIronMat, [fx, 0.09, fz], [0, 0, 0], [0.088, 0.036, 0.088]);
    }

    // 2. Battered chamfered heavy timber corner posts + full double X-bracing + iron bolted gusset plates!
    for (const [sx, sz] of c) {
      tb.addSegment(
        softPropBox,
        towerTimberMat,
        new THREE.Vector3(sx * hwBot, 0.08, sz * hwBot),
        new THREE.Vector3(sx * hwTop, deckY, sz * hwTop),
        0.048,
        0.048
      );
    }

    const bays = Math.max(1, Math.round(deckY / 0.44));
    for (let b = 0; b < bays; b++) {
      const f0 = b / bays;
      const f1 = (b + 1) / bays;
      const y0 = 0.08 + (deckY - 0.08) * f0;
      const y1 = 0.08 + (deckY - 0.08) * f1;
      const w0 = hwBot + (hwTop - hwBot) * f0;
      const w1 = hwBot + (hwTop - hwBot) * f1;

      for (let k = 0; k < 4; k++) {
        const [ax, az] = c[k];
        const [bx, bz] = c[(k + 1) % 4];
        const pA0 = new THREE.Vector3(ax * w0, y0, az * w0);
        const pB0 = new THREE.Vector3(bx * w0, y0, bz * w0);
        const pA1 = new THREE.Vector3(ax * w1, y1, az * w1);
        const pB1 = new THREE.Vector3(bx * w1, y1, bz * w1);

        // Horizontal ledger girt at top of bay + bottom tie on ground bay
        tb.addSegment(softPropBox, towerTimberMat, pA1, pB1, 0.034, 0.034);
        if (b === 0) tb.addSegment(softPropBox, towerTimberMat, pA0, pB0, 0.032, 0.032);

        // FULL DOUBLE X-BRACING on all 4 faces!
        tb.addSegment(softPropBox, towerTrimMat, pA0, pB1, 0.022, 0.020);
        tb.addSegment(softPropBox, towerTrimMat, pB0, pA1, 0.022, 0.020);

        // Cast-iron bolted center X-cross tie plate & corner gusset brackets!
        const xMid = pA0.clone().add(pB1).multiplyScalar(0.5);
        tb.add(softPropBox, towerIronMat, [xMid.x, xMid.y, xMid.z], [0, 0, 0], [0.036, 0.036, 0.036]);
        tb.add(softPropBox, towerIronMat, [pA1.x, pA1.y, pA1.z], [0, 0, 0], [0.062, 0.044, 0.062]);
      }
    }

    // 3. Cantilevered Planked Observation Gallery Deck + Knee-Braces + Balustrade Railing!
    const deckW = cabinW + 0.24;
    const deckHW = deckW * 0.5;
    // Supporting floor joists & diagonal timber knee-braces under the cantilevered balcony!
    for (const side of [-1, 1]) {
      tb.add(softPropBox, towerTrimMat, [side * hwTop, deckY - 0.015, 0], [0, 0, 0], [0.042, 0.046, deckW + 0.02]);
      tb.add(softPropBox, towerTrimMat, [0, deckY - 0.015, side * hwTop], [0, 0, 0], [deckW + 0.02, 0.046, 0.042]);
    }
    for (const [sx, sz] of c) {
      tb.addSegment(
        softPropBox,
        towerTrimMat,
        new THREE.Vector3(sx * hwTop, deckY - 0.16, sz * hwTop),
        new THREE.Vector3(sx * deckHW * 0.92, deckY - 0.01, sz * deckHW * 0.92),
        0.028,
        0.028
      );
    }
    // Individual planked wooden balcony deck boards!
    const plankN = 7;
    const plankW = deckW / plankN;
    for (let p = 0; p < plankN; p++) {
      const px = -deckHW + (p + 0.5) * plankW;
      tb.add(softPropBox, towerTimberMat, [px, deckY + 0.018, 0], [0, 0, 0], [plankW - 0.008, 0.022, deckW]);
    }

    // Perimeter wooden safety balustrade (corner newel posts + top/mid rails + balusters, leaving front-right ladder opening!)
    const railH = 0.175;
    for (const [sx, sz] of c) {
      tb.add(softPropBox, towerTrimMat, [sx * (deckHW - 0.02), deckY + railH * 0.5 + 0.02, sz * (deckHW - 0.02)], [0, 0, 0], [0.032, railH + 0.02, 0.032]);
      tb.add(softPropBox, towerTimberMat, [sx * (deckHW - 0.02), deckY + railH + 0.038, sz * (deckHW - 0.02)], [0, 0, 0], [0.042, 0.016, 0.042]);
    }
    const rOff = deckHW - 0.02;
    for (let sideIdx = 0; sideIdx < 4; sideIdx++) {
      const [ax, az] = c[sideIdx];
      const [bx, bz] = c[(sideIdx + 1) % 4];
      const pA = new THREE.Vector3(ax * rOff, deckY + railH + 0.02, az * rOff);
      const pB = new THREE.Vector3(bx * rOff, deckY + railH + 0.02, bz * rOff);
      // Leave a clean ladder arrival opening on side 0 (+Z/-Z) if tall tower
      const skipMid = sideIdx === 0 && deckY > 0.55;
      if (!skipMid) {
        tb.addSegment(softPropBox, towerTimberMat, pA, pB, 0.026, 0.020);
        tb.addSegment(softPropBox, towerTrimMat, pA.clone().setY(deckY + railH * 0.52 + 0.02), pB.clone().setY(deckY + railH * 0.52 + 0.02), 0.016, 0.014);
        for (let bal = 1; bal <= 3; bal++) {
          const bp = pA.clone().lerp(pB, bal / 4);
          tb.add(softPropBox, towerTrimMat, [bp.x, deckY + railH * 0.5 + 0.02, bp.z], [0, 0, 0], [0.014, railH, 0.014]);
        }
      }
    }

    // Wooden access climbing ladder ascending side 0 from ground straight onto the balcony!
    if (deckY > 0.45) {
      const ladZ0 = -hwBot - 0.06;
      const ladZ1 = -deckHW + 0.02;
      for (const lx of [-0.065, 0.065]) {
        tb.addSegment(
          softPropBox,
          towerTrimMat,
          new THREE.Vector3(lx, 0.0, ladZ0),
          new THREE.Vector3(lx, deckY + 0.10, ladZ1),
          0.020,
          0.016
        );
      }
      const rungs = Math.max(4, Math.round(deckY / 0.14));
      for (let r = 1; r <= rungs; r++) {
        const rf = r / (rungs + 0.5);
        const ry = rf * deckY;
        const rz = ladZ0 + (ladZ1 - ladZ0) * rf;
        tb.add(propCyl, towerTimberMat, [0, ry, rz], [0, 0, Math.PI * 0.5], [0.008, 0.135, 0.008]);
      }
    }

    // 4. GENUINE HOLLOW TIMBER SIGNAL CABIN (Extruded walls with real multi-pane observation windows & interior!)
    const cabY0 = deckY + 0.028;
    const cabHW = cabinW * 0.5;
    const wallT = 0.026;
    const winY0 = cabinH * 0.42;
    const winH = cabinH * 0.44;
    const winW = cabinW * 0.68;

    // Build reusable hollow windowed cabin wall via ExtrudeGeometry!
    const wallShape = new THREE.Shape();
    wallShape.moveTo(-cabHW, 0);
    wallShape.lineTo(cabHW, 0);
    wallShape.lineTo(cabHW, cabinH);
    wallShape.lineTo(-cabHW, cabinH);
    wallShape.closePath();
    const hole = new THREE.Path();
    hole.moveTo(-winW * 0.5, winY0);
    hole.lineTo(winW * 0.5, winY0);
    hole.lineTo(winW * 0.5, winY0 + winH);
    hole.lineTo(-winW * 0.5, winY0 + winH);
    hole.closePath();
    wallShape.holes.push(hole);
    const cabWallGeo = new THREE.ExtrudeGeometry(wallShape, {
      depth: wallT,
      bevelEnabled: true,
      bevelThickness: 0.004,
      bevelSize: 0.003,
      bevelSegments: 2,
    });
    cabWallGeo.translate(0, 0, -wallT * 0.5);

    for (let s = 0; s < 4; s++) {
      const ang = (s * Math.PI) * 0.5;
      const nx = Math.sin(ang);
      const nz = Math.cos(ang);
      const dist = cabHW - wallT * 0.5;
      tb.add(cabWallGeo, towerPaintMat, [nx * dist, cabY0, nz * dist], [0, ang, 0]);

      // Beveled exterior window sill + top lintel + vertical & horizontal window muntin crossbars!
      const sDist = cabHW + 0.006;
      tb.add(softPropBox, towerTrimMat, [nx * sDist, cabY0 + winY0 - 0.008, nz * sDist], [0, ang, 0], [winW + 0.04, 0.020, 0.028]);
      tb.add(softPropBox, towerTrimMat, [nx * sDist, cabY0 + winY0 + winH + 0.008, nz * sDist], [0, ang, 0], [winW + 0.04, 0.018, 0.024]);
      // 3-pane vertical muntins + center horizontal transom bar
      for (const mx of [-winW * 0.17, winW * 0.17]) {
        tb.add(
          softPropBox,
          towerTrimMat,
          [nx * dist + Math.cos(ang) * mx, cabY0 + winY0 + winH * 0.5, nz * dist - Math.sin(ang) * mx],
          [0, ang, 0],
          [0.011, winH, 0.016]
        );
      }
      tb.add(softPropBox, towerTrimMat, [nx * dist, cabY0 + winY0 + winH * 0.54, nz * dist], [0, ang, 0], [winW, 0.010, 0.016]);
      // Semi-transparent glossy glass pane recessed cleanly inside the hollow wall!
      tb.add(softPropBox, towerCabinGlassMat, [nx * dist, cabY0 + winY0 + winH * 0.5, nz * dist], [0, ang, 0], [winW, winH, 0.006]);
    }
    cabWallGeo.dispose();

    // Vertical beveled corner trim boards framing the signal cabin
    for (const [sx, sz] of c) {
      tb.add(softPropBox, towerTrimMat, [sx * cabHW, cabY0 + cabinH * 0.5, sz * cabHW], [0, 0, 0], [0.026, cabinH + 0.01, 0.026]);
    }

    // REAL VISIBLE CABIN INTERIOR: oak floor, interlocking crimson/brass switch lever bank & hanging brass lantern!
    tb.add(softPropBox, towerTrimMat, [0, cabY0 + 0.01, 0], [0, 0, 0], [cabinW - 0.03, 0.018, cabinW - 0.03]);
    // Row of 4 miniature railway interlocking signal levers inside the cabin!
    for (let lv = 0; lv < 4; lv++) {
      const lx = -cabinW * 0.24 + lv * (cabinW * 0.16);
      const tilt = (lv % 2 === 0 ? 0.22 : -0.18);
      tb.add(propCyl, lv % 2 === 0 ? towerLeverRedMat : towerBrassMat, [lx, cabY0 + cabinH * 0.34, 0.02], [tilt, 0, 0], [0.008, cabinH * 0.44, 0.008]);
    }
    // Hanging brass oil lantern suspended from the rafters inside the cabin!
    tb.add(propCyl, towerIronMat, [0, cabY0 + cabinH - 0.03, 0], [0, 0, 0], [0.006, 0.06, 0.006]);
    tb.add(propSphere, signalLampMat, [0, cabY0 + cabinH - 0.075, 0], [0, 0, 0], [0.036, 0.042, 0.036]);
    tb.add(propCyl, towerBrassMat, [0, cabY0 + cabinH - 0.048, 0], [0, 0, 0], [0.042, 0.014, 0.042]);

    // 5. LAYERED WEATHERED CEDAR-SHINGLE HIP ROOF + EXPOSED RAFTER TAILS + RIDGE CAPS + FINIAL + STOVEPIPE!
    const roofY0 = cabY0 + cabinH;
    const roofOverW = cabinW + 0.28;
    const roofH = Math.max(0.22, baseW * 0.68);

    // Exposed carved timber eave rafter tails peeking out underneath all 4 roof overhangs!
    const raftN = 5;
    for (let r = 0; r < raftN; r++) {
      const off = -(cabinW * 0.44) + (r / (raftN - 1)) * (cabinW * 0.88);
      tb.add(softPropBox, towerTrimMat, [off, roofY0 - 0.008, 0], [0, 0, 0], [0.016, 0.022, roofOverW - 0.02]);
      tb.add(softPropBox, towerTrimMat, [0, roofY0 - 0.008, off], [0, 0, 0], [roofOverW - 0.02, 0.022, 0.016]);
    }

    // 6 stepped overlapping courses of beveled weathered shingle hip tiers (NO raw ConeGeometry pyramid!)
    const courses = 6;
    for (let tier = 0; tier < courses; tier++) {
      const f0 = tier / courses;
      const f1 = (tier + 1) / courses;
      const wTier = roofOverW * (1.0 - f0 * 0.86);
      const hTier = (roofH / courses) * 1.18;
      const yTier = roofY0 + f0 * roofH + hTier * 0.42;
      // Gently concave pagoda/Victorian bell-cast hip curve for authentic period charm!
      const curveScale = 1.0 - Math.pow(f0, 1.15) * 0.08;
      tb.add(softPropBox, towerShingleMat, [0, yTier, 0], [0, 0, 0], [wTier * curveScale, hTier, wTier * curveScale]);
      // Subtle darker trim shadow drip-edge under lowest eave course
      if (tier === 0) {
        tb.add(softPropBox, towerTrimMat, [0, roofY0 + 0.006, 0], [0, 0, 0], [roofOverW + 0.012, 0.018, roofOverW + 0.012]);
      }
      void f1;
    }

    // 4 Beveled corner hip ridge-caps running from eave corners cleanly up to the rooftop finial!
    const apex = new THREE.Vector3(0, roofY0 + roofH + 0.015, 0);
    for (const [sx, sz] of c) {
      tb.addSegment(
        softPropBox,
        towerTrimMat,
        new THREE.Vector3(sx * (roofOverW * 0.5), roofY0 + 0.012, sz * (roofOverW * 0.5)),
        apex,
        0.024,
        0.024
      );
    }

    // Turned copper/brass rooftop finial spire!
    tb.add(propSphere, towerBrassMat, [0, roofY0 + roofH + 0.032, 0], [0, 0, 0], [0.024, 0.024, 0.024]);
    tb.add(propCyl, towerBrassMat, [0, roofY0 + roofH + 0.075, 0], [0, 0, 0], [0.007, 0.078, 0.007]);

    // Tiny cast-iron potbelly stove chimney pipe with conical rain cap rising from one roof slope!
    const stX = cabinW * 0.24, stZ = -cabinW * 0.22;
    tb.add(propCyl, towerIronMat, [stX, roofY0 + roofH * 0.68, stZ], [0, 0, 0], [0.016, 0.16, 0.016]);
    const stCapGeo = new THREE.ConeGeometry(0.032, 0.026, 8);
    tb.add(stCapGeo, towerIronMat, [stX, roofY0 + roofH * 0.68 + 0.095, stZ]);
    stCapGeo.dispose();
  };

  addSignalTower(-4.72, 0.22, 1.62, 0.44, 0.25); // Left clearing watchtower (u=0.27, v=0.45)
  // Right of the stone bridge on the east bank, 0.9 past its landing and 0.6 off its axis: on the
  // landing it stood in front of the bridge's end (scratch/train/tower_spot.mjs measures the spot).
  addSignalTower( 4.34, 3.49, 1.24, 0.40, -0.35); // Right-of-bridge signal interlocking tower
  addSignalTower( 1.25, 6.28, 0.72, 0.30, 0.18);  // Front-right watchman booth (u=0.58, v=0.79)

  yield; // a repaint point for slow CPUs (~150 ms task on a 4x throttled CPU, measured 2026-12-04)

  // 6c. Realistic Baler-Pressed Golden-Straw Hay Bales on Level Timber Dunnage Pallet!
  //     (512x512 sun-bleached straw texture + exact-fit braided sisal twine!)
  {
    const hayRand = mulberry32(44921);
    const sz = 512;
    const cCol = document.createElement('canvas'); cCol.width = sz; cCol.height = sz;
    const cBmp = document.createElement('canvas'); cBmp.width = sz; cBmp.height = sz;
    const ctxC = cCol.getContext('2d')!;
    const ctxB = cBmp.getContext('2d')!;

    // Warm dry chaff base (natural sun-dried oat/timothy hay, never dark burnt brown!)
    ctxC.fillStyle = '#8b713b';
    ctxC.fillRect(0, 0, sz, sz);
    ctxB.fillStyle = '#383838';
    ctxB.fillRect(0, 0, sz, sz);

    // Subtle horizontal baler-flake stratification bands (real hay bales are compressed in layered slices!)
    for (let b = 0; b < 14; b++) {
      const by0 = (b / 14) * sz;
      const bh0 = sz / 14;
      const shade = b % 2 === 0 ? 'rgba(65, 50, 22, 0.14)' : 'rgba(235, 212, 148, 0.10)';
      ctxC.fillStyle = shade;
      ctxC.fillRect(0, by0, sz, bh0);
    }

    // Paint 2,400 crisp fine layered golden-straw, sun-bleached wheat & dry olive-hay stalks (wrappable!)
    for (let i = 0; i < 2400; i++) {
      const x = hayRand() * sz;
      const y = hayRand() * sz;
      const len = 26 + hayRand() * 88;
      const thick = 0.9 + hayRand() * 1.9;
      // Tightly packed horizontal baler orientation with realistic criss-crossing scatter stalks
      const ang = (hayRand() - 0.5) * (i < 1850 ? 0.22 : 0.85);
      const tone = hayRand();
      const col = tone < 0.12
        ? '#6c5628'
        : tone < 0.30
          ? '#a68b48'
          : tone < 0.56
            ? '#c9ac5f'
            : tone < 0.82
              ? '#dfc57a'
              : '#efe0a4';
      const lum = Math.round(78 + tone * 165);
      const bmpCol = `rgb(${lum},${lum},${lum})`;

      for (const ox of [-sz, 0, sz]) {
        for (const oy of [-sz, 0, sz]) {
          const px = x + ox;
          const py = y + oy;
          if (px + len < -8 || px - len > sz + 8 || py + len < -8 || py - len > sz + 8) continue;
          ctxC.save();
          ctxC.translate(px, py);
          ctxC.rotate(ang);
          ctxC.fillStyle = col;
          ctxC.fillRect(-len * 0.5, -thick * 0.5, len, thick);
          ctxC.restore();

          ctxB.save();
          ctxB.translate(px, py);
          ctxB.rotate(ang);
          ctxB.fillStyle = bmpCol;
          ctxB.fillRect(-len * 0.5, -thick * 0.5, len, thick);
          ctxB.restore();
        }
      }
    }

    const hayColorTex = track(new THREE.CanvasTexture(cCol));
    hayColorTex.colorSpace = THREE.SRGBColorSpace;
    hayColorTex.wrapS = hayColorTex.wrapT = THREE.RepeatWrapping;
    hayColorTex.repeat.set(1.6, 1.1);
    hayColorTex.anisotropy = 8;

    const hayBumpTex = track(new THREE.CanvasTexture(cBmp));
    hayBumpTex.wrapS = hayBumpTex.wrapT = THREE.RepeatWrapping;
    hayBumpTex.repeat.set(1.6, 1.1);
    hayBumpTex.anisotropy = 8;

    // Pallet placement constants (shared with hayMat triplanar projection so straw stalks align seamlessly along the bales!)
    const stackCenterX = -4.74;
    const stackCenterZ = 0.74;
    const palletTopY = Math.max(
      getTerrainHeight(-4.95, 0.68),
      getTerrainHeight(-4.53, 0.80),
      getTerrainHeight(stackCenterX, stackCenterZ)
    ) + 0.026;
    const palletYaw = 0.14;
    const cP = Math.cos(palletYaw), sP = Math.sin(palletYaw);

    const hayMat = track(new THREE.MeshLambertMaterial({
      color: 0xe6d3a0,
      map: hayColorTex,
      bumpMap: hayBumpTex,
      bumpScale: 0.024,
    }));
    hayMat.customProgramCacheKey = () => 'hayBaleTriplanarSoftV1';
    hayMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vHayLocalPos;
          varying vec3 vHayLocalNormal;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          {
            vec3 hayWp = (modelMatrix * vec4(transformed, 1.0)).xyz - vec3(${stackCenterX.toFixed(4)}, ${palletTopY.toFixed(4)}, ${stackCenterZ.toFixed(4)});
            vec3 hayWn = normalize(mat3(modelMatrix) * objectNormal);
            vHayLocalPos = vec3(hayWp.x * ${cP.toFixed(6)} - hayWp.z * ${sP.toFixed(6)}, hayWp.y, hayWp.x * ${sP.toFixed(6)} + hayWp.z * ${cP.toFixed(6)});
            vHayLocalNormal = normalize(vec3(hayWn.x * ${cP.toFixed(6)} - hayWn.z * ${sP.toFixed(6)}, hayWn.y, hayWn.x * ${sP.toFixed(6)} + hayWn.z * ${cP.toFixed(6)}));
          }`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vHayLocalPos;
          varying vec3 vHayLocalNormal;`
        )
        .replace(
          '#include <bumpmap_pars_fragment>',
          `#include <bumpmap_pars_fragment>
          #ifdef USE_BUMPMAP
            float sampleHayBumpTri( vec3 pL, vec3 w ) {
              float bx = texture2D( bumpMap, pL.zy * vec2( 4.2, 4.6 ) + vec2( 0.37, 0.19 ) ).x;
              float by = texture2D( bumpMap, pL.xz * vec2( 3.6, 3.8 ) ).x;
              float bz = texture2D( bumpMap, pL.xy * vec2( 3.6, 4.6 ) ).x;
              return bx * w.x + by * w.y + bz * w.z;
            }
          #endif`
        )
        .replace(
          '#include <map_fragment>',
          `#ifdef USE_MAP
            vec3 hayTriN = abs( normalize( vHayLocalNormal ) );
            vec3 hayTriW = pow( hayTriN, vec3( 2.8 ) );
            hayTriW /= max( hayTriW.x + hayTriW.y + hayTriW.z, 1e-4 );
            // Seamless triplanar golden-straw projection across rounded bale bevels & corners (ZERO UV edge seams!)
            vec3 hayColX = texture2D( map, vHayLocalPos.zy * vec2( 4.2, 4.6 ) + vec2( 0.37, 0.19 ) ).rgb * 0.91;
            vec3 hayColY = texture2D( map, vHayLocalPos.xz * vec2( 3.6, 3.8 ) ).rgb;
            vec3 hayColZ = texture2D( map, vHayLocalPos.xy * vec2( 3.6, 4.6 ) ).rgb * 0.97;
            vec3 hayBlendCol = hayColX * hayTriW.x + hayColY * hayTriW.y + hayColZ * hayTriW.z;
            // Subtle warm fiber variation & soft micro-cavity depth along compressed straw stalks
            float hayEdgeMix = 1.0 - max( hayTriW.x, max( hayTriW.y, hayTriW.z ) );
            float hayLum = dot( hayBlendCol, vec3( 0.299, 0.587, 0.114 ) );
            hayBlendCol *= mix( 0.94, 1.05, smoothstep( 0.22, 0.72, hayLum ) );
            hayBlendCol *= mix( 1.0, 1.03, hayEdgeMix * 0.5 );
            diffuseColor.rgb *= hayBlendCol;
          #endif`
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#ifdef USE_BUMPMAP
            vec3 hayBN = abs( normalize( vHayLocalNormal ) );
            vec3 hayBW = pow( hayBN, vec3( 2.8 ) );
            hayBW /= max( hayBW.x + hayBW.y + hayBW.z, 1e-4 );
            vec3 hayDpX = dFdx( vHayLocalPos );
            vec3 hayDpY = dFdy( vHayLocalPos );
            float hayH0 = sampleHayBumpTri( vHayLocalPos, hayBW );
            float hayHx = sampleHayBumpTri( vHayLocalPos + hayDpX, hayBW );
            float hayHy = sampleHayBumpTri( vHayLocalPos + hayDpY, hayBW );
            vec2 hayDh = vec2( hayHx - hayH0, hayHy - hayH0 ) * bumpScale;
            normal = perturbNormalArb( - vViewPosition, normal, hayDh, faceDirection );
          #endif`
        )
        .replace(
          'float dotNL = saturate( dot( geometryNormal, directLight.direction ) );\n\tvec3 irradiance = dotNL * directLight.color;',
          `float rawDotNL = dot( geometryNormal, directLight.direction );
          // Soft fibrous dry-straw wrap-diffuse + subtle grazing fiber sheen so sunlight rolls softly over rounded bale shoulders!
          float wrapNL = saturate( ( rawDotNL + 0.30 ) / 1.30 );
          float hayRim = pow( 1.0 - saturate( dot( geometryNormal, geometryViewDir ) ), 2.6 ) * saturate( rawDotNL + 0.45 ) * 0.14;
          vec3 irradiance = ( mix( saturate( rawDotNL ), wrapNL, 0.55 ) + hayRim ) * directLight.color;`
        );
    };

    // Natural pale braided hemp/sisal baling twine (contrasts cleanly without looking like dark brown worms!)
    const twineMat = track(lambertMaterial('hayBale.twine', { bumpMap: hayBumpTex }));

    const bw = 0.44, bh = 0.23, bd = 0.29;
    // Shared exact deformation function so BOTH the welded rounded bale mesh AND the baling-twine loops match 1:1!
    const deformBalePoint = (x0: number, y0: number, z0: number, seed: number): [number, number, number] => {
      const hx = bw * 0.5, hy = bh * 0.5, hz = bd * 0.5;
      // Generous C1 rounded-box bevel (R = 4.2 cm) eliminating sharp 90-degree brick edges & corners!
      const bevelR = 0.042;
      const cx = hx - bevelR, cy = hy - bevelR, cz = hz - bevelR;
      const qx = Math.max(-cx, Math.min(cx, x0));
      const qy = Math.max(-cy, Math.min(cy, y0));
      const qz = Math.max(-cz, Math.min(cz, z0));
      const dx = x0 - qx, dy = y0 - qy, dz = z0 - qz;
      const dLen = Math.hypot(dx, dy, dz);
      let x = dLen > 1e-6 ? qx + (dx / dLen) * bevelR : x0;
      let y = dLen > 1e-6 ? qy + (dy / dLen) * bevelR : y0;
      let z = dLen > 1e-6 ? qz + (dz / dLen) * bevelR : z0;

      // Smooth outward normal direction (continuous everywhere, zero discontinuity across midlines!)
      const onx = x / hx, ony = y / hy, onz = z / hz;
      const onLen = Math.hypot(onx, ony, onz) || 1;
      const ux = onx / onLen, uy = ony / onLen, uz = onz / onLen;

      // Soft pillowed twin baling-twine cinch indentations at x = +-0.125 + natural belly & weight slump
      const dRopeL = Math.abs(x + 0.125);
      const dRopeR = Math.abs(x - 0.125);
      const cinch = Math.exp(-(dRopeL * dRopeL) / 0.00042) + Math.exp(-(dRopeR * dRopeR) / 0.00042);
      const radialCinch = 1.0 - cinch * 0.068;
      const nx = x / hx;
      const belly = 1.0 + (1.0 - Math.min(1, nx * nx)) * 0.036;
      const slump = 1.0 - (y / hy) * 0.022;
      y *= radialCinch * belly;
      z *= radialCinch * belly * slump;

      // Organic compressed-straw cluster & baler-flake irregularity so NO edge reads as a ruler-straight CAD bevel!
      const clump =
        Math.sin(x * 16.0 + z * 13.0 + seed * 3.1) * 0.0044 +
        Math.cos(y * 19.0 - x * 14.0 + z * 11.0 + seed * 5.7) * 0.0036;
      const flake =
        Math.sin(x * 46.0 + Math.sin(z * 17.0 + seed) * 1.4 + seed * 2.3) * 0.0019 +
        Math.cos(z * 38.0 + y * 29.0 + seed * 4.9) * 0.0016;
      const organic = clump + flake;
      x += ux * organic * 0.85;
      y += uy * organic;
      z += uz * organic;
      return [x, y, z];
    };

    // Weld coincident BoxGeometry face vertices BEFORE computing vertex normals -> 100% smooth continuous edges!
    const weldBaleGeometry = (src: THREE.BufferGeometry): THREE.BufferGeometry => {
      const pos = src.attributes.position;
      const uv = src.attributes.uv;
      const idxAttr = src.index;
      const invTol = 1e4;
      const map = new Map<string, number>();
      const newPos: number[] = [];
      const newUv: number[] = [];
      const remap = new Int32Array(pos.count);

      for (let i = 0; i < pos.count; i++) {
        const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
        const key = `${Math.round(px * invTol)}_${Math.round(py * invTol)}_${Math.round(pz * invTol)}`;
        let ni = map.get(key);
        if (ni === undefined) {
          ni = newPos.length / 3;
          map.set(key, ni);
          newPos.push(px, py, pz);
          newUv.push(uv.getX(i), uv.getY(i));
        }
        remap[i] = ni;
      }

      const newIndices: number[] = [];
      if (idxAttr) {
        for (let i = 0; i < idxAttr.count; i++) {
          newIndices.push(remap[idxAttr.getX(i)]);
        }
      } else {
        for (let i = 0; i < pos.count; i++) newIndices.push(remap[i]);
      }

      const out = new THREE.BufferGeometry();
      out.setAttribute('position', new THREE.Float32BufferAttribute(newPos, 3));
      out.setAttribute('uv', new THREE.Float32BufferAttribute(newUv, 2));
      out.setIndex(newIndices);
      src.dispose();
      return out;
    };

    const createSculptedHayBaleGeo = (seed: number): THREE.BufferGeometry => {
      const raw = new THREE.BoxGeometry(bw, bh, bd, 28, 16, 18);
      const g = weldBaleGeometry(raw);
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const [x, y, z] = deformBalePoint(p.getX(i), p.getY(i), p.getZ(i), seed);
        p.setXYZ(i, x, y, z);
      }
      g.computeVertexNormals();
      return g;
    };

    // Exact surface-hugging braided sisal twine loop tracing the EXACT rounded bale perimeter through deformBalePoint!
    const makeExactTwineLoopGeo = (xRope: number, seed: number): THREE.TubeGeometry => {
      const hy = bh * 0.5;
      const hz = bd * 0.5;
      const samples = 64;
      const pts: THREE.Vector3[] = [];
      for (let k = 0; k < samples; k++) {
        const a = (k / samples) * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        const boxScale = 1.0 / Math.max(Math.abs(ca), Math.abs(sa), 1e-4);
        const sy = sa * boxScale * hy;
        const sz = ca * boxScale * hz;
        const [dx, dy, dz] = deformBalePoint(xRope, sy, sz, seed);
        const nl = Math.hypot(dy, dz) || 1;
        pts.push(new THREE.Vector3(dx, dy + (dy / nl) * 0.0034, dz + (dz / nl) * 0.0034));
      }
      const curve = new THREE.CatmullRomCurve3(pts, true, 'centripetal', 0.5);
      return new THREE.TubeGeometry(curve, 64, 0.0036, 6, true);
    };

    sharedPropsBatch.setFrame(null);
    const hb = sharedPropsBatch;

    // Level rough-hewn weathered timber dunnage pallet seated solidly into the sloped ground (zero floating bales!)
    // Two sturdy longitudinal ground runners (deep enough to embed cleanly into the slope!)
    for (const szOff of [-0.15, 0.15]) {
      const rx = stackCenterX + szOff * sP;
      const rz = stackCenterZ + szOff * cP;
      hb.add(softPropBox, towerTimberMat, [rx, palletTopY - 0.055, rz], [0, palletYaw, 0], [0.88, 0.09, 0.062]);
    }
    // Four cross deck slats forming a crisp flat hay pallet surface at y = palletTopY!
    for (const sxOff of [-0.34, -0.11, 0.11, 0.34]) {
      const sx = stackCenterX + sxOff * cP;
      const sz = stackCenterZ - sxOff * sP;
      hb.add(softPropBox, towerTimberMat, [sx, palletTopY - 0.008, sz], [0, palletYaw, 0], [0.095, 0.018, 0.40]);
    }

    // Three cleanly stacked hay bales resting squarely on the level pallet (2 bottom side-by-side + 1 bridging on top!)
    const bales: Array<[number, number, number, number, number]> = [
      [stackCenterX - 0.235 * cP, stackCenterZ + 0.235 * sP, palletTopY + bh * 0.49, palletYaw + 0.04, 1.1],
      [stackCenterX + 0.235 * cP, stackCenterZ - 0.235 * sP, palletTopY + bh * 0.49, palletYaw - 0.05, 2.3],
      [stackCenterX + 0.015 * cP, stackCenterZ - 0.015 * sP, palletTopY + bh * 1.44, palletYaw + 0.09, 3.7],
    ];

    for (const [hx, hz, by, rot, seed] of bales) {
      const baleGeo = createSculptedHayBaleGeo(seed);
      hb.add(baleGeo, hayMat, [hx, by, hz], [0, rot, 0]);
      baleGeo.dispose();

      // Exact surface-hugging twin pale sisal baling-twine loops (zero clipping or burying!)
      for (const rx of [-0.125, 0.125]) {
        const loopGeo = makeExactTwineLoopGeo(rx, seed);
        hb.add(loopGeo, twineMat, [hx, by, hz], [0, rot, 0]);
        loopGeo.dispose();
      }
    }
  }
  sharedPropsBatch.flush(propsGroup);

  yield; // a repaint point for slow CPUs (~150 ms task on a 4x throttled CPU, measured 2026-12-04)

  // 6d. Front-Right Weathered Wooden Split-Rail Fence along wildflower meadow rim!
  {
    const fencePts: Array<[number, number]> = [
      [1.45, 6.65],
      [2.18, 6.62],
      [2.95, 6.45],
      [3.72, 6.18],
      [4.48, 5.82],
      [5.18, 5.42],
    ];
    const fenceMats: THREE.Matrix4[] = [];
    for (let i = 0; i < fencePts.length; i++) {
      const [fx, fz] = fencePts[i];
      const fy = getTerrainHeight(fx, fz);
      pushStrutMatrix(fenceMats, new THREE.Vector3(fx, fy - 0.08, fz), new THREE.Vector3(fx, fy + 0.34, fz), 0.044, 0.044);
      if (i < fencePts.length - 1) {
        const [nx, nz] = fencePts[i + 1];
        const ny = getTerrainHeight(nx, nz);
        pushStrutMatrix(fenceMats, new THREE.Vector3(fx, fy + 0.26, fz), new THREE.Vector3(nx, ny + 0.26, nz), 0.032, 0.022);
        pushStrutMatrix(fenceMats, new THREE.Vector3(fx, fy + 0.13, fz), new THREE.Vector3(nx, ny + 0.13, nz), 0.032, 0.022);
      }
    }
    const fenceInst = new THREE.InstancedMesh(unitBoxGeo, timberTrestleMat, fenceMats.length);
    fenceInst.name = 'trainFrontRightFence';
    fenceInst.castShadow = true;
    fenceInst.receiveShadow = true;
    fenceMats.forEach((m, i) => fenceInst.setMatrixAt(i, m));
    fenceInst.instanceMatrix.needsUpdate = true;
    propsGroup.add(fenceInst);
  }

  group.add(propsGroup);
  return { signalLampMat, towerCabinGlassMat };
}
