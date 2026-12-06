// Volumetric 3D arching waterfall curtains, plunge boil cushions, and sunlit mist spray.
import * as THREE from 'three';
import { mulberry32 } from '../noise';
import { WATER_ENV_UNIFORMS, glslNumber, glslRgb, watchFragment } from '../water';
import type { ProceduralTextureSet } from '../textures';
import type { SplashSink } from '../../dev/hotSection';
import { look } from '../../look/layer';
import type { WaterBoilLook, WaterCurtainLook, WaterSprayLook } from '../../look/atlas/water';

export interface WaterfallCtx {
  group: THREE.Group;
  textures: ProceduralTextureSet;
  track: <T extends { dispose: () => void }>(obj: T) => T;
  particles: SplashSink;
  curve: THREE.CatmullRomCurve3;
  waterSurface: (x: number, z: number) => { y: number };
}

export function buildWaterfalls(ctx: WaterfallCtx): { updateWaterfallSpray: (time: number) => void; rng: () => number } {
  const { group, textures, track, particles, curve, waterSurface } = ctx;
  // =========================================================================
  // 2. VOLUMETRIC 3D WATERFALL CURTAINS, PLUNGE BOIL CUSHIONS & SUNLIT SPRAY!
  // =========================================================================
  // 2A. Sculpted 2-Layer 3D Arching Parabolic Waterfall Curtains (1 draw call!)
  //     Each chute launches off the rock lip along a true gravity parabola with an inner
  //     glossy aquamarine liquid sheet + detached outer frothy lace veil for unmistakable 3D depth!
  interface ChuteSpec {
    tLip: number;
    across0: number;
    across1: number;
    run: number;
    archOut: number;
    seed: number;
  }
  const WATERFALL_CHUTES: ReadonlyArray<ChuteSpec> = [
    // Upper Waterfall — splits cleanly around hero boulder (3.29, 1.0, -4.58) & stays clear of masonry pier
    { tLip: 0.207, across0: 0.04, across1: 0.72, run: 0.42, archOut: 0.18, seed: 1.1 },
    { tLip: 0.208, across0: -0.78, across1: -0.44, run: 0.38, archOut: 0.16, seed: 2.7 },
    // Lower Waterfall — splits dramatically into 3 chutes around both wet granite boulders!
    { tLip: 0.739, across0: -0.22, across1: 0.18, run: 0.46, archOut: 0.22, seed: 4.3 },
    { tLip: 0.740, across0: 0.54, across1: 0.78, run: 0.39, archOut: 0.18, seed: 5.9 },
    { tLip: 0.741, across0: -0.76, across1: -0.52, run: 0.38, archOut: 0.17, seed: 7.5 },
  ];

  const wfPos: number[] = [];
  const wfUv: number[] = [];
  const wfLayer: number[] = [];
  const wfSeed: number[] = [];
  const wfIdx: number[] = [];

  // Impact footprints collected for the 3D churning plunge-pool boil cushions & crisp droplets
  const plungeImpacts: Array<{
    cx: number; cy: number; cz: number;
    tx: number; tz: number; sx: number; sz: number;
    halfW: number; seed: number;
  }> = [];

  const wfP = new THREE.Vector3();
  const wfTan = new THREE.Vector3();
  const wfSide = new THREE.Vector3();

  for (const ch of WATERFALL_CHUTES) {
    curve.getPoint(ch.tLip, wfP);
    curve.getTangent(ch.tLip, wfTan);
    wfTan.y = 0;
    wfTan.normalize();
    wfSide.set(-wfTan.z, 0, wfTan.x);

    const cAcross = 0.5 * (ch.across0 + ch.across1);
    const halfW = Math.abs(ch.across1 - ch.across0) * 0.5;
    const impX = wfP.x + wfSide.x * cAcross + wfTan.x * (ch.run - 0.04);
    const impZ = wfP.z + wfSide.z * cAcross + wfTan.z * (ch.run - 0.04);
    const impY = waterSurface(impX, impZ).y + 0.036;
    plungeImpacts.push({
      cx: impX, cy: impY, cz: impZ,
      tx: wfTan.x, tz: wfTan.z, sx: wfSide.x, sz: wfSide.z,
      halfW, seed: ch.seed,
    });

    // Crisp sparkling ballistic droplets launching from each chute lip & impact line
    particles.addSplash(impX, impY + 0.02, impZ, halfW * 1.4, 24, 1.05, wfTan.x, wfTan.z);
    const lipMidX = wfP.x + wfSide.x * cAcross + wfTan.x * 0.05;
    const lipMidZ = wfP.z + wfSide.z * cAcross + wfTan.z * 0.05;
    particles.addSplash(lipMidX, waterSurface(lipMidX, lipMidZ).y + 0.04, lipMidZ, halfW * 1.1, 10, 0.58, wfTan.x, wfTan.z);

    const uSegs = 14;
    const vSegs = 18;
    for (let layer = 0; layer < 2; layer++) {
      const baseV = wfPos.length / 3;
      const runL = ch.run + layer * 0.052;
      const archL = ch.archOut + layer * 0.044;
      for (let iv = 0; iv <= vSegs; iv++) {
        const v = iv / vSegs; // 0 = curling upper brink, 1 = deep inside lower plunge pool
        const horizFrac = Math.sin(v * Math.PI * 0.5);
        const bellyArch = Math.sin(v * Math.PI) * archL * 0.44;
        for (let iu = 0; iu <= uSegs; iu++) {
          const u = iu / uSegs;
          const across = ch.across0 + (ch.across1 - ch.across0) * u;
          const archBell = 0.62 + 0.38 * Math.sin(u * Math.PI);
          // Organic curved rock-brink start offset following the natural horseshoe contour
          const uArch = Math.sin(u * Math.PI) * 0.055;
          const lipWave = Math.sin(u * Math.PI * 3.0 + ch.seed) * 0.028 + uArch;
          const startX = wfP.x + wfSide.x * across + wfTan.x * (-0.15 + lipWave);
          const startZ = wfP.z + wfSide.z * across + wfTan.z * (-0.15 + lipWave);
          const endX = startX + wfTan.x * runL;
          const endZ = startZ + wfTan.z * runL;

          const yTop = waterSurface(startX, startZ).y + 0.036 + layer * 0.005;
          const yBot = waterSurface(endX, endZ).y - 0.068; // plunges deeply beneath lower water surface (zero cutoff line!)

          const fwd = runL * horizFrac + bellyArch * archBell;
          const wx = startX + wfTan.x * fwd;
          const wz = startZ + wfTan.z * fwd;
          // Smooth C2 tangent-horizontal launch curving naturally into gravity fall (zero harsh top kink!)
          const wy = yTop - (yTop - yBot) * Math.pow(v, 2.05);

          wfPos.push(wx, wy, wz);
          wfUv.push(u, v);
          wfLayer.push(layer);
          wfSeed.push(ch.seed);
        }
      }
      const strideU = uSegs + 1;
      for (let iv = 0; iv < vSegs; iv++) {
        for (let iu = 0; iu < uSegs; iu++) {
          const a = baseV + iv * strideU + iu;
          const b = a + strideU;
          wfIdx.push(a, a + 1, b, b, a + 1, b + 1);
        }
      }
    }
  }

  const wfGeo = track(new THREE.BufferGeometry());
  wfGeo.setAttribute('position', new THREE.Float32BufferAttribute(wfPos, 3));
  wfGeo.setAttribute('uv', new THREE.Float32BufferAttribute(wfUv, 2));
  wfGeo.setAttribute('aLayer', new THREE.Float32BufferAttribute(wfLayer, 1));
  wfGeo.setAttribute('aSeed', new THREE.Float32BufferAttribute(wfSeed, 1));
  wfGeo.setIndex(wfIdx);
  wfGeo.computeVertexNormals();

  const curtainFragment = (c: WaterCurtainLook) => /* glsl */ `
      uniform float uTime;
      uniform float uNight;
      uniform vec3 uSunDir;
      varying vec2 vUv;
      varying float vLayer;
      varying float vSeed;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;

      float wfHash(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.53);
        return fract(p.x * p.y);
      }
      float wfNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(wfHash(i), wfHash(i + vec2(1.0, 0.0)), f.x),
          mix(wfHash(i + vec2(0.0, 1.0)), wfHash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }

      void main() {
        // Gravity-accelerating flow coordinate computed first so top/bottom/side edges erode organically with water noise!
        float yGrav = vUv.y * (0.72 + 0.85 * vUv.y);
        float speed = 2.55 + vLayer * 0.75;
        float lateralSway = sin(yGrav * 5.2 - uTime * 4.4 + vSeed * 3.0) * 0.14;
        vec2 st = vec2(vUv.x * 6.8 + lateralSway + vSeed * 4.3, yGrav * 2.2 - uTime * speed);

        float n1 = wfNoise(st);
        float n2 = wfNoise(vec2(st.x * 2.35 + 3.1, st.y * 1.75 - uTime * 1.35));
        float n3 = wfNoise(vec2(st.x * 4.8 - 1.9, st.y * 2.9 - uTime * 2.15));
        float strands = n1 * 0.44 + n2 * 0.36 + n3 * 0.20;
        float fineThread = smoothstep(0.42, 0.78, n2 * 0.6 + n3 * 0.4);

        // Organic noise-eroded top, bottom & flank feathering (ZERO straight horizontal top bar or bottom comb edge!)
        float sideDist = min(vUv.x, 1.0 - vUv.x);
        float sideEdge = smoothstep(0.01, 0.24, sideDist + (n1 - 0.5) * 0.08);
        float topEntry = smoothstep(0.08, 0.38, vUv.y + (n1 - 0.5) * 0.14);
        float botEntry = 1.0 - smoothstep(0.74, 0.98, vUv.y + (n2 - 0.5) * 0.14);
        float edgeMask = sideEdge * topEntry * botEntry;
        if (edgeMask < 0.005) discard;

        vec3 N = normalize(vWorldNormal);
        if (!gl_FrontFacing) N = -N;
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);
        vec3 H = normalize(V + L);

        // Smooth curling liquid brink (no artificial bright horizontal white stripe!)
        float ndv = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = 0.04 + 0.96 * pow(1.0 - ndv, 3.8);
        float sunDiff = max(dot(N, L), 0.0) * 0.62 + 0.38;
        float spec = pow(max(dot(N, H), 0.0), 82.0) * 0.55 * (1.0 - uNight * 0.75);

        // Natural aeration increases smoothly downward without barcode stripes
        float aerate = smoothstep(0.18, 0.85, vUv.y);
        vec3 aquaCore = mix(${glslRgb(c.sheet.deep)}, ${glslRgb(c.sheet.lit)}, smoothstep(0.26, 0.80, strands));
        vec3 foamWhite = ${glslRgb(c.foam)};
        vec3 sunWarm = ${glslRgb(c.sun)};

        if (vLayer < 0.5) {
          // INNER LAYER: Silky backlit aquamarine liquid sheet seamlessly curving off the upper river!
          float ribbon = smoothstep(0.58 - aerate * 0.18, 0.88 - aerate * 0.12, strands);
          vec3 col = mix(aquaCore, foamWhite, ribbon * 0.68);
          float sss = pow(max(dot(V, -L), 0.0), 2.0) * 0.45 + 0.55;
          col += ${glslRgb(c.scatter)} * (1.0 - ribbon * 0.7) * sss * (1.0 - uNight * 0.82);
          col *= mix(sunDiff * sunWarm, ${glslRgb(c.night.sheet)}, uNight);
          col += ${glslRgb(c.sheen)} * (spec * 0.48 + fresnel * 0.18 * (1.0 - uNight * 0.6));
          float alpha = clamp((0.44 + ribbon * 0.38 + fresnel * 0.14) * edgeMask, 0.0, 0.86);
          gl_FragColor = vec4(col, alpha);
        } else {
          // OUTER LAYER: Soft frothy whitewater veil with clear gaps showing the glassy aqua sheet behind!
          float veilMask = smoothstep(0.56 - aerate * 0.16, 0.86 - aerate * 0.10, strands) * (0.45 + 0.55 * fineThread);
          float alpha = veilMask * (0.22 + 0.74 * aerate) * edgeMask * 0.78;
          if (alpha < 0.01) discard;
          vec3 col = mix(${glslRgb(c.veil)}, foamWhite, smoothstep(0.35, 0.85, strands));
          col *= mix((0.74 + 0.32 * sunDiff) * sunWarm, ${glslRgb(c.night.veil)}, uNight);
          col += ${glslRgb(c.veilSheen)} * spec * 0.32;
          gl_FragColor = vec4(col, alpha);
        }
      }
    `;
  const wfMat = track(new THREE.ShaderMaterial({
    uniforms: {
      uTime: WATER_ENV_UNIFORMS.uWaterTime,
      uNight: WATER_ENV_UNIFORMS.uWaterNight,
      uSunDir: WATER_ENV_UNIFORMS.uWaterSunDir,
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float uTime;
      attribute float aLayer;
      attribute float aSeed;
      varying vec2 vUv;
      varying float vLayer;
      varying float vSeed;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      void main() {
        vUv = uv;
        vLayer = aLayer;
        vSeed = aSeed;
        // Subtle live hydrodynamic flutter along the pouring parabolic water sheets!
        float midMask = sin(uv.y * 3.14159265) * sin(uv.x * 3.14159265);
        float flutter = sin(uTime * 11.5 - uv.y * 16.0 + uv.x * 11.0 + aSeed * 5.0) * 0.65
                      + cos(uTime * 17.0 - uv.y * 23.0 - uv.x * 7.5 + aSeed * 3.1) * 0.35;
        vec3 p = position + normal * (flutter * (0.006 + aLayer * 0.009) * midMask);
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: curtainFragment(look('water.curtain')),
  }));
  watchFragment(wfMat, () => curtainFragment(look('water.curtain')));
  const wfCurtainsMesh = new THREE.Mesh(wfGeo, wfMat);
  wfCurtainsMesh.name = 'waterfallCurtains3D';
  wfCurtainsMesh.renderOrder = 3;
  group.add(wfCurtainsMesh);

  // 2B. Sleek Low-Profile 3D Plunge-Pool Foam Cushions (tucked tightly at chute impact, NEVER overlapping dark boulders!)
  const boilPos: number[] = [];
  const boilUv: number[] = [];
  const boilSeed: number[] = [];
  const boilIdx: number[] = [];
  for (const imp of plungeImpacts) {
    const baseV = boilPos.length / 3;
    const rings = 5;
    const segs = 20;
    const radAcross = imp.halfW * 1.05;
    const radAlong = 0.28;
    const domeH = 0.032;
    const shiftX = imp.cx + imp.tx * 0.07;
    const shiftZ = imp.cz + imp.tz * 0.07;
    boilPos.push(shiftX, imp.cy + domeH, shiftZ);
    boilUv.push(0.5, 0.5);
    boilSeed.push(imp.seed);
    for (let ir = 1; ir <= rings; ir++) {
      const rf = ir / rings;
      const hFrac = Math.cos(rf * Math.PI * 0.5);
      for (let is = 0; is <= segs; is++) {
        const ang = (is / segs) * Math.PI * 2;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const alongStretch = sa > 0 ? radAlong * 1.25 : radAlong * 0.65;
        const wx = shiftX + imp.sx * (ca * radAcross * rf) + imp.tx * (sa * alongStretch * rf);
        const wz = shiftZ + imp.sz * (ca * radAcross * rf) + imp.tz * (sa * alongStretch * rf);
        const wy = imp.cy + domeH * hFrac * hFrac - 0.006 * rf;
        boilPos.push(wx, wy, wz);
        boilUv.push(0.5 + ca * 0.5 * rf, 0.5 + sa * 0.5 * rf);
        boilSeed.push(imp.seed);
      }
    }
    const strideB = segs + 1;
    for (let is = 0; is < segs; is++) {
      boilIdx.push(baseV, baseV + 1 + is + 1, baseV + 1 + is);
    }
    for (let ir = 1; ir < rings; ir++) {
      const r0 = baseV + 1 + (ir - 1) * strideB;
      const r1 = baseV + 1 + ir * strideB;
      for (let is = 0; is < segs; is++) {
        boilIdx.push(r0 + is, r0 + is + 1, r1 + is, r0 + is + 1, r1 + is + 1, r1 + is);
      }
    }
  }
  const boilGeo = track(new THREE.BufferGeometry());
  boilGeo.setAttribute('position', new THREE.Float32BufferAttribute(boilPos, 3));
  boilGeo.setAttribute('uv', new THREE.Float32BufferAttribute(boilUv, 2));
  boilGeo.setAttribute('aSeed', new THREE.Float32BufferAttribute(boilSeed, 1));
  boilGeo.setIndex(boilIdx);
  boilGeo.computeVertexNormals();

  const boilFragment = (b: WaterBoilLook) => /* glsl */ `
      uniform float uTime;
      uniform float uNight;
      uniform vec3 uSunDir;
      varying vec2 vUv;
      varying float vSeed;
      varying vec3 vWorldNormal;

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
        vec2 d = (vUv - 0.5) * 2.0;
        float r = length(d);
        if (r > 1.0) discard;
        vec2 dir = r > 0.001 ? d / r : vec2(0.0, 1.0);

        // Domain-warped organic boiling whitewater froth radiating outward (zero artificial smooth concentric rings!)
        vec2 pAdv = d * 4.4 - dir * (uTime * 2.5) + vec2(vSeed * 3.7, -vSeed * 2.1);
        float w0 = bNoise(pAdv * 0.85 + vec2(uTime * 0.6, -uTime * 0.8));
        float n1 = bNoise(pAdv + vec2(w0 * 1.4 - 0.7, -w0 * 1.3 + 0.6));
        float n2 = bNoise(pAdv * 2.4 + vec2(n1 * 1.5, -n1 * 1.3) - dir * (uTime * 1.6));
        float n3 = bNoise(pAdv * 4.8 - vec2(n2 * 1.1, n1 * 1.2));
        float froth = n1 * 0.36 + n2 * 0.38 + n3 * 0.26;

        // Irregular noise-eroded perimeter so the cushion dissolves organically into lacy river bubbles
        float rWarped = r + (w0 - 0.5) * 0.24 + (n2 - 0.5) * 0.16;
        float radialFade = 1.0 - smoothstep(0.18, 0.94, rWarped);
        float coreBoil = (1.0 - smoothstep(0.0, 0.48, rWarped)) * (0.58 + 0.42 * froth);
        float outerLace = smoothstep(0.42, 0.76, froth) * radialFade;
        float alpha = clamp(max(coreBoil * 0.82, outerLace * 0.74), 0.0, 0.86);
        if (alpha < 0.01) discard;

        float sunLit = max(dot(normalize(vWorldNormal), normalize(uSunDir)), 0.0) * 0.45 + 0.55;
        vec3 col = mix(${glslRgb(b.thin)}, ${glslRgb(b.dense)}, smoothstep(0.28, 0.78, coreBoil * 0.7 + froth * 0.6));
        col *= mix(vec3(${b.sun.map((n) => `sunLit * ${glslNumber(n)}`).join(', ')}), ${glslRgb(b.night)}, uNight);
        gl_FragColor = vec4(col, alpha);
      }
    `;
  const boilMat = track(new THREE.ShaderMaterial({
    uniforms: {
      uTime: WATER_ENV_UNIFORMS.uWaterTime,
      uNight: WATER_ENV_UNIFORMS.uWaterNight,
      uSunDir: WATER_ENV_UNIFORMS.uWaterSunDir,
    },
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      uniform float uTime;
      attribute float aSeed;
      varying vec2 vUv;
      varying float vSeed;
      varying vec3 vWorldNormal;
      void main() {
        vUv = uv;
        vSeed = aSeed;
        vec2 d = (uv - 0.5) * 2.0;
        float r = length(d);
        float centerW = 1.0 - smoothstep(0.15, 0.95, r);
        // Live undulating aerated plunge cushion boil!
        float pulse = sin(uTime * 7.8 - r * 8.0 + aSeed * 4.0) * 0.6
                    + cos(uTime * 11.4 + d.x * 6.5 - d.y * 5.2 + aSeed * 2.1) * 0.4;
        vec3 p = position + vec3(0.0, pulse * 0.015 * centerW, 0.0);
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: boilFragment(look('water.boil')),
  }));
  watchFragment(boilMat, () => boilFragment(look('water.boil')));
  const plungeBoilMesh = new THREE.Mesh(boilGeo, boilMat);
  plungeBoilMesh.name = 'waterfallPlungeBoil3D';
  plungeBoilMesh.renderOrder = 3;
  group.add(plungeBoilMesh);

  // 2C. Sunlit Rising Waterfall Mist Plumes (1 draw call, preserves exact 138-item RNG stream for bank boulders!)
  const rng = mulberry32(5511);
  const sprayCoords: number[] = [];
  const spraySizes: number[] = [];
  const sprayAlphas: number[] = [];

  const pushSprayCluster = (cx: number, cz: number, spreadX: number, spreadZ: number, count: number, baseSize: number, maxAlpha: number, yBoost = 0.07) => {
    for (let i = 0; i < count; i++) {
      const fx = cx + (rng() - 0.5) * spreadX;
      const fz = cz + (rng() - 0.5) * spreadZ;
      sprayCoords.push(fx, waterSurface(fx, fz).y + yBoost + (rng() - 0.2) * 0.09, fz);
      spraySizes.push(baseSize * (0.65 + rng() * 0.85));
      sprayAlphas.push(maxAlpha * (0.55 + rng() * 0.45));
    }
  };

  // Mist sits tightly over the sunlit plunging impact cores and drifts downstream (never grey smudges over dark banks!).
  // The particle total stays at 138: the boulders below draw from the same random stream, so a different
  // total would re-roll every bank rock.
  // Lower waterfall: strictly over the churning plunge pool downstream of both wet boulders (never occluding dark rocks!)
  pushSprayCluster(0.42, 4.72, 0.28, 0.22, 16, 0.20, 0.18, 0.06);
  pushSprayCluster(0.28, 4.86, 0.32, 0.24, 16, 0.21, 0.20, 0.06);
  pushSprayCluster(0.64, 4.90, 0.22, 0.20, 10, 0.19, 0.16, 0.05);
  pushSprayCluster(0.34, 5.02, 0.62, 0.30, 32, 0.24, 0.20, 0.05);
  pushSprayCluster(0.16, 5.26, 0.44, 0.36, 14, 0.20, 0.14, 0.04);
  // Upper waterfall: strictly centered over the plunge water (well clear of the dark mossy right-bank rocks!)
  pushSprayCluster(2.62, -4.34, 0.36, 0.20, 18, 0.19, 0.17, 0.05);
  pushSprayCluster(3.16, -4.08, 0.22, 0.18, 12, 0.17, 0.14, 0.05);
  pushSprayCluster(2.82, -4.04, 0.56, 0.26, 20, 0.21, 0.16, 0.05);

  // Animated rising waterfall mist plumes (zero allocations per frame!)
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
      const ph = (sprayPhases[i] + time * 0.72) % 1.0;
      const bx = sprayBaseCoords[i * 3];
      const by = sprayBaseCoords[i * 3 + 1];
      const bz = sprayBaseCoords[i * 3 + 2];
      // Billowing sunlit mist rising gracefully from plunge impact and drifting slightly downstream
      sprayLiveCoords[i * 3] = bx + Math.sin(ph * 6.28 + i) * 0.045 - ph * 0.06;
      sprayLiveCoords[i * 3 + 1] = by + Math.sin(ph * Math.PI * 0.85) * 0.22;
      sprayLiveCoords[i * 3 + 2] = bz + ph * 0.22;
      sprayLiveSizes[i] = sprayBaseSizes[i] * (0.70 + ph * 0.85);
      sprayLiveAlphas[i] = sprayBaseAlphas[i] * Math.sin(ph * Math.PI);
    }
    sprayPosAttr.needsUpdate = true;
    spraySizeAttr.needsUpdate = true;
    sprayAlphaAttr.needsUpdate = true;
  }

  const sprayFragment = (m: WaterSprayLook) => /* glsl */ `
      uniform sampler2D uMap;
      uniform float uNight;
      varying float vAlpha;
      void main() {
        vec2 pc = gl_PointCoord - 0.5;
        float r2 = dot(pc, pc);
        if (r2 > 0.25) discard;
        vec4 tex = texture2D(uMap, gl_PointCoord);
        // Ultra-soft sunlit airy mist strictly over the plunge water (zero blurry dots over boulders!)
        float radialFeather = exp(-r2 * 16.0) * smoothstep(0.25, 0.06, r2);
        float a = tex.a * radialFeather * vAlpha * 0.42;
        if (a < 0.008) discard;
        vec3 col = mix(${glslRgb(m.thin)}, ${glslRgb(m.dense)}, tex.a);
        col *= mix(vec3(1.0), ${glslRgb(m.night)}, uNight);
        gl_FragColor = vec4(col, a);
      }
    `;
  const sprayMat = track(new THREE.ShaderMaterial({
    uniforms: { uMap: { value: textures.smokeSprite }, uNight: WATER_ENV_UNIFORMS.uWaterNight },
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      attribute float aSize;
      attribute float aAlpha;
      varying float vAlpha;
      void main() {
        vAlpha = aAlpha;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = aSize * (980.0 / max(1.0, -mvPos.z));
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: sprayFragment(look('water.spray')),
  }));
  watchFragment(sprayMat, () => sprayFragment(look('water.spray')));
  const sprayPoints = new THREE.Points(sprayGeo, sprayMat);
  sprayPoints.name = 'waterfallSpray3D';
  sprayPoints.renderOrder = 4;
  group.add(sprayPoints);

  return { updateWaterfallSpray, rng };
}
