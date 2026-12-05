import * as THREE from 'three';
import { look } from '../../look/layer';
import type { SmokeLook } from '../../look/atlas/glow';
import { glslRgb, watchFragment } from '../water';
import { WIND_UNIFORMS } from '../wind';
import type { SceneVariant } from '../params';
import type { SmokePlumeConfig } from '../architecture';
import { type Track, detRand } from './shared';

export function buildChimneySmoke(
  root: THREE.Group,
  track: Track,
  variant: SceneVariant,
  chimney1Top: THREE.Vector3,
  chimney2Top: THREE.Vector3,
  customSmokePlumes: SmokePlumeConfig[] | undefined,
  pipeSmokeOrigin: THREE.Vector3 | null
) {
  const isNonClassic = variant === 'modern' || variant === 'train';
  // =========================================================================
  // 3. VOLUMETRIC 3D-LIT CURL-TURBULENCE CHIMNEY SMOKE PLUMES (1 draw call, 100% GPU!)
  // =========================================================================
  interface SmokePuffInit {
    origin: THREE.Vector3;
    phase: number;
    speed: number;
    seed: number;
    maxH: number;
    driftX: number;
    driftZ: number;
    baseRadius: number;
    maxOpacity: number;
    layer: number; // 0 = dense inner rising core, 1 = billowing mid-plume, 2 = airy trailing wisps
  }

  const puffs: SmokePuffInit[] = [];
  const addPlume = (
    origin: THREE.Vector3,
    totalCount: number,
    maxH: number,
    driftX: number,
    driftZ: number,
    baseRadius: number,
    maxOpacity: number,
    seedBase: number
  ) => {
    for (let i = 0; i < totalCount; i++) {
      const s1 = detRand(seedBase + i * 17.3);
      const s2 = detRand(seedBase + i * 31.7 + 9.1);
      const s3 = detRand(seedBase + i * 53.1 + 4.7);
      const layer = i % 5 === 0 ? 2 : i % 3 === 0 ? 0 : 1;
      const layerOpacity = layer === 0 ? maxOpacity * 1.18 : layer === 2 ? maxOpacity * 0.62 : maxOpacity;
      const layerRadius = layer === 0 ? baseRadius * 0.78 : layer === 2 ? baseRadius * 1.38 : baseRadius;
      const layerSpeed = 0.072 + s1 * 0.024 + (layer === 0 ? 0.012 : 0.0);
      puffs.push({
        origin: origin.clone(),
        phase: (i / totalCount + s2 * 0.03) % 1,
        speed: layerSpeed,
        seed: seedBase * 0.01 + s3 * 100.0 + i * 0.37,
        maxH: maxH * (layer === 0 ? 0.76 : layer === 2 ? 1.16 : 0.96 + s1 * 0.14),
        driftX: driftX * (0.86 + s2 * 0.28),
        driftZ: driftZ + (s3 - 0.5) * 0.24,
        baseRadius: layerRadius * (0.86 + s1 * 0.28),
        maxOpacity: layerOpacity,
        layer,
      });
    }
  };

  if (customSmokePlumes) {
    for (const sp of customSmokePlumes) {
      addPlume(sp.origin, sp.count, sp.maxH, sp.driftX, sp.driftZ, sp.baseRadius, sp.maxOpacity, sp.seedBase);
    }
    // A thin wisp from the pipe. After the chimney plumes, so that the bounds stay centred on a chimney.
    if (pipeSmokeOrigin) addPlume(pipeSmokeOrigin, 26, 0.40, 0.10, -0.03, 0.012, 0.26, 1201);
  } else if (!isNonClassic) {
    // Main cottage hearth chimney (tall, airy billowing woodsmoke curling warmly on the breeze!)
    addPlume(chimney1Top, 112, 3.85, 1.38, -0.22, 0.21, 0.165, 101);
    // Front smaller cottage chimney (softer, delicate curling hearth wisp!)
    addPlume(chimney2Top, 74, 2.50, 0.72, -0.15, 0.16, 0.145, 409);
  }

  const puffCount = puffs.length;
  const baseQuad = track(new THREE.PlaneGeometry(1, 1));
  const smokeGeo = track(new THREE.InstancedBufferGeometry());
  smokeGeo.index = baseQuad.index;
  smokeGeo.attributes.position = baseQuad.attributes.position;
  smokeGeo.attributes.uv = baseQuad.attributes.uv;
  smokeGeo.instanceCount = puffCount;

  const aOrigin = new Float32Array(puffCount * 3);
  const aKin = new Float32Array(puffCount * 4);   // phase, speed, seed, maxH
  const aDrift = new Float32Array(puffCount * 4); // driftX, driftZ, baseRadius, maxOpacity

  for (let i = 0; i < puffCount; i++) {
    const p = puffs[i];
    aOrigin[i * 3] = p.origin.x;
    aOrigin[i * 3 + 1] = p.origin.y;
    aOrigin[i * 3 + 2] = p.origin.z;
    aKin[i * 4] = p.phase;
    aKin[i * 4 + 1] = p.speed;
    aKin[i * 4 + 2] = p.seed;
    aKin[i * 4 + 3] = p.maxH;
    aDrift[i * 4] = p.driftX;
    aDrift[i * 4 + 1] = p.driftZ;
    aDrift[i * 4 + 2] = p.baseRadius;
    aDrift[i * 4 + 3] = p.maxOpacity;
  }

  smokeGeo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(aOrigin, 3));
  smokeGeo.setAttribute('aKin', new THREE.InstancedBufferAttribute(aKin, 4));
  smokeGeo.setAttribute('aDrift', new THREE.InstancedBufferAttribute(aDrift, 4));
  // Generous bounding sphere around smoke origin(s) so frustum culling never clips wind-swept smoke
  const smokeCenterOrigin = puffCount > 0 ? puffs[0].origin : chimney1Top;
  smokeGeo.boundingSphere = new THREE.Sphere(
    smokeCenterOrigin.clone().add(new THREE.Vector3(1.2, 1.4, 0.2)),
    8.5
  );

  const smokeUniforms = {
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(16.5, 18.5, 6.5).normalize() },
    uWindDir: WIND_UNIFORMS.uWindDir,
    uWindStrength: WIND_UNIFORMS.uWindStrength,
  };

  const smokeFragment = (w: SmokeLook) => /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;

      varying vec2 vUv;
      varying float vAge;
      varying float vSeed;
      varying float vAlpha;
      varying vec3 vRight;
      varying vec3 vUp;
      varying vec3 vViewDir;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.52;
        mat2 m = mat2(0.80, -0.60, 0.60, 0.80);
        for (int i = 0; i < 4; i++) {
          v += a * vnoise(p);
          p = m * p * 2.05 + vec2(1.7, 3.1);
          a *= 0.50;
        }
        return v;
      }

      void main() {
        float r2 = dot(vUv, vUv);
        if (r2 >= 1.0) discard;
        float r = sqrt(r2);

        // Crisp wispy cloud-lobe silhouette + progressive curl shredding as smoke rises and disperses!
        float radial = pow(clamp(1.0 - r, 0.0, 1.0), 1.35);
        float erode = mix(0.20, 0.54, smoothstep(0.08, 0.90, vAge));
        // Exact early exits: fbm() < 1, so rawDensity below stays under these bounds, and smoothstep
        // is monotonic, so alpha stays under smoothstep(bound) * vAlpha. Under 0.005 the pixel is
        // discarded further down anyway; testing the bound first skips the noise on the puffs' outer
        // rings (measured 2026-12-04: the smoke cost 1.66 ms a frame in the classic walk view).
        if (smoothstep(erode, erode + 0.36, radial * 1.70) * vAlpha < 0.005) discard;

        // Domain-warped internal churning curl turbulence (evolves continuously as puff rises!)
        vec2 seedOff = vec2(fract(vSeed * 0.37) * 17.3, fract(vSeed * 0.73) * 19.7);
        vec2 p = vUv * 2.45 + seedOff - vec2(0.0, vAge * 2.15 + uTime * 0.16);

        vec2 warp = vec2(
          fbm(p * 1.25 + vec2(2.3, 1.1)),
          fbm(p * 1.25 + vec2(6.7, 4.9))
        ) - 0.5;

        float turb = fbm(p + warp * (1.15 + vAge * 1.05));
        if (smoothstep(erode, erode + 0.36, radial * (0.30 + 1.08 * turb) + radial * 0.32) * vAlpha < 0.005) discard;
        float fineWisp = fbm(p * 2.75 - warp * 1.35);

        float rawDensity = radial * (0.30 + 1.08 * turb) + radial * 0.32 * fineWisp;
        float density = smoothstep(erode, erode + 0.36, rawDensity);

        float alpha = density * vAlpha;
        if (alpha < 0.005) discard;

        // Analytic pseudo-3D volumetric puff normal from spherical volume + crisp FBM cloud-lobe gradient!
        float eps = 0.10;
        float tX = fbm(p + vec2(eps, 0.0) + warp * (1.15 + vAge * 1.05));
        float tY = fbm(p + vec2(0.0, eps) + warp * (1.15 + vAge * 1.05));
        vec2 grad = vec2(turb - tX, turb - tY) * 5.2;

        float zBulge = sqrt(max(0.02, 1.0 - r2));
        vec3 nLocal = normalize(vec3(vUv.x * 0.68 + grad.x, vUv.y * 0.68 + grad.y, zBulge));
        vec3 N = normalize(vRight * nLocal.x + vUp * nLocal.y + vViewDir * nLocal.z);

        // Physical volumetric wrap-lighting + Beer-like internal core shading + sunlit golden silver-lining!
        float ndl = dot(N, uSunDir);
        float wrapLight = clamp(ndl * 0.64 + 0.44, 0.0, 1.0);
        // Denser core shadow vs luminous translucent wispy tendrils
        float thicknessAO = mix(1.04, 0.68, density * (1.0 - vAge * 0.38));
        float rimScatter = pow(1.0 - max(0.0, dot(N, vViewDir)), 2.0) * clamp(ndl * 0.55 + 0.65, 0.0, 1.0);
        float forwardScatter = pow(clamp(dot(-vViewDir, uSunDir) * 0.5 + 0.5, 0.0, 1.0), 2.4) * (1.0 - density * 0.65);

        // Authentic woodsmoke palette (linear): delicate cool blue-ash shadow belly -> warm sunlit cream highlights!
        vec3 shadowCol = ${glslRgb(w.shadow)};
        vec3 litCol    = ${glslRgb(w.lit)};
        vec3 rimCol    = ${glslRgb(w.rim)};

        vec3 col = mix(shadowCol, litCol, smoothstep(0.08, 0.90, wrapLight) * thicknessAO);
        col += rimCol * (rimScatter * 0.34 + forwardScatter * 0.16);

        // Subtle warm cozy ember-glow reflection inside the lowest smoke wisps emerging from the flue
        float hearthWarm = (1.0 - smoothstep(0.0, 0.16, vAge)) * 0.14;
        col += ${glslRgb(w.ember)} * hearthWarm;

        gl_FragColor = vec4(col, alpha);
      }
    `;

  const smokeMat = track(new THREE.ShaderMaterial({
    uniforms: smokeUniforms,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec3 aOrigin;
      attribute vec4 aKin;   // x=phase, y=speed, z=seed, w=maxH
      attribute vec4 aDrift; // x=driftX, y=driftZ, z=baseRadius, w=maxOpacity

      uniform float uTime;
      uniform vec2 uWindDir;
      uniform float uWindStrength;

      varying vec2 vUv;
      varying float vAge;
      varying float vSeed;
      varying float vAlpha;
      varying vec3 vRight;
      varying vec3 vUp;
      varying vec3 vViewDir;

      void main() {
        float phase = aKin.x;
        float speed = aKin.y;
        float seed = aKin.z;
        float maxH = aKin.w;

        float t = fract(phase + uTime * speed);
        float age = t;

        // Synchronized traveling wind gust wave (exact same phase/speed as wind.ts foliage sway!)
        vec2 windDir = normalize(uWindDir);
        vec2 windPerp = vec2(-windDir.y, windDir.x);
        float gustPhase = dot(aOrigin.xz, windDir) * 0.52 - uTime * 1.75;
        // Traveling ripple propagates upward along the rising plume as each gust sweeps across the roof!
        float travelGust = 0.55 * sin(gustPhase + t * 3.4) + 0.30 * sin(gustPhase * 1.85 + t * 5.6 + 1.3);
        float puffGust = sin(uTime * 0.68 + seed * 0.17) * 0.14;
        float windEff = max(0.35, uWindStrength * (1.0 + travelGust * 0.34 + puffGust));

        // Cross-wind von Karman vortex shedding + buoyant helical eddies (organic curling S-ribbons!)
        // The curl sizes below are in world units for a chimney plume. A plume under 1.5 units tall
        // (the pipe wisp) scales them down with its height; the chimneys are all taller and keep 1.0.
        float plumeScale = min(1.0, maxH / 1.5);
        float swirlFreq = 5.8 + fract(seed * 0.71) * 2.6;
        float swirlR = (0.012 + pow(t, 1.30) * (0.30 + 0.14 * windEff)) * (0.72 + 0.55 * fract(seed * 0.37)) * plumeScale;
        float ang = t * swirlFreq + seed * 6.2831;
        float crossWave = (sin(t * 5.2 - uTime * 1.35 + gustPhase * 0.5) * 0.22 + cos(t * 3.1 - uTime * 0.72) * 0.12) * pow(t, 1.25) * windEff;
        vec2 curlXZ = vec2(
          cos(ang) * swirlR + sin(t * 10.2 + seed * 3.1) * 0.05 * t * plumeScale,
          sin(ang) * swirlR + cos(t * 8.8 + seed * 2.3) * 0.05 * t * plumeScale
        ) + windPerp * crossWave * plumeScale;

        // Buoyant rise clears the flue vertically, then bends smoothly along uWindDir; strong gusts lean the plume lower!
        float riseLean = mix(1.0, 0.80, clamp((windEff - 0.65) * 0.85, 0.0, 1.0));
        float riseY = maxH * pow(t, 0.84) * mix(1.0, riseLean, smoothstep(0.08, 0.75, t));
        float windBend = pow(t, 1.38);
        float driftScale = length(aDrift.xy);
        // Advect plume cleanly along the live global wind vector + subtle per-puff lateral spread
        vec2 windAdvect = windDir * (driftScale * 1.48 * windBend * windEff)
                        + windPerp * (aDrift.y * 0.65 * windBend);
        vec3 center = aOrigin + vec3(
          windAdvect.x + curlXZ.x,
          riseY,
          windAdvect.y + curlXZ.y
        );

        // Smooth expansion from tight chimney-pot throat -> sculpted billowing lobes -> wind-stretched trailing wisps
        float expand = 0.44 + pow(t, 0.82) * (3.35 + 0.55 * windEff);
        float radius = aDrift.z * expand;

        // Vertical draft stretch right out of flue -> gentle horizontal wind shear aloft!
        float stretchY = mix(1.36, 0.88, smoothstep(0.0, 0.38, t));
        float stretchX = mix(0.84, 1.14 + 0.16 * clamp(windEff - 0.8, 0.0, 0.8), smoothstep(0.0, 0.45, t));

        // Gentle rolling rotation unique to each puff
        float spinDir = (fract(seed * 1.93) > 0.5) ? 1.0 : -1.0;
        float rot = seed * 6.2831 + t * spinDir * (1.6 + fract(seed * 0.43) * 1.4);
        float cr = cos(rot), sr = sin(rot);
        vec2 quad = position.xy * vec2(stretchX, stretchY);
        vec2 rQuad = vec2(quad.x * cr - quad.y * sr, quad.x * sr + quad.y * cr);

        // World-space camera billboard axes (100% consistent across any zoom/DPR/FOV!)
        vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);

        vec3 worldPos = center + (camRight * rQuad.x + camUp * rQuad.y) * (radius * 2.0);

        // Smooth fade-in emerging out of the flue + gentle wispy fade-out at peak height
        float fadeIn = smoothstep(0.0, 0.085, t);
        float fadeOut = pow(1.0 - smoothstep(0.18, 1.0, t), 1.45);
        vAlpha = aDrift.w * fadeIn * fadeOut;

        vUv = uv * 2.0 - 1.0; // -1..+1 centered quad coordinates
        vAge = age;
        vSeed = seed;
        vRight = camRight * cr + camUp * sr;
        vUp    = -camRight * sr + camUp * cr;
        vViewDir = normalize(cameraPosition - worldPos);

        gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
      }
    `,
    fragmentShader: smokeFragment(look('smoke.chimney')),
  }));
  watchFragment(smokeMat, () => smokeFragment(look('smoke.chimney')));

  if (puffCount > 0) {
    const smokeMesh = new THREE.Mesh(smokeGeo, smokeMat);
    smokeMesh.name = 'chimneySmoke';
    smokeMesh.frustumCulled = false;
    smokeMesh.renderOrder = 6;
    root.add(smokeMesh);
  }

  return { uniforms: smokeUniforms };
}
