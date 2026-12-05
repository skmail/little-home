import * as THREE from 'three';
import { glsl, look, watchLook } from '../look/layer';
import type { SkyTone } from '../look/atlas/sky';
import { linearForDisplay } from './tone';
import { watchFragment } from './water';
import type { SceneVariant } from './params';

/** The sky's object name: the walk grid skips it (it is not ground). */
export const SKY_NAME = 'sky';

/**
 * Drawn after every opaque mesh (the backdrop is 1, drawOrder.ts): at the far plane with a depth
 * test, so early-Z leaves it only the pixels nothing covered.
 */
const SKY_RENDER_ORDER = 2;

const VERTEX = /* glsl */ `
  varying vec3 vRay;
  void main() {
    // One triangle over the screen, at the far plane. The ray through each corner, in world space.
    vec4 far = inverse(projectionMatrix) * vec4(position.xy, 1.0, 1.0);
    vRay = transpose(mat3(viewMatrix)) * (far.xyz / far.w);
    gl_Position = vec4(position.xy, 1.0, 1.0);
  }
`;

export interface Sky {
  /** The day/night blend (0 day, 0.5 dusk, 1 night) and the key light, as the lighting controller sets them. */
  setLighting: (e: number, key: THREE.DirectionalLight, sunAmount: number) => void;
  setTime: (time: number) => void;
}

/** A colour of a SkyTone at blend e: day -> dusk -> night, as the rest of the light. */
function blendTone(out: THREE.Color, t: { day: THREE.Color; dusk: THREE.Color; night: THREE.Color }, e: number): THREE.Color {
  return e <= 0.5 ? out.copy(t.day).lerp(t.dusk, e * 2) : out.copy(t.dusk).lerp(t.night, (e - 0.5) * 2);
}

/**
 * The procedural sky (sky.dome and the rig's sky colours): gradient, the sun's warmth and disc,
 * drifting clouds. One full-screen triangle; no textures.
 */
export function buildSky(scene: THREE.Scene, variant: SceneVariant, track: <T extends { dispose: () => void }>(obj: T) => T): Sky {
  const read = () => {
    const exposure = look('light.exposure');
    const rig = look(`light.${variant}`);
    const dome = look('sky.dome');
    const linear = (hex: number) => linearForDisplay((hex >> 16) & 255, (hex >> 8) & 255, hex & 255, exposure);
    const tone = (t: SkyTone) => ({ day: linear(t.day), dusk: linear(t.dusk), night: linear(t.night) });
    // The sunlit cloud side by day takes the hue of this scene's sun (brightest channel = 1), half strength.
    const sunHue = new THREE.Color(rig.key.color);
    sunHue.multiplyScalar(1 / Math.max(sunHue.r, sunHue.g, sunHue.b)).lerp(new THREE.Color(1, 1, 1), 0.5);
    const lit = tone(dome.clouds.lit);
    lit.day.multiply(sunHue);
    return { dome, zenith: tone(rig.sky.zenith), horizon: tone(rig.sky.horizon), lit, shade: tone(dome.clouds.shade) };
  };
  let v = read();

  const geometry = track(new THREE.BufferGeometry());
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const uniforms = {
    uZenith: { value: new THREE.Color() },
    uHorizon: { value: new THREE.Color() },
    uGradient: { value: 0 },
    uLightDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunColor: { value: new THREE.Color() },
    uSun: { value: new THREE.Vector4() },
    uCloudShape: { value: new THREE.Vector4() },
    uCloudDrift: { value: new THREE.Vector2() },
    uCloudLit: { value: new THREE.Color() },
    uCloudShade: { value: new THREE.Color() },
    uCloudOpacity: { value: 0 },
    uTime: { value: 0 },
  };
  const material = track(new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERTEX,
    fragmentShader: glsl(v.dome.fragmentShader),
    depthWrite: false,
  }));
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = SKY_NAME;
  mesh.frustumCulled = false;
  mesh.renderOrder = SKY_RENDER_ORDER;
  // The triangle's vertices are screen corners, not world positions: never a hit.
  mesh.raycast = () => {};
  scene.add(mesh);

  const setDome = () => {
    const { dome } = v;
    uniforms.uGradient.value = dome.gradient;
    uniforms.uSun.value.set(dome.sun.warmth, dome.sun.spread, (dome.sun.radius * Math.PI) / 180, dome.sun.brightness);
    uniforms.uCloudShape.value.set(dome.clouds.cover, dome.clouds.softness, dome.clouds.scale, dome.clouds.horizon);
    uniforms.uCloudDrift.value.set(...dome.clouds.drift);
    uniforms.uCloudOpacity.value = dome.clouds.opacity;
  };
  setDome();

  let lastE = 0;
  let lastKey: THREE.DirectionalLight | null = null;
  let lastSun = 1;
  const setLighting = (e: number, key: THREE.DirectionalLight, sunAmount: number) => {
    lastE = e;
    lastKey = key;
    lastSun = sunAmount;
    blendTone(uniforms.uZenith.value, v.zenith, e);
    blendTone(uniforms.uHorizon.value, v.horizon, e);
    blendTone(uniforms.uCloudLit.value, v.lit, e);
    blendTone(uniforms.uCloudShade.value, v.shade, e);
    uniforms.uLightDir.value.copy(key.position).normalize();
    uniforms.uSunColor.value.copy(key.color).multiplyScalar(sunAmount);
  };

  if (import.meta.hot) {
    watchLook(read, (next) => {
      v = next;
      setDome();
      if (lastKey) setLighting(lastE, lastKey, lastSun);
    });
    watchFragment(material, () => glsl(look('sky.dome').fragmentShader));
  }

  return {
    setLighting,
    setTime: (time) => {
      uniforms.uTime.value = time;
    },
  };
}
