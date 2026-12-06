// Rocket tower exterior access: upper viewing balcony, nose service hatch, curved ladder, and spiral stair.
import * as THREE from 'three';
import { rocketRadiusAtY } from '../rocketPaint';

export interface RocketExteriorCtx {
  group: THREE.Group;
  track: <T extends { dispose: () => void }>(obj: T) => T;
  deckRustMat: THREE.Material;
  weatheredSteelMat: THREE.Material;
  hardwareMat: THREE.Material;
  hatchSteelMat: THREE.Material;
  addHullLocalMesh: (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    yCenter: number,
    thetaCenter: number,
    lx: number,
    ly: number,
    lz: number,
    castShadow?: boolean,
    parent?: THREE.Object3D
  ) => void;
}

export function* buildRocketExterior(ctx: RocketExteriorCtx): Generator<void, { balconySeat: THREE.Object3D }, void> {
  const { group, track, deckRustMat, weatheredSteelMat, hardwareMat, hatchSteelMat, addHullLocalMesh } = ctx;
  // =========================================================================
  // 5. UPPER-LEFT VIEWING BALCONY + BOLTED NOSE SERVICE HATCH + REAL CURVED LADDER
  // =========================================================================
  const balconySeat = new THREE.Group();
  balconySeat.name = 'rocketBalconySeat';
  {
    const balcY = 4.02;
    const balcAng = -1.46;
    const bg = new THREE.Group();
    bg.position.set(0, balcY, 0);
    bg.rotation.y = balcAng;

    const rHull = rocketRadiusAtY(balcY);
    const deckOuter = rHull + 0.66;
    const deckW = 0.92;
    const hw = deckW * 0.5;

    // The +X half of the deck is free: the vent and the ladder are on -X, the door is at X = 0.
    // 0.034 is the top of the deck plate. The seat looks out over the rail, turned a little to the door side.
    balconySeat.position.set(0.24, 0.034, rHull + 0.36);
    balconySeat.rotation.y = -0.3;
    bg.add(balconySeat);

    // 1) Hull-conforming extruded balcony deck plate (inner edge follows exact circle r = rHull - 0.05!)
    const deckShape = new THREE.Shape();
    deckShape.moveTo(-hw, deckOuter);
    deckShape.lineTo(hw, deckOuter);
    const innerSteps = 12;
    for (let i = 0; i <= innerSteps; i++) {
      const x = hw - (i / innerSteps) * deckW;
      const zCurve = Math.sqrt(Math.max(0.04, rHull * rHull - x * x)) - 0.045;
      deckShape.lineTo(x, zCurve);
    }
    deckShape.closePath();

    const deckGeo = track(
      new THREE.ExtrudeGeometry(deckShape, {
        depth: 0.052,
        bevelEnabled: true,
        bevelSize: 0.008,
        bevelThickness: 0.008,
        bevelSegments: 2,
      })
    );
    deckGeo.rotateX(Math.PI * 0.5);
    deckGeo.translate(0, 0.026, 0);
    const deckMesh = new THREE.Mesh(deckGeo, deckRustMat);
    deckMesh.castShadow = true;
    deckMesh.receiveShadow = true;
    bg.add(deckMesh);

    // 2) Proud perimeter dark-steel C-channel edge trim (cleanly taller than deck ±0.034 & non-overlapping corners!)
    const frontTrim = new THREE.Mesh(track(new THREE.BoxGeometry(deckW + 0.048, 0.080, 0.024)), weatheredSteelMat);
    frontTrim.position.set(0, 0.0, deckOuter + 0.018);
    bg.add(frontTrim);
    for (const sx of [-hw - 0.014, hw + 0.014]) {
      const zIn = Math.sqrt(Math.max(0.04, rHull * rHull - hw * hw)) - 0.02;
      const sideLen = Math.max(0.05, deckOuter + 0.004 - zIn);
      const sideTrim = new THREE.Mesh(track(new THREE.BoxGeometry(0.024, 0.080, sideLen)), weatheredSteelMat);
      sideTrim.position.set(sx, 0.0, zIn + sideLen * 0.5);
      bg.add(sideTrim);
    }
    for (const sx of [-0.28, 0.28]) {
      const topP = new THREE.Vector3(sx, -0.02, deckOuter - 0.10);
      const botY = -0.58;
      const botR = rocketRadiusAtY(balcY + botY);
      const botZ = Math.sqrt(Math.max(0.04, botR * botR - sx * sx)) - 0.02;
      const botP = new THREE.Vector3(sx, botY, botZ);
      const dir = new THREE.Vector3().subVectors(topP, botP);
      const brace = new THREE.Mesh(track(new THREE.CylinderGeometry(0.018, 0.018, dir.length(), 8)), weatheredSteelMat);
      brace.position.copy(botP).addScaledVector(dir, 0.5);
      brace.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
      brace.castShadow = true;
      bg.add(brace);
      // Welded mounting flange pad on hull at foot of knee brace
      const pad = new THREE.Mesh(track(new THREE.CylinderGeometry(0.044, 0.048, 0.020, 10)), hardwareMat);
      pad.position.copy(botP).add(new THREE.Vector3(0, 0, 0.015));
      pad.rotation.x = Math.PI * 0.5;
      bg.add(pad);
    }

    // 3) Continuous welded tubular steel railing returning cleanly into the rocket hull wall on both sides!
    const railH = 0.30;
    const zSideIn = Math.sqrt(Math.max(0.04, rHull * rHull - (hw - 0.03) * (hw - 0.03))) - 0.02;
    const railPath: THREE.Vector3[] = [
      new THREE.Vector3(-hw + 0.03, railH, zSideIn),
      new THREE.Vector3(-hw + 0.03, railH, deckOuter - 0.03),
      new THREE.Vector3(0, railH, deckOuter - 0.03),
      new THREE.Vector3(hw - 0.03, railH, deckOuter - 0.03),
      new THREE.Vector3(hw - 0.03, railH, zSideIn),
    ];
    for (const [rh, rad] of [[railH, 0.0072], [railH * 0.5, 0.0046]] as Array<[number, number]>) {
      for (let i = 0; i < railPath.length - 1; i++) {
        const p0 = railPath[i].clone().setY(rh);
        const p1 = railPath[i + 1].clone().setY(rh);
        const seg = new THREE.Vector3().subVectors(p1, p0);
        const tube = new THREE.Mesh(track(new THREE.CylinderGeometry(rad, rad, seg.length(), 8)), weatheredSteelMat);
        tube.position.copy(p0).addScaledVector(seg, 0.5);
        tube.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), seg.clone().normalize());
        bg.add(tube);
      }
    }
    const stanchionPts: Array<[number, number]> = [
      [-hw + 0.03, zSideIn + 0.10],
      [-hw + 0.03, deckOuter - 0.03],
      [0, deckOuter - 0.03],
      [hw - 0.03, deckOuter - 0.03],
      [hw - 0.03, zSideIn + 0.10],
    ];
    for (const [px, pz] of stanchionPts) {
      const post = new THREE.Mesh(track(new THREE.CylinderGeometry(0.0062, 0.0062, railH, 8)), weatheredSteelMat);
      post.position.set(px, railH * 0.5 + 0.02, pz);
      bg.add(post);
      const basePlate = new THREE.Mesh(track(new THREE.CylinderGeometry(0.022, 0.024, 0.012, 8)), hardwareMat);
      basePlate.position.set(px, 0.032, pz);
      bg.add(basePlate);
    }

    // 4) Miniature riveted cast-iron deck ventilation chimney with base collar & conical rain cap
    const vx = -hw + 0.18;
    const vz = deckOuter - 0.16;
    const ventBase = new THREE.Mesh(track(new THREE.CylinderGeometry(0.068, 0.078, 0.026, 14)), hardwareMat);
    ventBase.position.set(vx, 0.04, vz);
    const ventPipe = new THREE.Mesh(track(new THREE.CylinderGeometry(0.048, 0.054, 0.21, 14)), weatheredSteelMat);
    ventPipe.position.set(vx, 0.15, vz);
    ventPipe.castShadow = true;
    const ventCap = new THREE.Mesh(track(new THREE.ConeGeometry(0.082, 0.052, 14)), deckRustMat);
    ventCap.position.set(vx, 0.285, vz);
    ventCap.castShadow = true;
    for (let s = 0; s < 3; s++) {
      const a = (s / 3) * Math.PI * 2;
      const strut = new THREE.Mesh(track(new THREE.CylinderGeometry(0.005, 0.005, 0.042, 5)), hardwareMat);
      strut.position.set(vx + Math.cos(a) * 0.036, 0.26, vz + Math.sin(a) * 0.036);
      bg.add(strut);
    }
    bg.add(ventBase, ventPipe, ventCap);

    group.add(bg);

    // 5) REAL CIRCULAR BOLTED NOSE-CONE SERVICE HATCH (y = 5.14, theta = -1.80) + REAL CURVED ACCESS LADDER!
    //    Ladder rises squarely from inside the balcony deck (between railing & door) cleanly up to the bolted inspection hatch!
    const hatchY = 5.14;
    const hatchTh = -1.80;
    {
      // Heavy circular bolted inspection hatch housing conformed directly to the upper ogive cone
      const hOuter = 0.195;
      const hInner = 0.145;
      const hRing = new THREE.Shape();
      hRing.absarc(0, 0, hOuter, 0, Math.PI * 2, false);
      const hHole = new THREE.Path();
      hHole.absarc(0, 0, hInner, 0, Math.PI * 2, true);
      hRing.holes.push(hHole);
      const hCollarGeo = new THREE.ExtrudeGeometry(hRing, {
        depth: 0.036,
        curveSegments: 24,
        bevelEnabled: true,
        bevelSize: 0.007,
        bevelThickness: 0.007,
        bevelSegments: 2,
      });
      addHullLocalMesh(hCollarGeo, weatheredSteelMat, hatchY, hatchTh, 0, 0, -0.004, true);

      // Domed steel hatch cover lid
      const lidGeo = new THREE.SphereGeometry(hInner * 1.04, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.35);
      lidGeo.rotateX(Math.PI * 0.5);
      lidGeo.scale(1, 1, 0.42);
      addHullLocalMesh(lidGeo, hatchSteelMat, hatchY, hatchTh, 0, 0, 0.010, true);

      // 10 perimeter mounting bolts around the collar
      for (let b = 0; b < 10; b++) {
        const a = (b / 10) * Math.PI * 2;
        const bGeo = new THREE.SphereGeometry(0.007, 6, 5);
        bGeo.scale(1, 1, 0.6);
        addHullLocalMesh(
          bGeo,
          hardwareMat,
          hatchY,
          hatchTh,
          Math.cos(a) * 0.172,
          Math.sin(a) * 0.172,
          0.034,
          false
        );
      }

      // Central bronze spoked dogging handwheel on the inspection hatch
      const wheelRing = new THREE.TorusGeometry(0.062, 0.009, 8, 20);
      addHullLocalMesh(wheelRing, hardwareMat, hatchY, hatchTh, 0, 0, 0.062, true);
      const wheelHub = new THREE.CylinderGeometry(0.015, 0.015, 0.030, 8);
      wheelHub.rotateX(Math.PI * 0.5);
      addHullLocalMesh(wheelHub, hardwareMat, hatchY, hatchTh, 0, 0, 0.050, false);
      for (let sp = 0; sp < 4; sp++) {
        const spoke = new THREE.CylinderGeometry(0.0055, 0.0055, 0.116, 6);
        spoke.rotateZ((sp * Math.PI) / 4);
        addHullLocalMesh(spoke, hardwareMat, hatchY, hatchTh, 0, 0, 0.062, false);
      }
      // Side barrel hinge on the circular hatch
      const hHinge = new THREE.CylinderGeometry(0.014, 0.014, 0.064, 8);
      addHullLocalMesh(hHinge, hardwareMat, hatchY, hatchTh, -hOuter * 0.95, 0, 0.032, false);
    }

    // Real hull-hugging curved tubular access ladder rising squarely off the balcony deck up to the service hatch!
    {
      const ladderTh = hatchTh; // aligned directly underneath the bolted inspection hatch, cleanly inside the balcony rail!
      const halfSpanArc = 0.105; // 21 cm clear rung width
      const standoff = 0.068;
      const yBot = balcY + 0.03;
      const yTop = hatchY - 0.16;
      const sampleStile = (side: -1 | 1): THREE.Vector3[] => {
        const pts: THREE.Vector3[] = [];
        const steps = 12;
        for (let i = 0; i <= steps; i++) {
          const f = i / steps;
          const y = yBot + (yTop - yBot) * f;
          const rHullY = rocketRadiusAtY(y);
          const th = ladderTh + (side * halfSpanArc) / Math.max(0.3, rHullY);
          const r = rHullY + standoff;
          pts.push(new THREE.Vector3(Math.sin(th) * r, y, Math.cos(th) * r));
        }
        // Top ergonomic grab-loop curving cleanly back into the rocket hull beside the hatch!
        const rTop = rocketRadiusAtY(yTop + 0.05);
        const thTop = ladderTh + (side * halfSpanArc) / Math.max(0.3, rTop);
        pts.push(new THREE.Vector3(Math.sin(thTop) * (rTop + standoff * 0.75), yTop + 0.06, Math.cos(thTop) * (rTop + standoff * 0.75)));
        pts.push(new THREE.Vector3(Math.sin(thTop) * (rTop - 0.01), yTop + 0.07, Math.cos(thTop) * (rTop - 0.01)));
        return pts;
      };

      for (const side of [-1, 1] as const) {
        const pts = sampleStile(side);
        const stileGeo = track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 22, 0.010, 8, false));
        const stileMesh = new THREE.Mesh(stileGeo, weatheredSteelMat);
        stileMesh.castShadow = true;
        group.add(stileMesh);

        // Structural standoff mounting brackets bolting the stile cleanly into the hull at 3 heights
        for (const frac of [0.12, 0.50, 0.88]) {
          const y = yBot + (yTop - yBot) * frac;
          const rHullY = rocketRadiusAtY(y);
          const th = ladderTh + (side * halfSpanArc) / Math.max(0.3, rHullY);
          const pIn = new THREE.Vector3(Math.sin(th) * (rHullY - 0.008), y, Math.cos(th) * (rHullY - 0.008));
          const pOut = new THREE.Vector3(Math.sin(th) * (rHullY + standoff), y, Math.cos(th) * (rHullY + standoff));
          const dv = new THREE.Vector3().subVectors(pOut, pIn);
          const brk = new THREE.Mesh(track(new THREE.CylinderGeometry(0.007, 0.007, dv.length(), 6)), hardwareMat);
          brk.position.copy(pIn).addScaledVector(dv, 0.5);
          brk.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dv.clone().normalize());
          group.add(brk);
          const pad = new THREE.Mesh(track(new THREE.CylinderGeometry(0.018, 0.018, 0.008, 8)), hardwareMat);
          pad.position.set(Math.sin(th) * (rHullY + 0.002), y, Math.cos(th) * (rHullY + 0.002));
          pad.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dv.clone().normalize());
          group.add(pad);
        }
      }

      // 7 crisp cylindrical steel rungs cleanly spanning stile-to-stile
      const rungCount = 7;
      for (let i = 0; i < rungCount; i++) {
        const f = (i + 0.6) / (rungCount + 0.4);
        const y = yBot + (yTop - yBot) * f;
        const rHullY = rocketRadiusAtY(y);
        const r = rHullY + standoff;
        const thL = ladderTh - halfSpanArc / Math.max(0.3, rHullY);
        const thR = ladderTh + halfSpanArc / Math.max(0.3, rHullY);
        const pL = new THREE.Vector3(Math.sin(thL) * r, y, Math.cos(thL) * r);
        const pR = new THREE.Vector3(Math.sin(thR) * r, y, Math.cos(thR) * r);
        const dv = new THREE.Vector3().subVectors(pR, pL);
        const rung = new THREE.Mesh(track(new THREE.CylinderGeometry(0.0075, 0.0075, dv.length(), 8)), weatheredSteelMat);
        rung.position.copy(pL).addScaledVector(dv, 0.5);
        rung.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dv.clone().normalize());
        rung.castShadow = true;
        group.add(rung);
      }
    }
  }

  // =========================================================================
  // 6. SPIRAL STAIR: TWO FLIGHTS OF EVEN STEPS BETWEEN THREE CURVED LANDINGS
  // =========================================================================
  {
    const railH = 0.265;

    // Tread width flares from 0.32 on the left/rear flank to 0.48 on the right. 0.32 is the least
    // the walker passes on: its body is 0.28 across (firstPerson.ts PLAYER_RADIUS) between hull and rail.
    const treadWidthAt = (th: number) => {
      const rightness = Math.max(0, Math.sin(th));
      return 0.32 + 0.16 * Math.pow(rightness, 0.72);
    };

    /**
     * Builds ONE monolithic, watertight curved ring-sector landing deck (ZERO overlapping boxes, ZERO z-fighting!)
     * spanning strictly [thStart .. thEnd] at elevation yDeck, plus knee braces underneath.
     */
    const buildSeamlessArcLanding = (yDeck: number, thStart: number, thEnd: number, segs: number) => {
      const rHull = rocketRadiusAtY(yDeck);
      const rIn = rHull - 0.05;
      const shape = new THREE.Shape();
      // ExtrudeGeometry rotated +PI/2 around X maps shape (x, y) -> world (x, z),
      // so shapeX = sin(th)*r, shapeY = cos(th)*r!
      for (let i = 0; i <= segs; i++) {
        const th = thStart + (thEnd - thStart) * (i / segs);
        const rOut = rHull + 0.012 + treadWidthAt(th);
        const sx = Math.sin(th) * rOut;
        const sy = Math.cos(th) * rOut;
        if (i === 0) shape.moveTo(sx, sy);
        else shape.lineTo(sx, sy);
      }
      for (let i = segs; i >= 0; i--) {
        const th = thStart + (thEnd - thStart) * (i / segs);
        shape.lineTo(Math.sin(th) * rIn, Math.cos(th) * rIn);
      }
      shape.closePath();

      const deckGeo = track(
        new THREE.ExtrudeGeometry(shape, {
          depth: 0.044,
          bevelEnabled: true,
          bevelSize: 0.005,
          bevelThickness: 0.005,
          bevelSegments: 2,
        })
      );
      deckGeo.rotateX(Math.PI * 0.5);
      deckGeo.translate(0, yDeck + 0.022, 0);
      // Clean world-meter UVs so weathered plank/iron grain flows smoothly with zero stretching
      {
        const p = deckGeo.attributes.position;
        const u = deckGeo.attributes.uv;
        for (let i = 0; i < p.count; i++) {
          u.setXY(i, p.getX(i) * 0.55 + 0.5, p.getZ(i) * 0.55 + 0.5);
        }
        u.needsUpdate = true;
      }
      const deckMesh = new THREE.Mesh(deckGeo, deckRustMat);
      deckMesh.castShadow = true;
      deckMesh.receiveShadow = true;
      group.add(deckMesh);

      // Diagonal knee braces into the hull: two on a short landing, and about one per 0.6 rad on
      // the long rear one, so no stretch of deck hangs on the stringer alone.
      const braces = Math.max(2, Math.round((thEnd - thStart) / 0.6));
      for (let b = 0; b < braces; b++) {
        const frac = 0.22 + 0.56 * (b / (braces - 1));
        const th = thStart + (thEnd - thStart) * frac;
        const tw = treadWidthAt(th);
        const rTop = rHull + tw * 0.76;
        const botY = yDeck - 0.36;
        const rBot = rocketRadiusAtY(botY) - 0.015;
        const pTop = new THREE.Vector3(Math.sin(th) * rTop, yDeck - 0.02, Math.cos(th) * rTop);
        const pBot = new THREE.Vector3(Math.sin(th) * rBot, botY, Math.cos(th) * rBot);
        const dv = new THREE.Vector3().subVectors(pTop, pBot);
        const brace = new THREE.Mesh(track(new THREE.CylinderGeometry(0.015, 0.015, dv.length(), 7)), weatheredSteelMat);
        brace.position.copy(pBot).addScaledVector(dv, 0.5);
        brace.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dv.clone().normalize());
        brace.castShadow = true;
        group.add(brace);
      }
    };

    /**
     * Builds a single trapezoidal radial wedge tread matching exact local inner/outer arc widths!
     */
    const addWedgeTread = (sy: number, th0: number, th1: number, rIn: number, rOut: number) => {
      const sh = new THREE.Shape();
      sh.moveTo(Math.sin(th0) * rIn, Math.cos(th0) * rIn);
      sh.lineTo(Math.sin(th0) * rOut, Math.cos(th0) * rOut);
      sh.lineTo(Math.sin(th1) * rOut, Math.cos(th1) * rOut);
      sh.lineTo(Math.sin(th1) * rIn, Math.cos(th1) * rIn);
      sh.closePath();
      const g = track(
        new THREE.ExtrudeGeometry(sh, {
          depth: 0.026,
          bevelEnabled: true,
          bevelSize: 0.003,
          bevelThickness: 0.003,
          bevelSegments: 1,
        })
      );
      g.rotateX(Math.PI * 0.5);
      g.translate(0, sy + 0.013, 0);
      const m = new THREE.Mesh(g, deckRustMat);
      m.castShadow = true;
      m.receiveShadow = true;
      group.add(m);
    };

    // Disjoint angular ranges, so no deck or tread lies on another:
    //   1) Lower landing : theta in [0.14 .. 0.70] at y = 2.02 (outside the mid-right door at theta = 0.42)
    //   2) Flight 1, rear landing, flight 2 : theta in [0.70 .. 2*PI + 0.94], y = 2.02 -> 4.00
    //   3) Upper landing : theta in [0.94 .. 1.54] at y = 4.00 (outside the upper-right awning door at theta = 1.18)
    const lowTh0 = 0.14;
    const lowTh1 = 0.70;
    const lowY = 2.02;

    const upTh0 = 0.94;
    const upTh1 = 1.54;
    const upY = 4.00;

    // Every step rises the same: 30 risers of 6.6 cm (the doors are 0.72 high), so each tread
    // is its own step with an open gap under the next. 28 treads of stepTh each; the angle the
    // two flights do not use is the rear landing. stepTh is held by what flight 2 passes:
    //   middle window (flange bottom 3.33 at theta -0.16): top rail 3.14 there, 0.19 under it
    //   mid-right door (top frame 2.76 at theta 0.42): stair underside 3.47 above it, 0.71 clear
    // A wider step lifts the rail into the window, a narrower one brings the stair down onto the door.
    // Flight 1 has 10 treads so the rear landing (deck top 2.77) keeps the walker's head (0.60 tall)
    // under the feet of the balcony's knee braces (3.39 on the hull at theta -1.46).
    // scratch/rocket/stair.mjs measures all of it in the built scene.
    const risers = 30;
    const rise = (upY - lowY) / risers;
    const stepTh = 0.066;
    const flight1Treads = 10;
    const flight2Treads = risers - 2 - flight1Treads;
    const thEnd = Math.PI * 2 + upTh0;
    const midTh0 = lowTh1 + flight1Treads * stepTh;
    const midTh1 = thEnd - flight2Treads * stepTh;
    const midY = lowY + (flight1Treads + 1) * rise;

    buildSeamlessArcLanding(lowY, lowTh0, lowTh1, 10);
    buildSeamlessArcLanding(midY, midTh0, midTh1, Math.ceil((midTh1 - midTh0) / 0.056));
    buildSeamlessArcLanding(upY, upTh0, upTh1, 10);

    // One unbroken top rail, mid rail and outer stringer across all three landings and both flights.
    const outerRailPts: THREE.Vector3[] = [];
    const midRailPts: THREE.Vector3[] = [];
    const stringerPts: THREE.Vector3[] = [];

    const pushPost = (th: number, rOut: number, yBase: number) => {
      const post = new THREE.Mesh(
        track(new THREE.CylinderGeometry(0.0052, 0.0052, railH + 0.016, 6)),
        weatheredSteelMat
      );
      post.position.set(Math.sin(th) * rOut, yBase + railH * 0.5, Math.cos(th) * rOut);
      group.add(post);
    };

    // Short horizontal bars that end the two outer rails in the hull wall
    const addRailWallReturn = (th: number, yBase: number) => {
      const rIn = rocketRadiusAtY(yBase) - 0.02;
      const rOut = rocketRadiusAtY(yBase) + 0.012 + treadWidthAt(th);
      const len = rOut - rIn;
      const rMid = (rIn + rOut) * 0.5;
      for (const [rh, rad] of [[railH, 0.0072], [railH * 0.5, 0.0046]] as Array<[number, number]>) {
        const bar = new THREE.Mesh(track(new THREE.CylinderGeometry(rad, rad, len, 6)), weatheredSteelMat);
        bar.position.set(Math.sin(th) * rMid, yBase + rh, Math.cos(th) * rMid);
        bar.rotation.order = 'YXZ';
        bar.rotation.y = th;
        bar.rotation.x = Math.PI * 0.5;
        group.add(bar);
      }
    };

    // Rail points along a landing's rim in even steps over [th0 .. th1], a post at every second
    // point. An end that meets a flight is skipped: the flight brings the point there.
    const pushLandingRim = (th0: number, th1: number, y: number, rimOffset: number, stringerDrop: number, skipStart: boolean, skipEnd: boolean) => {
      const segs = Math.round((th1 - th0) / 0.093);
      for (let i = skipStart ? 1 : 0; i <= segs - (skipEnd ? 1 : 0); i++) {
        const th = th0 + (th1 - th0) * (i / segs);
        const rOut = rocketRadiusAtY(y) + rimOffset + treadWidthAt(th);
        outerRailPts.push(new THREE.Vector3(Math.sin(th) * rOut, y + railH, Math.cos(th) * rOut));
        midRailPts.push(new THREE.Vector3(Math.sin(th) * rOut, y + railH * 0.5, Math.cos(th) * rOut));
        stringerPts.push(new THREE.Vector3(Math.sin(th) * rOut, y - stringerDrop, Math.cos(th) * rOut));
        if (i % 2 === 0) pushPost(th, rOut, y);
      }
    };

    // A flight of `treads` steps from the landing at yFrom (its edge at th0) to the landing one
    // riser above the last tread. The rail and stringer pass each tread edge at the mean of the
    // two levels it divides, so they run parallel to the nosings and ease onto both landings.
    const buildFlight = (th0: number, yFrom: number, treads: number) => {
      for (let i = 0; i <= treads; i++) {
        const th = th0 + i * stepTh;
        const yEdge = yFrom + (i + 0.5) * rise;
        const rIn = rocketRadiusAtY(yEdge) + 0.004;
        const rOut = rIn + treadWidthAt(th);
        outerRailPts.push(new THREE.Vector3(Math.sin(th) * rOut, yEdge + railH, Math.cos(th) * rOut));
        midRailPts.push(new THREE.Vector3(Math.sin(th) * rOut, yEdge + railH * 0.5, Math.cos(th) * rOut));
        stringerPts.push(new THREE.Vector3(Math.sin(th) * rOut, yEdge - 0.014, Math.cos(th) * rOut));
        if (i % 3 === 0) pushPost(th, rOut, yEdge);
        if (i === treads) break;

        // The tread's top sits where a landing deck's top would at its level (deck: y + 0.027).
        const yTread = yFrom + (i + 1) * rise + 0.011;
        const thMid = th + stepTh * 0.5;
        const twMid = treadWidthAt(thMid);
        const rInMid = rocketRadiusAtY(yTread) - 0.015;
        const rOutMid = rocketRadiusAtY(yTread) + 0.008 + twMid;
        // 0.94 of the step: a thin open gap between neighbouring treads
        addWedgeTread(yTread, th + stepTh * 0.03, th + stepTh * 0.97, rInMid, rOutMid);

        if (i % 2 === 0) {
          const brkLen = twMid * 0.85;
          const rBrk = rIn + twMid * 0.40;
          const brk = new THREE.Mesh(track(new THREE.BoxGeometry(0.020, 0.020, brkLen)), weatheredSteelMat);
          brk.position.set(Math.sin(thMid) * rBrk, yTread - 0.026, Math.cos(thMid) * rBrk);
          brk.rotation.y = thMid;
          group.add(brk);
        }
      }
    };

    addRailWallReturn(lowTh0, lowY);
    pushLandingRim(lowTh0, lowTh1, lowY, 0.018, 0.022, false, true);
    buildFlight(lowTh1, lowY, flight1Treads);
    pushLandingRim(midTh0, midTh1, midY, 0.012, 0.014, true, true);
    buildFlight(midTh1, midY, flight2Treads);
    pushLandingRim(upTh0, upTh1, upY, 0.012, 0.014, true, false);
    addRailWallReturn(upTh1, upY);

    // ~4 cm a tube segment over the ~10 m run, fine enough for the eases onto each landing
    const railTube = new THREE.Mesh(
      track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(outerRailPts), 240, 0.0072, 7, false)),
      weatheredSteelMat
    );
    railTube.castShadow = true;
    group.add(railTube);

    const midRailTube = new THREE.Mesh(
      track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(midRailPts), 216, 0.0046, 6, false)),
      weatheredSteelMat
    );
    group.add(midRailTube);

    const strTube = new THREE.Mesh(
      track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(stringerPts), 240, 0.0105, 7, false)),
      weatheredSteelMat
    );
    strTube.castShadow = true;
    group.add(strTube);
  }

  yield;
  return { balconySeat };
}
