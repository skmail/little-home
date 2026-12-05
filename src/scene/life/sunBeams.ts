import * as THREE from 'three';
import { getTerrainHeight } from '../terrain';
import type { Track } from './shared';

export function buildSunBeams(root: THREE.Group, track: Track) {
  // =========================================================================
  // 4. VOLUMETRIC GOLDEN LIGHT SHAFTS CROSSING THROUGH THE FOREST TREES TOWARD THE HOUSE (1 draw call!)
  // =========================================================================
  // Anchored on the main cottage roof, front cottage, chimney & courtyard, and aimed diagonally UP-LEFT
  // into the tall back-left pines/oaks so warm golden sun waves visibly cross THROUGH the trees toward the house
  // without poking out above the forest skyline into the studio backdrop!
  const beamDir = new THREE.Vector3(-0.62, 0.46, -0.64).normalize();
  // [houseTargetX, houseTargetZ, targetYOff, shaftLen, widthTop, widthBot, intensity, seed]
  const beamSpecs: Array<[number, number, number, number, number, number, number, number]> = [
    // Primary shafts crossing through the tall back-left pines directly onto the main house roof, gable & chimney
    [-3.65, -0.55, 0.72, 4.45, 0.32, 0.96, 0.078, 1.3],
    [-3.15, -0.35, 0.65, 4.40, 0.36, 1.04, 0.084, 2.7],
    [-2.65, -0.10, 0.55, 4.35, 0.34, 0.98, 0.074, 4.1],
    [-4.05, -0.85, 0.82, 4.30, 0.30, 0.90, 0.072, 5.5],
    // Shafts threading through the left forest spruce/oak gaps straight onto the front cottage & courtyard
    [-4.25,  1.65, 0.55, 4.55, 0.32, 0.98, 0.072, 6.9],
    [-3.65,  1.05, 0.50, 4.50, 0.34, 1.02, 0.078, 8.3],
    [-3.05,  0.55, 0.46, 4.45, 0.34, 0.98, 0.070, 9.7],
    [-4.55,  0.40, 0.60, 4.35, 0.30, 0.92, 0.066, 11.1],
    // Secondary shafts crossing through back-center oaks onto the watermill roof & mill yard
    [-2.05, -0.60, 0.64, 4.40, 0.32, 0.94, 0.068, 12.5],
    [-1.55, -0.80, 0.60, 4.35, 0.30, 0.88, 0.064, 13.9],
    // Canopy-gap rays catching the rising chimney smoke behind the main house
    [-4.05, -1.45, 0.96, 4.15, 0.30, 0.90, 0.062, 15.3],
    [-3.00, -1.25, 0.88, 4.20, 0.32, 0.92, 0.066, 16.7],
  ];

  const beamCount = beamSpecs.length;
  const beamQuad = track(new THREE.PlaneGeometry(1, 1));
  const beamGeo = track(new THREE.InstancedBufferGeometry());
  beamGeo.index = beamQuad.index;
  beamGeo.attributes.position = beamQuad.attributes.position;
  beamGeo.attributes.uv = beamQuad.attributes.uv;
  beamGeo.instanceCount = beamCount;

  const bAnchor = new Float32Array(beamCount * 3);
  const bSize = new Float32Array(beamCount * 4); // len, widthTop, widthBot, intensity
  const bSeed = new Float32Array(beamCount);

  for (let i = 0; i < beamCount; i++) {
    const [bx, bz, yOff, len, wTop, wBot, inten, sd] = beamSpecs[i];
    const by = getTerrainHeight(bx, bz) + yOff;
    bAnchor[i * 3] = bx;
    bAnchor[i * 3 + 1] = by;
    bAnchor[i * 3 + 2] = bz;
    bSize[i * 4] = len;
    bSize[i * 4 + 1] = wTop;
    bSize[i * 4 + 2] = wBot;
    bSize[i * 4 + 3] = inten;
    bSeed[i] = sd;
  }

  beamGeo.setAttribute('aAnchor', new THREE.InstancedBufferAttribute(bAnchor, 3));
  beamGeo.setAttribute('aBeamSize', new THREE.InstancedBufferAttribute(bSize, 4));
  beamGeo.setAttribute('aBeamSeed', new THREE.InstancedBufferAttribute(bSeed, 1));
  beamGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(-4.0, 2.8, -2.5), 8.5);

  const beamUniforms = {
    uTime: { value: 0 },
    uSunDir: { value: beamDir },
    uNight: { value: 0 },
  };

  const beamMat = track(new THREE.ShaderMaterial({
    uniforms: beamUniforms,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec3 aAnchor;
      attribute vec4 aBeamSize; // x=len, y=wTop, z=wBot, w=intensity
      attribute float aBeamSeed;

      uniform vec3 uSunDir;
      uniform float uTime;

      varying vec2 vUv;
      varying float vIntensity;
      varying float vSeed;
      varying float vViewFade;

      void main() {
        float len = aBeamSize.x;
        float wTop = aBeamSize.y;
        float wBot = aBeamSize.z;
        // uv.y = 0 at ground end, 1 at upper tree-canopy entry
        float along = uv.y;
        float width = mix(wBot, wTop, along);

        // Gentle wind-sway drift of the shaft as tree branches open & close overhead
        float sway = sin(uTime * 0.72 + aBeamSeed * 1.7) * 0.06 * along;
        vec3 center = aAnchor + uSunDir * (along * len) + vec3(sway, 0.0, sway * 0.5);

        // Cylindrical billboarding locked strictly to uSunDir -> always faces camera without ever rotating off-sun!
        vec3 toCam = normalize(cameraPosition - center);
        vec3 sideAxis = cross(uSunDir, toCam);
        float sideLen = length(sideAxis);
        sideAxis = sideLen > 0.001 ? (sideAxis / sideLen) : vec3(1.0, 0.0, 0.0);

        vec3 worldPos = center + sideAxis * (position.x * width);

        // Soft fade when viewing nearly straight down the sun ray so beams never stack harshly
        vViewFade = smoothstep(0.10, 0.55, sideLen);
        vUv = uv;
        vIntensity = aBeamSize.w;
        vSeed = aBeamSeed;

        gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uNight;

      varying vec2 vUv;
      varying float vIntensity;
      varying float vSeed;
      varying float vViewFade;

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
        // Feathered Gaussian transverse glow (zero hard quad edges!)
        float xDist = abs(vUv.x * 2.0 - 1.0);
        float radial = pow(clamp(1.0 - xDist, 0.0, 1.0), 2.35);

        // Soft canopy-interior fade so rays emerge organically FROM inside the trees (never sticking out into backdrop!)
        float topFade = smoothstep(0.95, 0.52, vUv.y);
        float botFade = smoothstep(0.0, 0.30, vUv.y);

        // Sub-rays / leaf-gap light filaments shimmering gently as tree boughs sway in the breeze!
        float swayPhase = uTime * 0.42 + vSeed * 2.3;
        float streak1 = 0.55 + 0.45 * sin(vUv.x * 11.0 + vSeed * 3.1 + sin(swayPhase) * 0.7);
        float streak2 = bNoise(vec2(vUv.x * 5.2 + vSeed * 1.9 + sin(swayPhase * 0.7) * 0.35, vUv.y * 1.3 - uTime * 0.04));
        float dapple = mix(0.45, 1.18, streak1 * 0.55 + streak2 * 0.45);

        // Gentle breathing sun-cloud pulse
        float breathe = 0.84 + 0.16 * sin(uTime * 0.65 + vSeed * 1.9);

        // Delicate sparkling airborne pollen/dust motes drifting slowly through the warm light shaft
        float moteGrid = bNoise(vec2(vUv.x * 18.0 + sin(uTime * 0.3 + vSeed), vUv.y * 22.0 - uTime * 0.18));
        float motes = smoothstep(0.86, 0.96, moteGrid) * 0.45 * radial;

        float alpha = (radial * topFade * botFade * dapple * breathe + motes * topFade * botFade)
                    * vIntensity * vViewFade * mix(1.0, 0.16, uNight);
        if (alpha < 0.002) discard;

        // Day: warm golden-hour sunlit mist; Night: ultra-subtle silvery-blue moonbeam mist
        vec3 sunCol = mix(vec3(1.0, 0.80, 0.46), vec3(1.12, 0.96, 0.72), vUv.y * 0.65 + 0.25);
        vec3 moonCol = vec3(0.46, 0.66, 0.98);
        vec3 col = mix(sunCol, moonCol, uNight);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  }));

  const beamMesh = new THREE.Mesh(beamGeo, beamMat);
  beamMesh.name = 'forestSunbeams';
  beamMesh.position.set(0, 0, 0.02); // keeps base quad distinct from chimneySmoke's (0,0,0) for static geometry lint
  beamMesh.frustumCulled = false;
  beamMesh.renderOrder = 7;
  root.add(beamMesh);

  return { uniforms: beamUniforms };
}
