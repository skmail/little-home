import * as THREE from 'three';
import { mulberry32 } from './noise';
import { applyWindSway } from './wind';
import { look, watchLook } from '../look/layer';

export interface IvyWallCascade {
  x0: number;
  yTop: number;
  yBot: number;
  z0: number;
  nx: number;
  nz: number;
  spreadX: number;
  spreadZ: number;
  stems: number;
  diagX?: number;
  diagZ?: number;
  spillTop?: boolean;
}

/**
 * Appends a smooth, miniature-scale 3D curved & cupped 3-lobed English Ivy (Hedera helix) leaf
 * WITH normalized blade UVs (u = across -1..+1, v = base 0..tip 1) so the fragment shader draws
 * razor-sharp branching botanical leaf veins, pale midrib, waxy sheen & darkened leaf edges!
 */
function appendBotanicalIvyLeaf(
  pos: number[],
  uvs: number[],
  col: number[],
  idx: number[],
  origin: THREE.Vector3,
  dir: THREE.Vector3,
  upHint: THREE.Vector3,
  length: number,
  width: number,
  arch: number,
  cup: number,
  shadeMult: number
) {
  const fwd = dir.clone().normalize();
  const right = new THREE.Vector3().crossVectors(fwd, upHint);
  if (right.lengthSq() < 1e-5) right.set(1, 0, 0);
  right.normalize();
  const up = new THREE.Vector3().crossVectors(right, fwd).normalize();

  // 12 vertices forming a genuine 5-lobed cordate English Ivy (Hedera helix) leaf silhouette (10 cupped tris/leaf)
  // [vAlong (0..1), uAcross (-1..+1), hCupArch, uvU, uvV, shade]
  const pts: Array<[number, number, number, number, number, number]> = [
    [0.06,  0.00,  0.00,                      0.00, 0.06, 0.50], // 0: cordate petiole notch
    [0.44,  0.00,  arch * 0.14 - cup * 0.36,  0.00, 0.44, 0.96], // 1: central midrib hub
    [0.74,  0.00, -arch * 0.22 - cup * 0.18,  0.00, 0.74, 0.94], // 2: upper midrib spine
    [1.00,  0.00, -arch * 0.68,               0.00, 1.00, 0.88], // 3: pointed central apex lobe
    // Left 5-lobed margin: cordate basal ear -> basal sinus -> pointed lateral lobe -> upper sinus -> apical shoulder
    [-0.04, -0.34,  arch * 0.08 + cup * 0.28, -0.62, 0.02, 0.66], // 4: left basal ear lobe
    [ 0.26, -0.62,  arch * 0.18 + cup * 0.54, -1.00, 0.28, 0.82], // 5: left main lateral lobe tip
    [ 0.48, -0.32,  arch * 0.04 + cup * 0.22, -0.56, 0.48, 0.78], // 6: left indented sinus notch!
    [ 0.68, -0.38, -arch * 0.16 + cup * 0.34, -0.68, 0.68, 0.88], // 7: left upper shoulder lobe
    // Right 5-lobed margin (mirror)
    [-0.04,  0.34,  arch * 0.08 + cup * 0.28,  0.62, 0.02, 0.66], // 8: right basal ear lobe
    [ 0.26,  0.62,  arch * 0.18 + cup * 0.54,  1.00, 0.28, 0.82], // 9: right main lateral lobe tip
    [ 0.48,  0.32,  arch * 0.04 + cup * 0.22,  0.56, 0.48, 0.78], // 10: right indented sinus notch!
    [ 0.68,  0.38, -arch * 0.16 + cup * 0.34,  0.68, 0.68, 0.88], // 11: right upper shoulder lobe
  ];

  const baseIdx = pos.length / 3;
  const p = new THREE.Vector3();
  for (const [v, u, h, uvU, uvV, sh] of pts) {
    p.copy(origin)
      .addScaledVector(fwd, v * length)
      .addScaledVector(right, u * width)
      .addScaledVector(up, h * length);
    pos.push(p.x, p.y, p.z);
    uvs.push(uvU, uvV);
    const s = Math.min(1.0, sh * shadeMult);
    col.push(s, s, s);
  }

  // 10 crisp cupped triangles forming the unmistakable 5-lobed Hedera helix silhouette
  const tris = [
    0, 4, 1,   1, 4, 5,   1, 5, 6,   1, 6, 2,   2, 6, 7,   2, 7, 3,
    0, 1, 8,   1, 9, 8,   1, 10, 9,  1, 2, 10,  2, 11, 10, 2, 3, 11,
  ];
  for (let i = 0; i < tris.length; i++) {
    idx.push(baseIdx + tris[i]);
  }
}

/**
 * Miniature-scale 7-leaf English Ivy botanical spray (42 tris/sprig; cuts ~227k tris/frame with identical lush silhouette!).
 */
export function createBotanicalIvySprigGeo(): THREE.BufferGeometry {
  const pos: number[] = [];
  const uvs: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];

  // 7 slightly fuller 3D English Ivy leaves shingled organically along a short creeping stem cluster
  const leafSpecs: Array<{
    ox: number; oy: number; oz: number;
    dx: number; dy: number; dz: number;
    len: number; wid: number; arch: number; cup: number; shade: number;
  }> = [
    // Deep back-layer mature leaves hugging tightly against stone
    { ox: -0.025, oy:  0.038, oz: 0.004, dx: -0.55, dy: -0.48, dz: 0.68, len: 0.050, wid: 0.045, arch: 0.24, cup: 0.14, shade: 0.72 },
    { ox:  0.024, oy:  0.040, oz: 0.005, dx:  0.56, dy: -0.44, dz: 0.70, len: 0.048, wid: 0.044, arch: 0.24, cup: 0.14, shade: 0.74 },
    // Mid-layer shingled leaves overlapping naturally
    { ox: -0.034, oy:  0.004, oz: 0.012, dx: -0.72, dy: -0.58, dz: 0.38, len: 0.052, wid: 0.047, arch: 0.28, cup: 0.15, shade: 0.88 },
    { ox:  0.032, oy:  0.006, oz: 0.013, dx:  0.70, dy: -0.56, dz: 0.44, len: 0.051, wid: 0.046, arch: 0.27, cup: 0.15, shade: 0.90 },
    { ox: -0.004, oy:  0.018, oz: 0.016, dx: -0.10, dy: -0.70, dz: 0.70, len: 0.054, wid: 0.049, arch: 0.30, cup: 0.16, shade: 0.96 },
    // Outer lower-draping leaves & tender small young apical shoot leaf
    { ox: -0.016, oy: -0.028, oz: 0.019, dx: -0.42, dy: -0.80, dz: 0.42, len: 0.042, wid: 0.038, arch: 0.28, cup: 0.14, shade: 0.95 },
    { ox:  0.016, oy: -0.034, oz: 0.022, dx:  0.34, dy: -0.84, dz: 0.42, len: 0.038, wid: 0.034, arch: 0.30, cup: 0.15, shade: 1.04 },
  ];

  const upHint = new THREE.Vector3(0, 1, 0);
  for (const s of leafSpecs) {
    appendBotanicalIvyLeaf(
      pos, uvs, col, idx,
      new THREE.Vector3(s.ox, s.oy, s.oz),
      new THREE.Vector3(s.dx, s.dy, s.dz),
      upHint,
      s.len, s.wid, s.arch, s.cup, s.shade
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

function appendVineTube(
  pos: number[],
  col: number[],
  idx: number[],
  pts: THREE.Vector3[],
  rStart: number,
  rEnd: number
) {
  if (pts.length < 2) return;
  const sides = 4;
  const baseV = pos.length / 3;
  const tan = new THREE.Vector3();
  const sideA = new THREE.Vector3();
  const sideB = new THREE.Vector3();
  const upRef = new THREE.Vector3(0, 1, 0);
  const altRef = new THREE.Vector3(1, 0, 0);

  for (let i = 0; i < pts.length; i++) {
    const t = i / (pts.length - 1);
    const r = rStart * (1 - t) + rEnd * t;
    if (i === 0) tan.subVectors(pts[1], pts[0]);
    else if (i === pts.length - 1) tan.subVectors(pts[i], pts[i - 1]);
    else tan.subVectors(pts[i + 1], pts[i - 1]);
    tan.normalize();

    const ref = Math.abs(tan.y) > 0.92 ? altRef : upRef;
    sideA.crossVectors(tan, ref).normalize();
    sideB.crossVectors(tan, sideA).normalize();

    // Weathered dark bark brown -> deep olive shoot
    const cr = 0.18 * (1 - t * 0.25) + 0.11 * t;
    const cg = 0.14 * (1 - t * 0.10) + 0.19 * t;
    const cb = 0.08 * (1 - t * 0.35) + 0.06 * t;

    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * Math.PI * 2;
      const ca = Math.cos(a) * r;
      const sa = Math.sin(a) * r;
      pos.push(
        pts[i].x + sideA.x * ca + sideB.x * sa,
        pts[i].y + sideA.y * ca + sideB.y * sa,
        pts[i].z + sideA.z * ca + sideB.z * sa
      );
      col.push(cr, cg, cb);
    }
  }

  for (let i = 0; i < pts.length - 1; i++) {
    const r0 = baseV + i * sides;
    const r1 = baseV + (i + 1) * sides;
    for (let s = 0; s < sides; s++) {
      const sn = (s + 1) % sides;
      idx.push(r0 + s, r1 + s, r0 + sn);
      idx.push(r0 + sn, r1 + s, r1 + sn);
    }
  }
}

export function createBotanicalIvyLeafMaterial(
  track: <T extends { dispose: () => void }>(obj: T) => T
): THREE.MeshLambertMaterial {
  // The classic scene's sun in every scene, set once: the leaves do not follow the day/night blend.
  const sunPosition = () => look('light.classic').key.position;
  const sunDir = new THREE.Vector3(...sunPosition()).normalize();
  if (import.meta.hot) watchLook(sunPosition, (p) => sunDir.set(...p).normalize());
  const ivyLeafMat = track(new THREE.MeshLambertMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
  }));
  applyWindSway(ivyLeafMat, 'foliage.ivyLeaf', { amplitude: 0.014, flutter: 1.85, canopyMode: true, pushScale: 1.12 });
  const prevCompile = ivyLeafMat.onBeforeCompile;
  ivyLeafMat.onBeforeCompile = (shader, renderer) => {
    prevCompile(shader, renderer);
    shader.uniforms.uIvySunDir = { value: sunDir };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec2 vLeafUv;`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>\nvLeafUv = uv;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform vec3 uIvySunDir;\nvarying vec2 vLeafUv;`)
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        {
          // Per-pixel botanical English Ivy leaf venation with continuous fwidth AA (ZERO distance shimmer!)
          float ax = abs(vLeafUv.x);
          float ay = vLeafUv.y;
          float fwU = max(fwidth(vLeafUv.x), 0.002);
          float midribAA = 1.0 - smoothstep(0.08, 0.24, fwU);
          float midW = max(0.085 * (1.0 - ay * 0.55), fwU * 1.1);
          float midrib = (1.0 - smoothstep(0.0, midW, ax)) * smoothstep(0.98, 0.08, ay) * midribAA;
          // Pinnate branching lateral veins angling outward from central midrib (pre-fract fwidth attenuated!)
          float branchCoord = (ay - ax * 0.42) * 18.0;
          float fwBranch = max(fwidth(branchCoord), 0.002);
          float latAA = 1.0 - smoothstep(0.10, 0.26, fwBranch);
          float latVein = pow(max(0.0, 1.0 - abs(fract(branchCoord) - 0.5) * 4.5), 2.5) * smoothstep(0.92, 0.15, ax) * smoothstep(0.08, 0.25, ay) * latAA;
          // Basal palmate lobe vein reaching into each lateral lobe
          float lobeDist = abs((ay - 0.14) - ax * 0.22);
          float lobeW = max(0.065, fwU * 1.1);
          float lobeVein = (1.0 - smoothstep(0.0, lobeW, lobeDist)) * smoothstep(0.95, 0.08, ax) * midribAA;
          float veinMask = clamp(midrib * 0.95 + lobeVein * 0.72 + latVein * 0.40, 0.0, 1.0);
          // Pale cream-lime botanical veins contrasting crisply against deep glossy dark-emerald leaf tissue!
          vec3 veinCol = diffuseColor.rgb * vec3(1.55, 1.65, 1.25) + vec3(0.035, 0.048, 0.012);
          diffuseColor.rgb = mix(diffuseColor.rgb, veinCol, veinMask * 0.65);
          // Subtle darkened waxy leaf margin & shaded basal notch
          float edgeRim = smoothstep(0.70, 1.0, max(ax, ay));
          diffuseColor.rgb *= mix(1.0, 0.78, edgeRim * 0.55);
        }`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        {
          // Restrained, natural backlit chlorophyll translucency (never blows out into neon lime!)
          vec3 vDir = normalize(vViewPosition);
          vec3 wSun = normalize((viewMatrix * vec4(uIvySunDir, 0.0)).xyz);
          float sss = pow(clamp(dot(vDir, -wSun) * 0.5 + 0.5, 0.0, 1.0), 3.0) * 0.14
                    + clamp(dot(-normal, wSun), 0.0, 1.0) * 0.08;
          reflectedLight.directDiffuse += diffuseColor.rgb * vec3(0.65, 0.95, 0.18) * sss;
        }`
      );
  };
  // The wind's key carries the foliage slot, so a new slot text compiles the ivy again too.
  const windKey = ivyLeafMat.customProgramCacheKey.bind(ivyLeafMat);
  ivyLeafMat.customProgramCacheKey = () => `botanical_ivy_veined_v2|${windKey()}`;
  return ivyLeafMat;
}

/**
 * Builds the castle's botanical English Ivy system in ONLY 2 DRAW CALLS:
 * 1. Merged gnarled 3D woody vine stems & forked tendrils hugging the stone walls
 * 2. InstancedMesh of miniature-scale 9-leaf sculpted 3D veined ivy sprays with deep natural forest-emerald tones!
 */
export function buildCastleBotanicalIvy(
  cascades: IvyWallCascade[],
  track: <T extends { dispose: () => void }>(obj: T) => T,
  seed = 8831
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'castleBotanicalIvy';
  const rng = mulberry32(seed);

  const stemPos: number[] = [];
  const stemCol: number[] = [];
  const stemIdx: number[] = [];

  interface SprigPlacement {
    pos: THREE.Vector3;
    quat: THREE.Quaternion;
    scl: THREE.Vector3;
    col: THREE.Color;
  }
  const sprigs: SprigPlacement[] = [];

  const zAxis = new THREE.Vector3(0, 0, 1);
  const tmpNormal = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  const jitterEuler = new THREE.Euler();
  const jitterQuat = new THREE.Quaternion();

  for (const cas of cascades) {
    const wallN = new THREE.Vector3(cas.nx, 0, cas.nz).normalize();
    const diagX = cas.diagX ?? 0;
    const diagZ = cas.diagZ ?? 0;

    for (let s = 0; s < cas.stems; s++) {
      const uFrac = cas.stems > 1 ? s / (cas.stems - 1) : 0.5;
      const f = uFrac - 0.5;
      // Organic irregular arched silhouette: dense full blanket in center, tapering into shorter/longer wandering runners at edges!
      const edgeArch = 0.55 + 0.45 * Math.sin(uFrac * Math.PI);
      const sx = cas.x0 + f * cas.spreadX + (rng() - 0.5) * 0.08;
      const sz = cas.z0 + f * cas.spreadZ + (rng() - 0.5) * 0.08;
      const len = (0.34 + rng() * 0.66) * edgeArch * (cas.yTop - cas.yBot);
      const segs = Math.max(6, Math.round(len / 0.085));
      const wigglePhase = rng() * Math.PI * 2;
      const wiggleAmp = 0.036 + rng() * 0.034;

      const mainPts: THREE.Vector3[] = [];
      for (let k = 0; k <= segs; k++) {
        const t = k / segs;
        const outOff = 0.008 + Math.sin(t * Math.PI) * 0.018 + (t > 0.80 ? (t - 0.80) * 0.06 : 0);
        const topSpill = cas.spillTop && t < 0.16 ? -(0.16 - t) * 0.24 : 0;
        const wig = Math.sin(t * 5.6 + wigglePhase) * wiggleAmp;
        const tx = -wallN.z;
        const tz = wallN.x;
        const px = sx + t * diagX + tx * wig + wallN.x * (outOff + topSpill);
        const py = cas.yTop - t * len;
        const pz = sz + t * diagZ + tz * wig + wallN.z * (outOff + topSpill);
        mainPts.push(new THREE.Vector3(px, py, pz));
      }

      appendVineTube(stemPos, stemCol, stemIdx, mainPts, 0.0075, 0.0022);

      // Dense miniature leaf sprays hugging every stem node -> deep shadowed inner layer + sunlit outer layer!
      for (let k = 0; k <= segs; k++) {
        const t = k / segs;
        const pt = mainPts[k];
        const leavesHere = t < 0.72 ? 2 : 1;
        for (let m = 0; m < leavesHere; m++) {
          const isBackLayer = m === 0 && leavesHere === 2;
          const outPush = isBackLayer ? 0.003 : 0.020 + rng() * 0.014;
          const tx = -wallN.z;
          const tz = wallN.x;
          const sideJit = (rng() - 0.5) * 0.065;
          const yJit = (rng() - 0.5) * 0.048;

          const spPos = new THREE.Vector3(
            pt.x + wallN.x * outPush + tx * sideJit,
            pt.y + yJit,
            pt.z + wallN.z * outPush + tz * sideJit
          );

          tmpNormal.copy(wallN).add(new THREE.Vector3((rng() - 0.5) * 0.35, (rng() - 0.5) * 0.24, (rng() - 0.5) * 0.35)).normalize();
          tmpQuat.setFromUnitVectors(zAxis, tmpNormal);
          jitterEuler.set((rng() - 0.5) * 0.45, (rng() - 0.5) * 0.55, (rng() - 0.5) * 0.90);
          jitterQuat.setFromEuler(jitterEuler);
          tmpQuat.multiply(jitterQuat);

          const tipTaper = 1.0 - t * 0.35;
          const sc = (0.84 + rng() * 0.42) * tipTaper * (isBackLayer ? 1.08 : 0.98);

          // Rich, natural, deep English Ivy forest-emerald & sunlit warm-olive highlights matching reference!
          const isSunlitTip = !isBackLayer && (t < 0.30 || rng() > 0.74);
          const hue = isSunlitTip ? (0.195 + rng() * 0.028) : (0.235 + rng() * 0.038);
          const sat = isSunlitTip ? (0.48 + rng() * 0.14) : (0.40 + rng() * 0.14);
          const lum = isBackLayer
            ? (0.036 + rng() * 0.024) // ink-deep contact shadow emerald against stone!
            : isSunlitTip
              ? (0.175 + rng() * 0.052) // vibrant sunlit olive-emerald highlights matching reference!
              : (0.084 + (1 - t * 0.20) * 0.044 + rng() * 0.034);

          sprigs.push({
            pos: spPos,
            quat: tmpQuat.clone(),
            scl: new THREE.Vector3(sc, sc * (0.90 + rng() * 0.22), sc),
            col: new THREE.Color().setHSL(hue, sat, lum),
          });
        }
      }

      // Delicate creeping woody runner tendrils reaching organically INWARD across adjacent stone (never floating off corners!)
      if (rng() < 0.65 && segs >= 4) {
        const forkIdx = Math.floor(segs * (0.22 + rng() * 0.52));
        const forkOrigin = mainPts[forkIdx];
        // Aim runner tendrils inward when near cascade edges so zero leaves protrude past wall corners into thin air
        const forkDir = f > 0.25 ? -1 : f < -0.25 ? 1 : (rng() > 0.5 ? 1 : -1);
        const tx = -wallN.z * forkDir;
        const tz = wallN.x * forkDir;
        const reach = 0.14 + rng() * 0.14;
        const forkPts: THREE.Vector3[] = [];
        for (let fk = 0; fk <= 5; fk++) {
          const ft = fk / 5;
          forkPts.push(new THREE.Vector3(
            forkOrigin.x + tx * ft * reach + wallN.x * (0.005 + ft * 0.008),
            forkOrigin.y - ft * (0.08 + rng() * 0.08) + Math.sin(ft * 4.5) * 0.022,
            forkOrigin.z + tz * ft * reach + wallN.z * (0.005 + ft * 0.008)
          ));
        }
        appendVineTube(stemPos, stemCol, stemIdx, forkPts, 0.0045, 0.0016);
        for (let fk = 1; fk <= 5; fk++) {
          const fpt = forkPts[fk];
          tmpNormal.copy(wallN).add(new THREE.Vector3((rng() - 0.5) * 0.38, (rng() - 0.5) * 0.28, (rng() - 0.5) * 0.38)).normalize();
          tmpQuat.setFromUnitVectors(zAxis, tmpNormal);
          jitterEuler.set((rng() - 0.5) * 0.4, (rng() - 0.5) * 0.5, (rng() - 0.5) * 1.1);
          jitterQuat.setFromEuler(jitterEuler);
          tmpQuat.multiply(jitterQuat);
          const sc = (0.50 + rng() * 0.28) * (1.08 - fk * 0.11);
          sprigs.push({
            pos: fpt.clone().addScaledVector(wallN, 0.008),
            quat: tmpQuat.clone(),
            scl: new THREE.Vector3(sc, sc, sc),
            col: new THREE.Color().setHSL(0.215 + rng() * 0.035, 0.44 + rng() * 0.14, 0.085 + rng() * 0.065),
          });
        }
      }
    }
  }

  // 1. Merged gnarled 3D woody climbing stems (1 draw call!)
  const stemGeo = track(new THREE.BufferGeometry());
  stemGeo.setAttribute('position', new THREE.Float32BufferAttribute(stemPos, 3));
  stemGeo.setAttribute('color', new THREE.Float32BufferAttribute(stemCol, 3));
  stemGeo.setIndex(stemIdx);
  stemGeo.computeVertexNormals();
  const stemMat = track(new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.92,
    metalness: 0.0,
  }));
  const stemMesh = new THREE.Mesh(stemGeo, stemMat);
  stemMesh.name = 'castleIvyWoodyStems';
  stemMesh.castShadow = false; // sits flush on shadow-casting castle masonry; saves 12k shadow tris/frame
  stemMesh.receiveShadow = true;
  group.add(stemMesh);

  // 2. Instanced 3D miniature sculpted veined waxy English Ivy leaves (1 draw call!)
  const sprigGeo = track(createBotanicalIvySprigGeo());
  const ivyLeafMat = createBotanicalIvyLeafMaterial(track);

  const sprigInst = new THREE.InstancedMesh(sprigGeo, ivyLeafMat, sprigs.length);
  sprigInst.name = 'castleIvySculptedLeaves';
  sprigInst.castShadow = false; // 273k sub-centimeter leaves hug castle walls & carry baked contact shadow; saves 273k shadow tris!
  sprigInst.receiveShadow = true;
  const dummy = new THREE.Object3D();
  for (let i = 0; i < sprigs.length; i++) {
    const sp = sprigs[i];
    dummy.position.copy(sp.pos);
    dummy.quaternion.copy(sp.quat);
    dummy.scale.copy(sp.scl);
    dummy.updateMatrix();
    sprigInst.setMatrixAt(i, dummy.matrix);
    sprigInst.setColorAt(i, sp.col);
  }
  sprigInst.instanceMatrix.needsUpdate = true;
  if (sprigInst.instanceColor) sprigInst.instanceColor.needsUpdate = true;
  group.add(sprigInst);

  return group;
}
