import * as THREE from 'three';
import { getRiverSample, getTerrainHeight, RIVER_CENTERLINE } from './terrain';
import { fbm2D, mulberry32, ridged2D } from './noise';
import { applyTriplanarPBR, createFracturedRockGeo } from './triplanarPBR';
import type { ProceduralTextureSet } from './textures';

export interface RiverSystem {
  update: (time: number) => void;
}

export function buildRiver(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T
): RiverSystem {
  const curvePts = RIVER_CENTERLINE.map(([x, z]) => new THREE.Vector3(x, 0, z));
  const curve = new THREE.CatmullRomCurve3(curvePts);

  // Higher-resolution 3D sculpted water surface with real 3D standing waves, cascade bulges & plunge turbulence
  const lengthSegs = 180;
  const widthSegs = 30;
  const vCount = (lengthSegs + 1) * (widthSegs + 1);
  const positions = new Float32Array(vCount * 3);
  const uvs = new Float32Array(vCount * 2);
  const slopes = new Float32Array(vCount);
  const edges = new Float32Array(vCount);
  const depths = new Float32Array(vCount);
  const flowDirs = new Float32Array(vCount * 2);

  const p = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const side = new THREE.Vector3();

  let vp = 0;
  let uvP = 0;
  let sp = 0;
  let fp = 0;

  for (let i = 0; i <= lengthSegs; i++) {
    const t = i / lengthSegs;
    curve.getPoint(t, p);
    curve.getTangent(t, tan);
    tan.y = 0;
    tan.normalize();
    side.set(-tan.z, 0, tan.x);

    const sample = getRiverSample(p.x, p.z);
    const hw = sample.halfWidth * 1.18;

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

      slopes[sp] = sHere.slope;
      edges[sp] = Math.abs(across);
      depths[sp] = waterDepth;
      flowDirs[fp] = tan.x;
      flowDirs[fp + 1] = tan.z;

      vp += 3;
      uvP += 2;
      sp++;
      fp += 2;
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

  const geo = track(new THREE.BufferGeometry());
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('aSlope', new THREE.BufferAttribute(slopes, 1));
  geo.setAttribute('aEdge', new THREE.BufferAttribute(edges, 1));
  geo.setAttribute('aDepth', new THREE.BufferAttribute(depths, 1));
  geo.setAttribute('aFlowDir', new THREE.BufferAttribute(flowDirs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const uniforms = {
    uTime: { value: 0 },
    uLightDir: { value: new THREE.Vector3(16.5, 18.5, 6.5).normalize() },
  };

  // AAA Dual-Phase Flow-Map Water Simulation:
  // - Live 3D vertex Gerstner/turbulence undulation in vertex shader (water surface physically moves!)
  // - Dual-phase flow-map advection along curved local river tangent + obstacle deflection around boulders (NO conveyor-belt sliding!)
  // - Crossing multi-directional capillary wavelets, Beer-Lambert optical absorption, chromatic refracted caustics & Fresnel sky bounce!
  const mat = track(new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: true,
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      uniform float uTime;
      attribute float aSlope;
      attribute float aEdge;
      attribute float aDepth;
      attribute vec2 aFlowDir;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vNormal;
      varying float vSlope;
      varying float vEdge;
      varying float vDepth;
      varying vec2 vFlowDir;

      void main() {
        vUv = uv;
        vSlope = aSlope;
        vEdge = aEdge;
        vDepth = aDepth;
        vFlowDir = aFlowDir;

        vec3 pos = position;
        // Live multi-directional 3D vertex wave motion (calmer under bridge, boiling in rapids/cascades!)
        float centerW = 1.0 - smoothstep(0.65, 1.0, aEdge);
        float amp = (0.014 + aSlope * 0.036) * centerW;
        float wA = sin(dot(pos.xz, vec2(2.6, 3.4)) - uTime * 3.1) * 0.50;
        float wB = sin(dot(pos.xz, vec2(-3.8, 2.5)) - uTime * 2.4) * 0.32;
        float wC = cos(dot(pos.xz, aFlowDir * 6.5) - uTime * 4.8) * 0.25;
        pos.y += (wA + wB + wC) * amp;

        vec4 wp = modelMatrix * vec4(pos, 1.0);
        vWorldPos = wp.xyz;
        vNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uLightDir;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vNormal;
      varying float vSlope;
      varying float vEdge;
      varying float vDepth;
      varying vec2 vFlowDir;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash(i);
        float b = hash(i + vec2(1.0, 0.0));
        float c = hash(i + vec2(0.0, 1.0));
        float d = hash(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 4; i++) {
          v += a * noise(p);
          p *= 2.04;
          a *= 0.5;
        }
        return v;
      }

      float ridged(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 3; i++) {
          float n = 1.0 - abs(noise(p) * 2.0 - 1.0);
          v += a * n * n;
          p *= 2.12;
          a *= 0.5;
        }
        return v;
      }

      // Smooth potential-flow deflection around river boulders so water physically parts & swirls around rocks!
      vec2 deflectFlow(vec2 wp, vec2 baseFlow, vec2 rockPos, float rockR) {
        vec2 d = wp - rockPos;
        float dist2 = max(0.04, dot(d, d));
        float infl = exp(-dist2 / (rockR * rockR * 2.2));
        vec2 away = d / sqrt(dist2);
        // Sideways push + swirling eddy curl behind rock
        vec2 perp = vec2(-baseFlow.y, baseFlow.x);
        float sideSign = sign(dot(away, perp) + 0.001);
        return normalize(baseFlow + (away * 0.85 + perp * sideSign * 0.75) * infl);
      }

      // Dual-Phase Flow-Map Wave Heightfield (churns & morphs in place along curved flow — ZERO sliding belt!)
      float waveH(vec2 p, vec2 flow, float speed, float t) {
        float cycle = t * 0.42;
        float noiseOff = noise(p * 1.2) * 0.35; // breaks any synchronized phase pulsing!
        float p0 = fract(cycle + noiseOff);
        float p1 = fract(cycle + noiseOff + 0.5);
        float blend = abs(2.0 * p0 - 1.0);
        // Smoothstep the triangle wave so transitions are invisible
        blend = blend * blend * (3.0 - 2.0 * blend);

        vec2 adv0 = p - flow * (p0 * speed);
        vec2 adv1 = p - flow * (p1 * speed);

        float a0 = fbm(adv0 * 2.1) * 0.48 + ridged(adv0 * 4.4 + vec2(1.7, -0.9)) * 0.52;
        float a1 = fbm(adv1 * 2.1 + vec2(5.2, 3.7)) * 0.48 + ridged(adv1 * 4.4 + vec2(-2.3, 4.1)) * 0.52;
        float flowWave = mix(a0, a1, blend);

        // Multi-directional crossing capillary wavelets (oscillating interference, NOT sliding!)
        float cap1 = sin(dot(p, vec2(8.5, 5.2)) - t * 3.2 + flowWave * 3.5) * 0.5 + 0.5;
        float cap2 = sin(dot(p, vec2(-6.4, 9.1)) - t * 2.7 - flowWave * 2.8) * 0.5 + 0.5;
        float cap3 = ridged(p * 8.5 + vec2(sin(t * 0.9) * 0.35, cos(t * 0.8) * 0.35) - flow * (p0 * speed * 0.5));
        return flowWave * 0.62 + (cap1 * cap2) * 0.16 + cap3 * 0.22;
      }

      void main() {
        float rad = length(vWorldPos.xz);
        if (rad > 8.68) discard;

        vec2 wp2 = vWorldPos.xz;
        float wz = vWorldPos.z;

        // Compute local curved flow vector deflected around the 3 hero cascade boulders!
        vec2 flow = normalize(vFlowDir);
        flow = deflectFlow(wp2, flow, vec2(3.05, -4.95), 0.52);
        flow = deflectFlow(wp2, flow, vec2(0.44, 3.38), 0.46);
        flow = deflectFlow(wp2, flow, vec2(1.25, 3.50), 0.42);
        float flowSpeed = 0.85 + vSlope * 1.95;

        float eps = 0.048;
        float hC = waveH(wp2, flow, flowSpeed, uTime);
        float hX = waveH(wp2 + vec2(eps, 0.0), flow, flowSpeed, uTime);
        float hZ = waveH(wp2 + vec2(0.0, eps), flow, flowSpeed, uTime);

        // Analytical finite-difference 3D surface normal blended with live-displaced mesh geometry normal!
        float turbAmp = 0.44 + vSlope * 0.56;
        vec3 waveN = normalize(vec3((hC - hX) / eps * turbAmp, 1.0, (hC - hZ) / eps * turbAmp));
        vec3 N = normalize(mix(vNormal, waveN, 0.78));

        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 H = normalize(uLightDir + V);
        float ndotl = max(0.0, dot(N, uLightDir));
        float fresnel = pow(1.0 - max(0.0, dot(N, V)), 3.2);
        float specSharp = pow(max(0.0, dot(N, H)), 112.0) * 1.65;
        float specBroad = pow(max(0.0, dot(N, H)), 24.0) * 0.34;

        // Refracted submerged riverbed pebbles + dual-phase sunlit chromatic caustics visible through shallow water!
        float optDepth = clamp(vDepth * 1.25 * (1.0 - smoothstep(0.32, 1.0, vEdge) * 0.55), 0.08, 1.30);
        float bridgePool = exp(-pow((wz - 1.75) / 1.18, 2.0));
        optDepth += bridgePool * 1.05 * (1.0 - vEdge * 0.65);

        vec2 refrUV = wp2 + N.xz * optDepth * 0.32;
        float pebbles = fbm(refrUV * 5.8);
        float caustR = pow(ridged(refrUV * 4.8 + N.xz * 0.15 + vec2(sin(uTime * 0.8) * 0.25, -cos(uTime * 0.7) * 0.25)), 2.2);
        float caustB = pow(ridged(refrUV * 4.8 - N.xz * 0.15 + vec2(sin(uTime * 0.8 + 0.4) * 0.25, -cos(uTime * 0.7 + 0.4) * 0.25)), 2.2);
        vec3 bedCol = mix(vec3(0.15, 0.29, 0.28), vec3(0.42, 0.55, 0.49), pebbles);
        vec3 caustCol = vec3(caustR * 0.32, (caustR + caustB) * 0.24, caustB * 0.30);
        bedCol += caustCol * (0.72 - bridgePool * 0.52) * (0.55 + 0.45 * ndotl);

        // Strong Beer-Lambert depth color transition: crystal pale aqua over shallow edges -> rich deep emerald-teal in channel & under bridge!
        vec3 transmittance = exp(-optDepth * vec3(2.35, 0.92, 0.78));
        vec3 scatterCol = mix(vec3(0.02, 0.12, 0.17), vec3(0.14, 0.40, 0.43), smoothstep(0.12, 0.88, ndotl));
        vec3 waterCol = bedCol * transmittance + scatterCol * (1.0 - transmittance);

        float upperLift = 1.0 - smoothstep(-4.4, -1.0, wz);
        float frontLift = smoothstep(4.6, 7.2, wz);
        waterCol = mix(waterCol, waterCol * 1.12 + vec3(0.03, 0.07, 0.07), clamp(upperLift * 0.36 + frontLift * 0.22, 0.0, 0.42));

        float crestSSS = smoothstep(0.52, 0.85, hC) * (0.45 + 0.55 * ndotl) * (1.0 - bridgePool * 0.72);
        waterCol += vec3(0.12, 0.30, 0.30) * crestSSS * 0.46;

        // Dual-phase churning lacy foam filaments (turquoise water visibly peeks through rapids — ZERO flat white blobs!)
        float fCyc = uTime * 0.55;
        float fp0 = fract(fCyc + noise(wp2 * 1.6) * 0.3);
        float fp1 = fract(fCyc + noise(wp2 * 1.6) * 0.3 + 0.5);
        float fBlend = abs(2.0 * fp0 - 1.0);
        fBlend = fBlend * fBlend * (3.0 - 2.0 * fBlend);
        vec2 fPos0 = wp2 - flow * (fp0 * flowSpeed * 1.25);
        vec2 fPos1 = wp2 - flow * (fp1 * flowSpeed * 1.25);
        float nFlow = mix(fbm(fPos0 * 4.2), fbm(fPos1 * 4.2 + vec2(4.1, 2.7)), fBlend);
        float rCrest = mix(ridged(fPos0 * 6.4), ridged(fPos1 * 6.4 + vec2(-3.2, 5.1)), fBlend);
        float laceFil = smoothstep(0.38, 0.76, rCrest * 0.75 + nFlow * 0.35);

        float upperDrop = exp(-pow((wz + 5.10) / 0.56, 2.0));
        float lowerDrop = exp(-pow((wz - 3.45) / 0.44, 2.0));
        float plunge1 = exp(-pow((wz + 4.42) / 0.62, 2.0));
        float plunge2 = exp(-pow((wz - 4.10) / 0.66, 2.0));

        float s0 = fbm(vec2(vUv.x * 24.0, wz * 2.4 - fp0 * 3.4));
        float s1 = fbm(vec2(vUv.x * 24.0 + 3.7, wz * 2.4 - fp1 * 3.4));
        float streaks = smoothstep(0.32, 0.80, mix(s0, s1, fBlend));
        float cascadeFoam = clamp((upperDrop * 0.82 + lowerDrop * 0.90) * (0.28 + 0.74 * streaks), 0.0, 0.94);

        float plungeFoam = clamp(
          plunge1 * laceFil * 0.78 +
          plunge2 * laceFil * 0.86,
          0.0, 0.92
        );

        float wakeU = exp(-pow(length((wp2 - vec2(3.05, -4.85)) * vec2(1.4, 0.9)), 2.0) * 1.8);
        float wakeL1 = exp(-pow(length((wp2 - vec2(0.45, 3.45)) * vec2(1.4, 0.9)), 2.0) * 1.7);
        float wakeL2 = exp(-pow(length((wp2 - vec2(1.22, 3.55)) * vec2(1.4, 0.9)), 2.0) * 1.9);
        float rockWake = clamp((wakeU + wakeL1 + wakeL2) * (0.50 + 0.52 * rCrest), 0.0, 0.90);

        float upperTrails = (1.0 - smoothstep(-4.8, -1.4, wz)) * smoothstep(0.42, 0.78, rCrest * 0.68 + nFlow * 0.42) * 0.56;
        float frontTrails = smoothstep(4.4, 7.2, wz) * smoothstep(0.46, 0.80, rCrest * 0.68 + nFlow * 0.42) * 0.58;
        float bankFoam = smoothstep(0.76, 0.97, vEdge) * smoothstep(0.38, 0.74, rCrest) * 0.46;

        float foam = clamp(cascadeFoam + plungeFoam + rockWake + upperTrails + frontTrails + bankFoam, 0.0, 1.0);
        // Keep the deep plunge pocket directly beneath & just below the bridge clear dark glassy emerald!
        foam *= (1.0 - exp(-pow((wz - 1.75) / 1.15, 2.0)) * 0.92);

        // Foam itself has 3D directional lighting (cool aqua-gray shadow troughs, bright sunlit white crests!)
        vec3 foamShadow = vec3(0.60, 0.74, 0.75);
        vec3 foamLit    = vec3(0.98, 0.99, 0.98);
        vec3 foamCol    = mix(foamShadow, foamLit, smoothstep(0.12, 0.80, ndotl * 0.75 + hC * 0.35));

        vec3 skyReflect = mix(vec3(0.64, 0.78, 0.80), vec3(0.92, 0.94, 0.90), ndotl);
        vec3 col = mix(waterCol, skyReflect, fresnel * 0.42);
        col = mix(col, foamCol, foam);
        col += vec3(1.0, 0.99, 0.95) * (specSharp + specBroad) * (1.0 - foam * 0.50);

        float rimAlpha = 1.0 - smoothstep(8.56, 8.68, rad);
        float edgeAlpha = 1.0 - smoothstep(0.84, 1.0, vEdge);
        float alpha = clamp(0.88 + foam * 0.12 + fresnel * 0.08, 0.0, 1.0) * edgeAlpha * rimAlpha;

        // Convert optical sRGB-authored water radiance into linear space for HalfFloat EffectComposer + OutputPass!
        col = pow(max(col, vec3(0.0)), vec3(2.05)) * 1.12;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  }));

  const riverMesh = new THREE.Mesh(geo, mat);
  riverMesh.name = 'riverSurface';
  riverMesh.renderOrder = 2;
  scene.add(riverMesh);

  // Clean sunlit translucent turquoise resin-water cross-section end-caps (zero dark artifacts at front river mouth!)
  const capMat = track(new THREE.MeshPhysicalMaterial({
    color: 0x5ca4a2,
    roughness: 0.16,
    metalness: 0.0,
    clearcoat: 0.75,
    clearcoatRoughness: 0.12,
    transparent: true,
    opacity: 0.88,
    side: THREE.FrontSide,
  }));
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
  capMesh.renderOrder = 2;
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
  pushSprayCluster(0.18, 3.38, 0.45, 0.42, 16, 0.42, 0.52, 0.09);
  pushSprayCluster(0.85, 3.42, 0.42, 0.42, 16, 0.44, 0.55, 0.09);
  pushSprayCluster(1.48, 3.56, 0.36, 0.36, 10, 0.38, 0.48, 0.08);
  pushSprayCluster(0.58, 4.02, 1.45, 0.70, 32, 0.52, 0.62, 0.06);
  pushSprayCluster(-1.02, 4.55, 0.55, 0.72, 14, 0.34, 0.44, 0.05); // Gentle foam lapping over rocky cove sill!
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
  const eddyMat = track(new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: true,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uLightDir;
      varying vec2 vUv;
      varying vec3 vWorldPos;

      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }
      float fbm(vec2 p) {
        float v = 0.0, a = 0.5;
        for (int i = 0; i < 4; i++) { v += a * noise(p); p *= 2.04; a *= 0.5; }
        return v;
      }
      float ridged(vec2 p) {
        float v = 0.0, a = 0.5;
        for (int i = 0; i < 3; i++) {
          float n = 1.0 - abs(noise(p) * 2.0 - 1.0);
          v += a * n * n; p *= 2.15; a *= 0.5;
        }
        return v;
      }
      float eddyWaveH(vec2 p, vec2 localP, float t) {
        // Pure Cartesian multi-scale wavelets + gentle smooth concentric swell (ZERO polar atan singularity!)
        float r2 = dot(localP, localP);
        float swell = cos(sqrt(r2 + 0.08) * 9.0 - t * 1.6) * 0.5 + 0.5;
        float w1 = fbm(p * 3.2 + vec2(t * 0.22, -t * 0.18));
        float w2 = ridged(p * 5.6 + vec2((w1 - 0.5) * 1.3 - t * 0.26, t * 0.20));
        float fine = fbm(p * 11.0 + vec2(w2 * 0.8, -t * 0.35));
        return w1 * 0.38 + w2 * 0.34 + fine * 0.18 + swell * 0.10;
      }

      void main() {
        vec2 lp = (vUv - 0.5) * 2.0;
        float r = length(lp);
        if (r > 1.0) discard;

        vec2 wp2 = vWorldPos.xz;
        float eps = 0.032;
        float hC = eddyWaveH(wp2, lp, uTime);
        float hX = eddyWaveH(wp2 + vec2(eps, 0.0), lp + vec2(eps, 0.0), uTime);
        float hZ = eddyWaveH(wp2 + vec2(0.0, eps), lp + vec2(0.0, eps), uTime);

        vec3 N = normalize(vec3((hC - hX) / eps * 0.38, 1.0, (hC - hZ) / eps * 0.38));
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 H = normalize(uLightDir + V);
        float ndotl = max(0.0, dot(N, uLightDir));
        float fresnel = pow(1.0 - max(0.0, dot(N, V)), 2.9);
        float specSharp = pow(max(0.0, dot(N, H)), 88.0) * 1.45;
        float specBroad = pow(max(0.0, dot(N, H)), 18.0) * 0.35;

        // Refracted submerged pebbles & sunlit caustic webs inside the rock basin!
        float optDepth = mix(0.95, 0.14, smoothstep(0.18, 0.96, r));
        vec2 refrUV = wp2 + N.xz * optDepth * 0.26;
        float pebbles = fbm(refrUV * 8.5);
        float caustics = pow(ridged(refrUV * 6.5 + vec2(uTime * 0.2, -uTime * 0.3)), 2.2);
        vec3 bedCol = mix(vec3(0.12, 0.24, 0.24), vec3(0.42, 0.54, 0.50), pebbles);
        bedCol += vec3(0.32, 0.50, 0.48) * caustics * (0.65 + 0.35 * ndotl);

        vec3 transmittance = exp(-optDepth * vec3(2.05, 0.80, 0.72));
        vec3 scatter = mix(vec3(0.03, 0.14, 0.18), vec3(0.16, 0.42, 0.43), ndotl);
        vec3 col = bedCol * transmittance + scatter * (1.0 - transmittance);

        // Swirling lacy whitewater foam clinging to the rocky pool rim + gentle surface foam wisps
        float lace = ridged(wp2 * 7.0 + vec2(uTime * 0.25, -uTime * 0.2));
        float rimFoam = smoothstep(0.66, 0.96, r) * smoothstep(0.30, 0.72, lace) * 0.85;
        float swirlWisp = smoothstep(0.56, 0.84, hC) * (1.0 - r * 0.4) * 0.32;
        float foam = clamp(rimFoam + swirlWisp, 0.0, 0.92);

        vec3 skyRefl = mix(vec3(0.58, 0.74, 0.76), vec3(0.92, 0.94, 0.90), ndotl);
        col = mix(col, skyRefl, fresnel * 0.44);
        col = mix(col, vec3(0.95, 0.98, 0.98) * (0.78 + 0.26 * ndotl), foam);
        col += vec3(1.0, 0.99, 0.96) * (specSharp + specBroad) * (1.0 - foam * 0.45);

        col = pow(max(col, vec3(0.0)), vec3(2.05)) * 1.12;
        gl_FragColor = vec4(col, (0.90 + foam * 0.10) * (1.0 - smoothstep(0.92, 1.0, r)));
      }
    `,
  }));
  const eddyMesh = new THREE.Mesh(eddyGeo, eddyMat);
  eddyMesh.name = 'eddyPoolSurface';
  eddyMesh.position.set(-1.92, 0.56, 4.45);
  eddyMesh.scale.set(1.12, 1.0, 0.88);
  eddyMesh.renderOrder = 2;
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

  // Iconic wet granite boulders jutting directly through the upper & lower waterfalls (matching user's crop!)
  const wetSpecs: Array<[number, number, number, number, number, number]> = [
    [3.12, 0.98, -5.02, 1.32, 1.22, 1.12], // Hero boulder splitting upper waterfall
    [2.05, 0.96, -5.25, 0.95, 0.85, 0.92], // Upper waterfall left wet ledge rock
    [0.44, 0.64, 3.36, 1.12, 1.08, 1.02],  // Lower waterfall CENTRAL-LEFT wet granite rock!
    [1.26, 0.62, 3.48, 0.95, 0.94, 0.90],  // Lower waterfall RIGHT wet granite rock!
    [-0.12, 0.54, 3.82, 0.70, 0.56, 0.72], // Submerged splash rock at lower plunge base
    [-0.78, 0.40, 5.75, 0.66, 0.50, 0.70], // Wet stepping boulder in front turquoise pool
  ];
  for (const [rx, ry, rz, sx, sy, sz] of wetSpecs) {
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
    const rx = -1.92 + Math.cos(a) * radX;
    const rz = 4.45 + Math.sin(a) * radZ;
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
      const rx2 = -1.92 + Math.cos(a) * (radX + 0.36);
      const rz2 = 4.45 + Math.sin(a) * (radZ + 0.32);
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
      uniforms.uTime.value = time;
      updateWaterfallSpray(time);
    },
  };
}
