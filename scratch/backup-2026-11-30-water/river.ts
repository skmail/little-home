import * as THREE from 'three';
import { getRiverSample, getTerrainHeight, RIVER_CENTERLINE } from './terrain';
import { fbm2D, mulberry32, ridged2D, smoothstep } from './noise';
import { applyTriplanarPBR, createFracturedRockGeo } from './triplanarPBR';
import type { ProceduralTextureSet } from './textures';
import { LAYOUT } from './layout';
import type { WaterMaterial } from './water';

export interface RiverSystem {
  update: (time: number) => void;
}

// Boulders that stand in the falls: [x, y, z, scaleX, scaleY, scaleZ]. The water reads these for foam wakes.
const WET_ROCKS: ReadonlyArray<[number, number, number, number, number, number]> = [
  [3.12, 0.98, -5.02, 1.32, 1.22, 1.12], // Hero boulder splitting upper waterfall
  [2.05, 0.96, -5.25, 0.95, 0.85, 0.92], // Upper waterfall left wet ledge rock
  [0.32, 0.64, 4.13, 1.12, 1.08, 1.02],  // Lower waterfall CENTRAL-LEFT wet granite rock!
  [1.14, 0.62, 4.25, 0.95, 0.94, 0.90],  // Lower waterfall RIGHT wet granite rock!
  [-0.24, 0.54, 4.6, 0.70, 0.56, 0.72], // Submerged splash rock at lower plunge base
  [-0.55, 0.40, 6.6, 0.66, 0.50, 0.70], // Wet stepping boulder in front turquoise pool
];

export function buildRiver(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  water: WaterMaterial
): RiverSystem {
  const curvePts = RIVER_CENTERLINE.map(([x, z]) => new THREE.Vector3(x, 0, z));
  const curve = new THREE.CatmullRomCurve3(curvePts);

  // Higher-resolution 3D sculpted water surface with real 3D standing waves, cascade bulges & plunge turbulence
  const lengthSegs = 180;
  const widthSegs = 30;
  const vCount = (lengthSegs + 1) * (widthSegs + 1);
  const positions = new Float32Array(vCount * 3);
  const uvs = new Float32Array(vCount * 2);
  const depths = new Float32Array(vCount);
  const turb = new Float32Array(vCount);
  const riverUV = new Float32Array(vCount * 2);

  const p = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const side = new THREE.Vector3();

  let vp = 0;
  let uvP = 0;
  let sp = 0;
  let arc = 0;
  let prevX = 0;
  let prevZ = 0;

  for (let i = 0; i <= lengthSegs; i++) {
    const t = i / lengthSegs;
    curve.getPoint(t, p);
    curve.getTangent(t, tan);
    tan.y = 0;
    tan.normalize();
    side.set(-tan.z, 0, tan.x);

    const sample = getRiverSample(p.x, p.z);
    const hw = sample.halfWidth * 1.18;
    if (i > 0) arc += Math.hypot(p.x - prevX, p.z - prevZ);
    prevX = p.x;
    prevZ = p.z;

    for (let j = 0; j <= widthSegs; j++) {
      const u = j / widthSegs;
      const across = (u - 0.5) * 2;
      const wx = p.x + side.x * across * hw;
      const wz = p.z + side.z * across * hw;
      const sHere = getRiverSample(wx, wz);

      // 3D sculpted standing waves + boiling plunge-pool ridges + arching cascade lip
      const waveBroad = (fbm2D(wx * 2.4, wz * 2.8, 3, 701) - 0.5) * 0.055;
      const waveRidge = (ridged2D(wx * 5.2, wz * 5.8, 2, 809) - 0.45) * 0.065;
      const upperBoil = Math.exp(-Math.pow((wz + 4.55) / 0.72, 2)) * (0.04 + ridged2D(wx * 4.5, wz * 4.5, 2, 311) * 0.09);
      const lowerBoil = Math.exp(-Math.pow((wz - 3.92) / 0.68, 2)) * (0.05 + ridged2D(wx * 5.0, wz * 5.0, 2, 419) * 0.11);
      const calmBridge = 1.0 - Math.exp(-Math.pow((wz - 1.55) / 1.15, 2)) * 0.75;
      const centerMask = 1.0 - Math.min(1, Math.abs(across) * 0.85);

      const disp3D = (waveBroad + waveRidge * (0.45 + sHere.slope * 1.4)) * calmBridge + (upperBoil + lowerBoil) * centerMask;
      const wy = sHere.waterY + 0.035 + disp3D;

      // Approximate optical depth from terrain bed below water surface
      const bedY = getTerrainHeight(wx, wz);
      const waterDepth = Math.max(0.02, wy - bedY);

      positions[vp] = wx;
      positions[vp + 1] = wy;
      positions[vp + 2] = wz;

      uvs[uvP] = u;
      uvs[uvP + 1] = t;

      depths[sp] = waterDepth;
      riverUV[sp * 2] = across * hw;
      riverUV[sp * 2 + 1] = arc;

      // Turbulence sources: the falls, and the water piling up on each boulder.
      let tb = Math.max(0.05, sHere.slope);
      for (const [rx, , rz, rsx] of WET_ROCKS) {
        const d = Math.hypot(wx - rx, wz - rz) / (0.34 * rsx);
        if (d < 1.8) tb = Math.max(tb, 0.85 * (1 - smoothstep(0.9, 1.8, d)));
      }
      turb[sp] = tb;

      vp += 3;
      uvP += 2;
      sp++;
    }
  }

  const indices: number[] = [];
  const stride = widthSegs + 1;
  for (let i = 0; i < lengthSegs; i++) {
    for (let j = 0; j < widthSegs; j++) {
      const a = i * stride + j;
      const b = (i + 1) * stride + j;
      const c = (i + 1) * stride + (j + 1);
      const d = i * stride + (j + 1);
      indices.push(a, d, b);
      indices.push(b, d, c);
    }
  }

  // Carry turbulence downstream: foam made at a fall or a rock drifts on and thins out over ~3 units.
  const stride0 = widthSegs + 1;
  for (let j = 0; j <= widthSegs; j++) {
    let carry = 0;
    for (let i = 0; i <= lengthSegs; i++) {
      const k = i * stride0 + j;
      carry = Math.max(turb[k], carry * 0.955);
      turb[k] = carry;
    }
  }

  const geo = track(new THREE.BufferGeometry());
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('aTurb', new THREE.BufferAttribute(turb, 1));
  geo.setAttribute('aDepth', new THREE.BufferAttribute(depths, 1));
  geo.setAttribute('aRiverUV', new THREE.BufferAttribute(riverUV, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mat = water.material;

  const riverMesh = new THREE.Mesh(geo, mat);
  riverMesh.name = 'riverSurface';
  riverMesh.receiveShadow = true;
  scene.add(riverMesh);

  // Cut face of the water at the island rim: matte resin in the body colour of the river.
  const capMat = track(new THREE.MeshStandardMaterial({ color: 0x5d8b80, roughness: 0.6, metalness: 0 }));
  const capPos: number[] = [];
  const capIdx: number[] = [];
  const addWaterEndCap = (angStart: number, angEnd: number, steps = 28) => {
    const baseV = capPos.length / 3;
    for (let i = 0; i <= steps; i++) {
      const ang = angStart + (i / steps) * (angEnd - angStart);
      const rad = 8.58;
      const wx = Math.cos(ang) * rad;
      const wz = Math.sin(ang) * rad;
      const s = getRiverSample(wx, wz);
      const bedY = getTerrainHeight(wx, wz) - 0.05;
      const topY = s.dist < s.halfWidth * 1.18 ? Math.max(bedY, s.waterY + 0.04) : bedY;
      capPos.push(wx, topY, wz);
      capPos.push(wx, bedY, wz);
    }
    for (let i = 0; i < steps; i++) {
      const a = baseV + i * 2;
      capIdx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  };
  // Back river inlet arc (~atan2(-8.5, 4.18) = -1.11 rad) & front river outlet arc (~atan2(8.7, -1.02) = 1.69 rad)
  addWaterEndCap(-1.38, -0.84, 28);
  addWaterEndCap(1.38, 2.02, 28);
  const capGeo = track(new THREE.BufferGeometry());
  capGeo.setAttribute('position', new THREE.Float32BufferAttribute(capPos, 3));
  capGeo.setIndex(capIdx);
  capGeo.computeVertexNormals();
  const capMesh = new THREE.Mesh(capGeo, capMat);
  capMesh.name = 'riverWaterEndCaps';
  scene.add(capMesh);

  // =========================================================================
  // 2. VOLUMETRIC 3D WATERFALL SPRAY MIST & POURING FOAM CURTAINS (1 draw call!)
  // =========================================================================
  // Soft feathered frothy spray particles + delicate arching plunge mist (zero solid clay snowballs!)
  const rng = mulberry32(5511);
  const sprayCoords: number[] = [];
  const spraySizes: number[] = [];
  const sprayAlphas: number[] = [];

  const pushSprayCluster = (cx: number, cz: number, spreadX: number, spreadZ: number, count: number, baseSize: number, maxAlpha: number, yBoost = 0.07) => {
    for (let i = 0; i < count; i++) {
      const fx = cx + (rng() - 0.5) * spreadX;
      const fz = cz + (rng() - 0.5) * spreadZ;
      const s = getRiverSample(fx, fz);
      sprayCoords.push(fx, s.waterY + yBoost + (rng() - 0.2) * 0.09, fz);
      spraySizes.push(baseSize * (0.65 + rng() * 0.85));
      sprayAlphas.push(maxAlpha * (0.55 + rng() * 0.45));
    }
  };

  // Lower waterfall: frothy feathered spray & pouring mist arching around BOTH cascade boulders + rocky cove sill!
  pushSprayCluster(0.06, 4.15, 0.45, 0.42, 16, 0.42, 0.52, 0.09);
  pushSprayCluster(0.73, 4.19, 0.42, 0.42, 16, 0.44, 0.55, 0.09);
  pushSprayCluster(1.36, 4.33, 0.36, 0.36, 10, 0.38, 0.48, 0.08);
  pushSprayCluster(0.46, 4.79, 1.45, 0.70, 32, 0.52, 0.62, 0.06);
  pushSprayCluster(-0.75, 5.55, 0.55, 0.72, 14, 0.34, 0.44, 0.05); // Gentle foam lapping over rocky cove sill!
  // Upper waterfall: soft aerated spray around the upper boulder cascade!
  pushSprayCluster(2.58, -5.02, 0.82, 0.56, 18, 0.46, 0.54, 0.08);
  pushSprayCluster(3.45, -4.96, 0.55, 0.48, 12, 0.42, 0.50, 0.07);
  pushSprayCluster(2.85, -4.42, 1.25, 0.64, 20, 0.48, 0.56, 0.05);

  // Animated ballistic waterfall spray & plunge mist particles (zero allocations per frame!)
  const sprayCount = sprayCoords.length / 3;
  const sprayBaseCoords = new Float32Array(sprayCoords);
  const sprayLiveCoords = new Float32Array(sprayCoords);
  const sprayBaseSizes = new Float32Array(spraySizes);
  const sprayLiveSizes = new Float32Array(spraySizes);
  const sprayBaseAlphas = new Float32Array(sprayAlphas);
  const sprayLiveAlphas = new Float32Array(sprayAlphas);
  const sprayPhases = new Float32Array(sprayCount);
  for (let i = 0; i < sprayCount; i++) sprayPhases[i] = rng();

  const sprayGeo = track(new THREE.BufferGeometry());
  const sprayPosAttr = new THREE.BufferAttribute(sprayLiveCoords, 3);
  const spraySizeAttr = new THREE.BufferAttribute(sprayLiveSizes, 1);
  const sprayAlphaAttr = new THREE.BufferAttribute(sprayLiveAlphas, 1);
  sprayGeo.setAttribute('position', sprayPosAttr);
  sprayGeo.setAttribute('aSize', spraySizeAttr);
  sprayGeo.setAttribute('aAlpha', sprayAlphaAttr);

  function updateWaterfallSpray(time: number) {
    for (let i = 0; i < sprayCount; i++) {
      const ph = (sprayPhases[i] + time * 0.85) % 1.0;
      const bx = sprayBaseCoords[i * 3];
      const by = sprayBaseCoords[i * 3 + 1];
      const bz = sprayBaseCoords[i * 3 + 2];
      // Gentle rising mist puff + slight downstream drift with smooth bell alpha!
      sprayLiveCoords[i * 3] = bx + Math.sin(ph * 6.28 + i) * 0.05;
      sprayLiveCoords[i * 3 + 1] = by + Math.sin(ph * Math.PI) * 0.14 - ph * 0.06;
      sprayLiveCoords[i * 3 + 2] = bz + ph * 0.18;
      sprayLiveSizes[i] = sprayBaseSizes[i] * (0.72 + ph * 0.65);
      sprayLiveAlphas[i] = sprayBaseAlphas[i] * (0.35 + 0.65 * Math.sin(ph * Math.PI));
    }
    sprayPosAttr.needsUpdate = true;
    spraySizeAttr.needsUpdate = true;
    sprayAlphaAttr.needsUpdate = true;
  }

  const sprayMat = track(new THREE.ShaderMaterial({
    uniforms: { uMap: { value: textures.smokeSprite } },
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
        if (a < 0.02) discard;
        // Soft sunlit whitewater spray tint (subtle cool aqua edge, bright frothy white core)
        vec3 col = mix(vec3(0.84, 0.93, 0.94), vec3(1.0, 1.0, 0.99), tex.a);
        gl_FragColor = vec4(col, a);
      }
    `,
  }));
  const sprayPoints = new THREE.Points(sprayGeo, sprayMat);
  sprayPoints.name = 'waterfallSpray3D';
  sprayPoints.renderOrder = 4;
  scene.add(sprayPoints);

  const dummy = new THREE.Object3D();

  // =========================================================================
  // 3. OPEN ROCK-RIMMED FRONT-LEFT EDDY POOL (-1.92, 4.45) — 3D Optical Rippled Water!
  // =========================================================================
  const eddyGeo = track(new THREE.CircleGeometry(0.92, 40));
  eddyGeo.rotateX(-Math.PI / 2);
  {
    // Still, deep side pool: no turbulence, pattern coordinates in the pool's own plane.
    const n = eddyGeo.attributes.position.count;
    const eTurb = new Float32Array(n).fill(0.04);
    const eDepth = new Float32Array(n).fill(0.9);
    const eUV = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      eUV[i * 2] = eddyGeo.attributes.position.getX(i) + 11.0;
      eUV[i * 2 + 1] = eddyGeo.attributes.position.getZ(i) + 5.0;
    }
    eddyGeo.setAttribute('aTurb', new THREE.BufferAttribute(eTurb, 1));
    eddyGeo.setAttribute('aDepth', new THREE.BufferAttribute(eDepth, 1));
    eddyGeo.setAttribute('aRiverUV', new THREE.BufferAttribute(eUV, 2));
  }
  const eddyMesh = new THREE.Mesh(eddyGeo, mat);
  eddyMesh.name = 'eddyPoolSurface';
  eddyMesh.position.set(LAYOUT.eddy.x, 0.56, LAYOUT.eddy.z);
  eddyMesh.scale.set(1.12, 1.0, 0.88);
  eddyMesh.receiveShadow = true;
  scene.add(eddyMesh);

  // =========================================================================
  // 4. REALISTIC FRACTURED CLEAVAGE BOULDERS + WORLD-SPACE TRIPLANAR PBR (2 draw calls!)
  // =========================================================================
  // Planar-cleavage angular fractured granite rock (sharp facets, stratified ledges, crisp edges!)
  const rockBaseGeo = track(createFracturedRockGeo(0.28, 777, 3, 0.72));

  // Wet gleaming granite boulders inside waterfalls & splash zone (glossy wet base, dry fractured crest!)
  const wetRockMat = applyTriplanarPBR(
    track(new THREE.MeshStandardMaterial({
      color: 0xd8dfd6,
      map: textures.rockColor,
      bumpMap: textures.rockBump,
      bumpScale: 0.22,
      roughness: 0.46,
      metalness: 0.06,
    })),
    { scale: 1.05, bumpStrength: 0.96, topMoss: 0.32, mossSlope: 0.62, wetY: 0.85, microGrain: 0.34 }
  );

  // Dry pale buff-gray cleaved bank rocks with velvety olive-green moss caps strictly on flat top ledges!
  const bankRockMat = applyTriplanarPBR(
    track(new THREE.MeshStandardMaterial({
      color: 0xf2eee4,
      map: textures.rockColor,
      bumpMap: textures.rockBump,
      bumpScale: 0.22,
      roughness: 0.84,
      metalness: 0.02,
    })),
    { scale: 0.95, bumpStrength: 0.95, topMoss: 0.62, mossSlope: 0.58, wetY: 0.46, microGrain: 0.36, mossColor: [0.18, 0.28, 0.05] }
  );

  const wetRocks: Array<{ pos: THREE.Vector3; rot: THREE.Euler; scl: THREE.Vector3; col: THREE.Color }> = [];
  const bankRocks: Array<{ pos: THREE.Vector3; rot: THREE.Euler; scl: THREE.Vector3; col: THREE.Color }> = [];

  for (const [rx, ry, rz, sx, sy, sz] of WET_ROCKS) {
    wetRocks.push({
      pos: new THREE.Vector3(rx, ry, rz),
      rot: new THREE.Euler(rng() * 0.4, rng() * Math.PI * 2, rng() * 0.4),
      scl: new THREE.Vector3(sx, sy, sz),
      col: new THREE.Color().setHSL(0.18, 0.10, 0.64 + rng() * 0.14),
    });
  }

  // Continuous interlocking mossy pale-limestone rock cove encircling the eddy pool (-1.92, 4.45)
  // + low rocky sill separating calm teal cove from foaming river rapids (matching cove reference crop!)
  const coveRocks = 20;
  for (let i = 0; i < coveRocks; i++) {
    const a = (i / coveRocks) * Math.PI * 2 + (rng() - 0.5) * 0.14;
    const isRiverSide = Math.cos(a) > 0.25 && Math.sin(a) > -0.35; // facing main river rapids -> lower rocky sill
    const radX = (isRiverSide ? 0.96 : 1.06) + (rng() - 0.5) * 0.12;
    const radZ = (isRiverSide ? 0.80 : 0.88) + (rng() - 0.5) * 0.10;
    const rx = LAYOUT.eddy.x + Math.cos(a) * radX;
    const rz = LAYOUT.eddy.z + Math.sin(a) * radZ;
    const baseS = isRiverSide ? (0.78 + rng() * 0.32) : (1.10 + rng() * 0.42);
    const ry = isRiverSide ? (0.52 + rng() * 0.08) : (0.68 + rng() * 0.18);
    bankRocks.push({
      pos: new THREE.Vector3(rx, ry, rz),
      rot: new THREE.Euler((rng() - 0.5) * 0.35, a + rng() * 1.4, (rng() - 0.5) * 0.35),
      scl: new THREE.Vector3(baseS * 1.15, baseS * (isRiverSide ? 0.58 : 0.78), baseS * 1.05),
      col: new THREE.Color().setHSL(0.14 + rng() * 0.06, 0.12 + rng() * 0.10, 0.60 + rng() * 0.20),
    });
    // Second upper terraced limestone shelf behind the back & left cove rim (eliminates bare dirt crater walls!)
    if (!isRiverSide && i % 2 === 0) {
      const rx2 = LAYOUT.eddy.x + Math.cos(a) * (radX + 0.36);
      const rz2 = LAYOUT.eddy.z + Math.sin(a) * (radZ + 0.32);
      const ty2 = getTerrainHeight(rx2, rz2);
      const s2 = 0.95 + rng() * 0.38;
      bankRocks.push({
        pos: new THREE.Vector3(rx2, ty2 - 0.02, rz2),
        rot: new THREE.Euler((rng() - 0.5) * 0.3, a + rng() * 2.0, (rng() - 0.5) * 0.3),
        scl: new THREE.Vector3(s2 * 1.25, s2 * 0.68, s2 * 1.10),
        col: new THREE.Color().setHSL(0.14 + rng() * 0.06, 0.14 + rng() * 0.10, 0.56 + rng() * 0.22),
      });
    }
  }

  // Front river mouth mossy rocks cleanly framing both corners where river meets ceramic plate
  const rimHeroRocks: Array<[number, number, number, number]> = [
    [-2.52, 0.56, 6.75, 1.12],
    [-2.42, 0.42, 7.82, 1.24],
    [-2.12, 0.34, 8.28, 1.15],
    [0.52, 0.52, 6.85, 0.96],
    [0.72, 0.40, 7.88, 1.18],
    [0.88, 0.32, 8.25, 1.12],
  ];
  for (const [rx, ry, rz, s] of rimHeroRocks) {
    bankRocks.push({
      pos: new THREE.Vector3(rx, ry, rz),
      rot: new THREE.Euler(rng() * 0.5, rng() * Math.PI * 2, rng() * 0.5),
      scl: new THREE.Vector3(s * (0.9 + rng() * 0.3), s * (0.65 + rng() * 0.25), s * (0.9 + rng() * 0.3)),
      col: new THREE.Color().setHSL(0.18 + rng() * 0.08, 0.18 + rng() * 0.14, 0.48 + rng() * 0.24),
    });
  }

  // Organic varied smaller mossy bank stones tucked naturally along both riverbanks
  for (let i = 0; i < 96; i++) {
    const t = 0.02 + (i / 95) * 0.95;
    if (Math.abs(t - 0.50) < 0.06) continue;
    curve.getPoint(t, p);
    curve.getTangent(t, tan);
    tan.y = 0;
    tan.normalize();
    side.set(-tan.z, 0, tan.x);
    const sHere = getRiverSample(p.x, p.z);
    const dir = i % 2 === 0 ? 1 : -1;
    const offset = sHere.halfWidth * (0.94 + rng() * 0.38) * dir;
    const rx = p.x + side.x * offset;
    const rz = p.z + side.z * offset;
    if (Math.hypot(rx, rz) > 8.45) continue;
    const ty = getTerrainHeight(rx, rz);
    // Smaller, more natural varied rock sizes so banks look organic rather than lined with big round boulders!
    const sc = 0.36 + rng() * 0.56;
    bankRocks.push({
      pos: new THREE.Vector3(rx, Math.max(sHere.waterY - 0.02, ty - 0.06), rz),
      rot: new THREE.Euler(rng() * 0.8, rng() * Math.PI * 2, rng() * 0.8),
      scl: new THREE.Vector3(sc * (0.85 + rng() * 0.45), sc * (0.55 + rng() * 0.32), sc * (0.85 + rng() * 0.45)),
      col: new THREE.Color().setHSL(0.19 + rng() * 0.08, 0.18 + rng() * 0.18, 0.42 + rng() * 0.26),
    });
  }

  const wetInst = new THREE.InstancedMesh(rockBaseGeo, wetRockMat, wetRocks.length);
  wetInst.name = 'waterfallWetBoulders';
  wetInst.castShadow = true;
  wetInst.receiveShadow = true;
  wetRocks.forEach((rt, idx) => {
    dummy.position.copy(rt.pos);
    dummy.rotation.copy(rt.rot);
    dummy.scale.copy(rt.scl);
    dummy.updateMatrix();
    wetInst.setMatrixAt(idx, dummy.matrix);
    wetInst.setColorAt(idx, rt.col);
  });
  wetInst.instanceMatrix.needsUpdate = true;
  if (wetInst.instanceColor) wetInst.instanceColor.needsUpdate = true;

  const bankInst = new THREE.InstancedMesh(rockBaseGeo, bankRockMat, bankRocks.length);
  bankInst.name = 'riverbankStones';
  bankInst.castShadow = true;
  bankInst.receiveShadow = true;
  bankRocks.forEach((rt, idx) => {
    dummy.position.copy(rt.pos);
    dummy.rotation.copy(rt.rot);
    dummy.scale.copy(rt.scl);
    dummy.updateMatrix();
    bankInst.setMatrixAt(idx, dummy.matrix);
    bankInst.setColorAt(idx, rt.col);
  });
  bankInst.instanceMatrix.needsUpdate = true;
  if (bankInst.instanceColor) bankInst.instanceColor.needsUpdate = true;

  scene.add(wetInst, bankInst);

  return {
    update: (time: number) => {
      updateWaterfallSpray(time);
    },
  };
}
