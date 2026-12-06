import * as THREE from 'three';
import { fbm2D, mulberry32, ridged2D } from './noise';
import { getTerrainHeight } from './terrain';
import { applyGroundBlend } from './triplanarPBR';
import { hotSection } from '../dev/hotSection';

type TrackFn = <T extends { dispose(): void }>(res: T) => T;

function createAgedTerracottaMaps(track: TrackFn) {
  const size = 512;
  const albedo = new Uint8Array(size * size * 4);
  const rough = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const macro = fbm2D(u * 4.5 + 1.3, v * 4.5 - 2.1, 4);
      const mid = fbm2D(u * 14.0 + 5.7, v * 14.0 + 3.2, 4);
      const grain = fbm2D(u * 52.0, v * 52.0, 2);

      const wheel = Math.sin(v * Math.PI * 34.0 + macro * 2.2) * 0.5 + 0.5;

      const crackN = ridged2D(u * 7.5 + macro * 0.4, v * 6.5 - 1.4, 3);
      const crack = Math.pow(Math.max(0, (crackN - 0.72) / 0.28), 2.2);

      const mossN = fbm2D(u * 9.0 - 3.4, v * 9.0 + 6.1, 4);
      const mossMask = Math.max(0, Math.min(1, (mossN - 0.54) * 3.8)) * (1.0 - v * 0.45);

      const mineral = Math.max(0, (macro - 0.55) * 2.2);
      const soil = Math.max(0, 1.0 - v * 1.9) * (0.55 + mid * 0.45);

      let r = 0.43 + macro * 0.12 + mid * 0.06 + grain * 0.04 + mineral * 0.11;
      let g = 0.27 + macro * 0.08 + mid * 0.05 + grain * 0.03 + mineral * 0.10;
      let b = 0.18 + macro * 0.05 + mid * 0.04 + grain * 0.02 + mineral * 0.09;

      r = r * (1 - soil * 0.45) + 0.24 * soil * 0.45;
      g = g * (1 - soil * 0.45) + 0.19 * soil * 0.45;
      b = b * (1 - soil * 0.45) + 0.13 * soil * 0.45;

      r = r * (1 - mossMask * 0.65) + 0.22 * mossMask * 0.65;
      g = g * (1 - mossMask * 0.65) + 0.28 * mossMask * 0.65;
      b = b * (1 - mossMask * 0.65) + 0.15 * mossMask * 0.65;

      const crackDark = 1.0 - crack * 0.55;
      r *= crackDark;
      g *= crackDark;
      b *= crackDark;

      const rf = Math.min(0.98, Math.max(0.84, 0.90 + grain * 0.06 + soil * 0.06 + mossMask * 0.05));

      const i = y * size + x;
      const p = i * 4;
      albedo[p] = Math.round(Math.min(1, Math.max(0, r)) * 255);
      albedo[p + 1] = Math.round(Math.min(1, Math.max(0, g)) * 255);
      albedo[p + 2] = Math.round(Math.min(1, Math.max(0, b)) * 255);
      albedo[p + 3] = 255;

      const rv = Math.round(rf * 255);
      rough[p] = rv;
      rough[p + 1] = rv;
      rough[p + 2] = rv;
      rough[p + 3] = 255;

      heights[i] =
        0.5 + wheel * 0.12 + mid * 0.18 + grain * 0.14 + mossMask * 0.12 - crack * 0.35;
    }
  }

  return buildTexturesFromBuffers(size, albedo, rough, heights, 2.2, track);
}

function createStampedCoinMaps(track: TrackFn) {
  const size = 128;
  const albedo = new Uint8Array(size * size * 4);
  const rough = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = 1 - y / Math.max(1, size - 1);
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const dx = (u - 0.5) * 2;
      const dy = (v - 0.5) * 2;
      const dist = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx);

      const outerRim = dist > 0.78 && dist < 0.96 ? 1.0 : 0.0;
      const beads =
        dist > 0.68 && dist < 0.78
          ? Math.max(0, Math.sin(angle * 24) * 0.5 + 0.5) * 0.65
          : 0.0;
      const emblem =
        dist < 0.44
          ? Math.max(0, 1.0 - dist / 0.44) *
            (0.65 + 0.35 * Math.cos(angle * 4 + fbm2D(u * 6, v * 6, 2) * 1.5))
          : 0.0;
      const scratch = fbm2D(u * 26 + 1.7, v * 26 - 3.1, 3);

      const relief = Math.min(1, outerRim * 0.85 + beads * 0.5 + emblem * 0.7);
      const patina = 0.72 + relief * 0.34 + (scratch - 0.5) * 0.12;

      const i = y * size + x;
      const p = i * 4;
      albedo[p] = Math.round(Math.min(255, Math.max(0, 244 * patina)));
      albedo[p + 1] = Math.round(Math.min(255, Math.max(0, 192 * patina)));
      albedo[p + 2] = Math.round(Math.min(255, Math.max(0, 68 * patina)));
      albedo[p + 3] = 255;

      const rf = Math.min(0.55, Math.max(0.2, 0.42 - relief * 0.18 + (scratch - 0.5) * 0.1));
      const rv = Math.round(rf * 255);
      rough[p] = rv;
      rough[p + 1] = rv;
      rough[p + 2] = rv;
      rough[p + 3] = 255;

      heights[i] = 0.3 + relief * 0.6 + scratch * 0.08;
    }
  }

  return buildTexturesFromBuffers(size, albedo, rough, heights, 2.0, track);
}

function buildTexturesFromBuffers(
  size: number,
  albedo: Uint8Array,
  rough: Uint8Array,
  heights: Float32Array,
  strength: number,
  track: TrackFn,
) {
  const normal = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const dx = (heights[y * size + xp] - heights[y * size + xm]) * strength;
      const dy = (heights[yp * size + x] - heights[ym * size + x]) * strength;
      const invLen = 1 / Math.hypot(-dx, -dy, 1);
      const p = (y * size + x) * 4;
      normal[p] = Math.round((-dx * invLen * 0.5 + 0.5) * 255);
      normal[p + 1] = Math.round((-dy * invLen * 0.5 + 0.5) * 255);
      normal[p + 2] = Math.round((invLen * 0.5 + 0.5) * 255);
      normal[p + 3] = 255;
    }
  }

  const wrap = (tex: THREE.DataTexture, srgb = false) => {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return track(tex);
  };

  return {
    map: wrap(new THREE.DataTexture(albedo, size, size), true),
    roughnessMap: wrap(new THREE.DataTexture(rough, size, size)),
    normalMap: wrap(new THREE.DataTexture(normal, size, size)),
  };
}

function groundNormalAt(x: number, z: number): THREE.Vector3 {
  const eps = 0.08;
  const hx = getTerrainHeight(x - eps, z) - getTerrainHeight(x + eps, z);
  const hz = getTerrainHeight(x, z - eps) - getTerrainHeight(x, z + eps);
  return new THREE.Vector3(hx, 2 * eps, hz).normalize();
}

export function buildGoldJar(scene: THREE.Scene, track: TrackFn): THREE.Group {
  const section = import.meta.hot ? hotSection<typeof import('./goldJar')>('goldJar', track, false, false) : undefined;
  const wrapper = buildGoldJarSection(section ? section.track : track);
  scene.add(wrapper);
  if (import.meta.hot && section) {
    section.built(wrapper, async (mod, own) => ({
      root: mod.buildGoldJarSection(own),
      apply() {},
    }));
  }
  return wrapper;
}

export function buildGoldJarSection(track: TrackFn): THREE.Group {
  const rng = mulberry32(5521);
  const pebbleRng = mulberry32(9104);

  const wrapper = new THREE.Group();
  wrapper.name = 'goldJar';

  const jar = new THREE.Group();
  jar.name = 'goldJarBody';

  // Nestled in the open dirt patch away from the stepping stone rock
  const tx = 5.42;
  const tz = 0.08;
  const gy = getTerrainHeight(tx, tz);

  const camAngle = Math.atan2(5.89 - tx, 0.597 - tz);
  jar.position.set(tx, gy - 0.102, tz);
  jar.rotation.set(0, camAngle + 1.18, 0);

  const spillDir = new THREE.Vector3(5.65 - tx, 0, 0.42 - tz).normalize();
  const tiltAxis = new THREE.Vector3(0, 1, 0).cross(spillDir).normalize();
  jar.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(tiltAxis, 0.68));

  const clayMaps = createAgedTerracottaMaps(track);
  const jarMat = track(
    new THREE.MeshStandardMaterial({
      map: clayMaps.map,
      roughnessMap: clayMaps.roughnessMap,
      normalMap: clayMaps.normalMap,
      roughness: 1.0,
      metalness: 0.02,
      envMapIntensity: 0.32,
    }),
  );
  applyGroundBlend(jarMat, { height: 0.14, strength: 0.78, moss: 0.45, grain: 0.35 });

  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0.0, 0.0),
    new THREE.Vector2(0.052, 0.0),
    new THREE.Vector2(0.056, 0.012),
    new THREE.Vector2(0.072, 0.042),
    new THREE.Vector2(0.087, 0.085),
    new THREE.Vector2(0.084, 0.125),
    new THREE.Vector2(0.065, 0.155),
    new THREE.Vector2(0.060, 0.168),
    new THREE.Vector2(0.072, 0.180),
    new THREE.Vector2(0.070, 0.188),
    new THREE.Vector2(0.058, 0.186),
    new THREE.Vector2(0.052, 0.166),
    new THREE.Vector2(0.064, 0.132),
  ];
  const jarGeo = track(new THREE.LatheGeometry(pts, 32));
  jarGeo.computeVertexNormals();
  const jarMesh = new THREE.Mesh(jarGeo, jarMat);
  jarMesh.castShadow = true;
  jarMesh.receiveShadow = true;
  jar.add(jarMesh);

  for (const side of [-1, 1]) {
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.064, 0.156, 0),
      new THREE.Vector3(side * 0.094, 0.148, 0),
      new THREE.Vector3(side * 0.098, 0.118, 0),
      new THREE.Vector3(side * 0.082, 0.098, 0),
    ]);
    const hGeo = track(new THREE.TubeGeometry(curve, 14, 0.0085, 8, false));
    const hMesh = new THREE.Mesh(hGeo, jarMat);
    hMesh.castShadow = true;
    hMesh.receiveShadow = true;
    jar.add(hMesh);
  }

  // Stamped antique gold coin materials
  const coinMaps = createStampedCoinMaps(track);
  const coinMat = track(
    new THREE.MeshStandardMaterial({
      map: coinMaps.map,
      roughnessMap: coinMaps.roughnessMap,
      normalMap: coinMaps.normalMap,
      roughness: 1.0,
      metalness: 0.82,
      envMapIntensity: 1.15,
    }),
  );

  const darkBedMat = track(
    new THREE.MeshStandardMaterial({
      map: coinMaps.map,
      roughnessMap: coinMaps.roughnessMap,
      normalMap: coinMaps.normalMap,
      color: new THREE.Color('#7a5c22'),
      roughness: 1.0,
      metalness: 0.72,
      envMapIntensity: 0.65,
    }),
  );

  // Packed tarnished-gold coin bed seated snugly inside the neck
  const moundGeo = track(new THREE.SphereGeometry(0.056, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55));
  const pos = moundGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const bump = fbm2D(x * 38 + 3.1, z * 38 - 1.7, 3) * 0.008;
    pos.setXYZ(i, x, y * 0.58 + bump, z);
  }
  moundGeo.computeVertexNormals();
  const mound = new THREE.Mesh(moundGeo, darkBedMat);
  mound.position.y = 0.146;
  mound.scale.set(1.06, 0.75, 1.06);
  mound.castShadow = true;
  mound.receiveShadow = true;
  jar.add(mound);

  // Non-overlapping layered coin packing inside the jar mouth
  const coinR = 0.0092;
  const coinH = 0.0022;
  const coinGeo = track(new THREE.CylinderGeometry(coinR, coinR, coinH, 16));

  const placed: {
    x: number;
    y: number;
    z: number;
    rx: number;
    ry: number;
    rz: number;
    s: number;
    tint: number;
  }[] = [];

  const layers = [
    { y: 0.158, maxR: 0.052, target: 18, tilt: 0.14 },
    { y: 0.162, maxR: 0.050, target: 18, tilt: 0.18 },
    { y: 0.166, maxR: 0.047, target: 16, tilt: 0.20 },
    { y: 0.170, maxR: 0.042, target: 14, tilt: 0.22 },
    { y: 0.174, maxR: 0.034, target: 10, tilt: 0.24 },
    { y: 0.178, maxR: 0.022, target: 6, tilt: 0.22 },
  ];

  const minDist = coinR * 1.92;
  for (const layer of layers) {
    const layerPts: { x: number; z: number }[] = [];
    let attempts = 0;
    while (layerPts.length < layer.target && attempts < 220) {
      attempts++;
      const r = Math.sqrt(rng()) * layer.maxR;
      const a = rng() * Math.PI * 2;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;

      let ok = true;
      for (const p of layerPts) {
        if (Math.hypot(p.x - x, p.z - z) < minDist) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;

      layerPts.push({ x, z });
      const dome = (1 - (r / 0.055) ** 2) * 0.004;
      placed.push({
        x,
        y: layer.y + dome + (rng() - 0.5) * 0.0012,
        z,
        rx: (rng() - 0.5) * layer.tilt * 2,
        ry: rng() * Math.PI * 2,
        rz: (rng() - 0.5) * layer.tilt * 2,
        s: 0.92 + rng() * 0.16,
        tint: rng(),
      });
    }
  }

  // Non-overlapping spilled coins lying flush with the terrain normal right under the tilted lip
  jar.updateMatrixWorld(true);
  const invJar = jar.matrixWorld.clone().invert();
  const invJarQuat = jar.getWorldQuaternion(new THREE.Quaternion()).invert();
  const mouthWorld = new THREE.Vector3(0, 0.175, 0).applyMatrix4(jar.matrixWorld);
  const baseAngle = Math.atan2(spillDir.z, spillDir.x);

  const spilledPts: { x: number; z: number }[] = [];
  const spilled: {
    localPos: THREE.Vector3;
    localQuat: THREE.Quaternion;
    s: number;
    tint: number;
  }[] = [];
  const upVec = new THREE.Vector3(0, 1, 0);
  let sAttempts = 0;
  while (spilled.length < 8 && sAttempts < 140) {
    sAttempts++;
    const t = spilled.length / 7;
    const a = baseAngle + (rng() - 0.5) * 1.3;
    const dist = 0.014 + t * 0.048 + rng() * 0.014;
    const wx = mouthWorld.x + Math.cos(a) * dist;
    const wz = mouthWorld.z + Math.sin(a) * dist;

    let ok = true;
    for (const p of spilledPts) {
      if (Math.hypot(p.x - wx, p.z - wz) < coinR * 2.15) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    spilledPts.push({ x: wx, z: wz });

    const wy = getTerrainHeight(wx, wz) + coinH * 0.52;
    const localPos = new THREE.Vector3(wx, wy, wz).applyMatrix4(invJar);

    const gn = groundNormalAt(wx, wz);
    const worldQuat = new THREE.Quaternion().setFromUnitVectors(upVec, gn);
    worldQuat.multiply(new THREE.Quaternion().setFromAxisAngle(upVec, rng() * Math.PI * 2));
    const localQuat = invJarQuat.clone().multiply(worldQuat);

    spilled.push({
      localPos,
      localQuat,
      s: 0.92 + rng() * 0.16,
      tint: rng(),
    });
  }

  const total = placed.length + spilled.length;
  const coins = new THREE.InstancedMesh(coinGeo, coinMat, total);
  coins.castShadow = true;
  coins.receiveShadow = true;

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();

  for (let i = 0; i < placed.length; i++) {
    const c = placed[i];
    dummy.position.set(c.x, c.y, c.z);
    dummy.rotation.set(c.rx, c.ry, c.rz);
    dummy.scale.set(c.s, 1, c.s);
    dummy.updateMatrix();
    coins.setMatrixAt(i, dummy.matrix);
    color.setHSL(0.11 + (c.tint - 0.5) * 0.02, 0.18, 0.86 + c.tint * 0.14);
    coins.setColorAt(i, color);
  }

  for (let i = 0; i < spilled.length; i++) {
    const idx = placed.length + i;
    const c = spilled[i];
    dummy.position.copy(c.localPos);
    dummy.quaternion.copy(c.localQuat);
    dummy.scale.set(c.s, 1, c.s);
    dummy.updateMatrix();
    coins.setMatrixAt(idx, dummy.matrix);
    color.setHSL(0.11 + (c.tint - 0.5) * 0.02, 0.18, 0.84 + c.tint * 0.14);
    coins.setColorAt(idx, color);
  }

  coins.instanceMatrix.needsUpdate = true;
  if (coins.instanceColor) coins.instanceColor.needsUpdate = true;
  jar.add(coins);
  wrapper.add(jar);

  // Small weathered pebbles nestled around the buried seam
  const pebbleMat = track(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#6b5b49'),
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.3,
    }),
  );
  applyGroundBlend(pebbleMat, { height: 0.04, strength: 0.75, moss: 0.35 });

  const pebbleGeo = track(new THREE.DodecahedronGeometry(0.018, 1));
  for (let i = 0; i < 6; i++) {
    const a = pebbleRng() * Math.PI * 2;
    const dist = 0.072 + pebbleRng() * 0.035;
    const px = tx + Math.cos(a) * dist;
    const pz = tz + Math.sin(a) * dist;
    const py = getTerrainHeight(px, pz) - 0.004;
    const p = new THREE.Mesh(pebbleGeo, pebbleMat);
    p.position.set(px, py, pz);
    p.scale.set(0.8 + pebbleRng() * 0.8, 0.45 + pebbleRng() * 0.3, 0.7 + pebbleRng() * 0.7);
    p.rotation.set(pebbleRng() * Math.PI, pebbleRng() * Math.PI, pebbleRng() * Math.PI);
    p.castShadow = true;
    p.receiveShadow = true;
    wrapper.add(p);
  }

  return wrapper;
}

if (import.meta.hot) {
  const hot = import.meta.hot;
  import.meta.hot.accept((next) => {
    void import('../dev/hotSection').then((s) => s.updateSection('goldJar', next, true, (why) => hot.invalidate(why)));
  });
}
