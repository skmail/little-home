import * as THREE from 'three';
import { glsl, look, watchLook } from '../look/layer';
import type { SkyDome, SkyTone } from '../look/atlas/sky';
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

/** The loose clouds' uniform array length (NEAR_MAX in glsl/sky/main.glsl). */
const NEAR_MAX = 12;
/** The orbit camera's farthest reach (main.ts maxDistance) plus a margin: a cloud closer in floats under the plate. */
const CAMERA_REACH = 42;
/** Bounds of one loose cloud as a share of its radius (squash 0.6 times bound 1.4, near.glsl). */
const NEAR_HALF_HEIGHT = 0.84;
const NEAR_BOUND = 1.4;

interface NearCloud {
  ring: number;
  angle: number;
  y: number;
  radius: number;
}

/** The loose clouds, from a fixed seed: spread round the plate by the golden angle, the rest random. */
function placeNear(near: SkyDome['near']): NearCloud[] {
  let seed = 0x2f6b3a1;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const lerp = ([a, b]: [number, number], t: number) => a + (b - a) * t;
  const out: NearCloud[] = [];
  for (let i = 0; i < Math.min(near.count, NEAR_MAX); i++) {
    const radius = lerp(near.size, rand());
    // Stratified out along the ring, so they are not all near or all far.
    const ring = lerp(near.ring, (i + rand()) / near.count);
    let y = lerp(near.height, rand());
    if (ring - radius * NEAR_BOUND < CAMERA_REACH) y = Math.min(y, -0.5 - radius * NEAR_HALF_HEIGHT * NEAR_BOUND);
    out.push({ ring, angle: i * 2.39996 + rand() * 0.6, y, radius });
  }
  return out;
}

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
  setLighting: (e: number, key: THREE.DirectionalLight, sunAmount: number, moonAmount: number) => void;
  setTime: (time: number) => void;
}

/** A colour of a SkyTone at blend e: day -> dusk -> night, as the rest of the light. */
function blendTone(out: THREE.Color, t: { day: THREE.Color; dusk: THREE.Color; night: THREE.Color }, e: number): THREE.Color {
  return e <= 0.5 ? out.copy(t.day).lerp(t.dusk, e * 2) : out.copy(t.dusk).lerp(t.night, (e - 0.5) * 2);
}

/**
 * The procedural sky (sky.dome and the rig's sky colours): gradient, the sun's warmth and disc,
 * drifting clouds; by night stars and the moon. One full-screen triangle; no textures.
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
    return { dome, zenith: tone(rig.sky.zenith), horizon: tone(rig.sky.horizon), nadir: tone(rig.sky.nadir), lit, shade: tone(dome.clouds.shade) };
  };
  let v = read();

  const geometry = track(new THREE.BufferGeometry());
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const uniforms = {
    uZenith: { value: new THREE.Color() },
    uHorizon: { value: new THREE.Color() },
    uNadir: { value: new THREE.Color() },
    uGradient: { value: 0 },
    uLightDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunColor: { value: new THREE.Color() },
    uSun: { value: new THREE.Vector4() },
    uCloudShape: { value: new THREE.Vector4() },
    uCloudDrift: { value: new THREE.Vector2() },
    uCloudLit: { value: new THREE.Color() },
    uCloudShade: { value: new THREE.Color() },
    uCloudOpacity: { value: 0 },
    uSea: { value: new THREE.Vector4() },
    uNearClouds: { value: Array.from({ length: NEAR_MAX }, () => new THREE.Vector4()) },
    uNear: { value: new THREE.Vector4() },
    uTime: { value: 0 },
    uStars: { value: new THREE.Vector4() },
    uStarSize: { value: 0 },
    uStarColor: { value: new THREE.Color() },
    uMoon: { value: new THREE.Vector4() },
    uMoonColor: { value: new THREE.Color() },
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

  let near: NearCloud[] = [];
  let time = 0;
  // Each cloud orbits the plate at its own ring: speed is along the ring, so far ones turn slower.
  const setNear = () => {
    const speed = v.dome.near.speed;
    uniforms.uNearClouds.value.forEach((u, i) => {
      const c = near[i];
      if (!c) return void u.set(0, 0, 0, 0);
      const a = c.angle + (time * speed) / c.ring;
      u.set(Math.cos(a) * c.ring, c.y, Math.sin(a) * c.ring, c.radius);
    });
  };
  const setDome = () => {
    const { dome } = v;
    uniforms.uGradient.value = dome.gradient;
    uniforms.uSun.value.set(dome.sun.warmth, dome.sun.spread, (dome.sun.radius * Math.PI) / 180, dome.sun.brightness);
    uniforms.uCloudShape.value.set(dome.clouds.cover, dome.clouds.softness, dome.clouds.scale, dome.clouds.horizon);
    uniforms.uCloudDrift.value.set(...dome.clouds.drift);
    uniforms.uCloudOpacity.value = dome.clouds.opacity;
    uniforms.uSea.value.set(dome.sea.cover, dome.sea.softness, dome.sea.scale, dome.sea.horizon);
    uniforms.uNear.value.set(dome.near.lobes, dome.near.reach, dome.near.density, dome.near.boil);
    near = placeNear(dome.near);
    setNear();
    const deg = Math.PI / 180;
    uniforms.uStars.value.x = dome.stars.density;
    uniforms.uStars.value.y = dome.stars.chance;
    uniforms.uStars.value.z = dome.stars.brightness;
    uniforms.uStarSize.value = dome.stars.size * deg;
    uniforms.uStarColor.value.set(dome.stars.color);
    uniforms.uMoon.value.x = dome.moon.radius * deg;
    uniforms.uMoon.value.y = dome.moon.brightness;
    uniforms.uMoon.value.z = dome.moon.glow;
    uniforms.uMoonColor.value.set(dome.moon.color);
  };
  setDome();

  let lastE = 0;
  let lastKey: THREE.DirectionalLight | null = null;
  let lastSun = 1;
  let lastMoon = 0;
  const setLighting = (e: number, key: THREE.DirectionalLight, sunAmount: number, moonAmount: number) => {
    lastE = e;
    lastKey = key;
    lastSun = sunAmount;
    lastMoon = moonAmount;
    blendTone(uniforms.uZenith.value, v.zenith, e);
    blendTone(uniforms.uHorizon.value, v.horizon, e);
    blendTone(uniforms.uNadir.value, v.nadir, e);
    blendTone(uniforms.uCloudLit.value, v.lit, e);
    blendTone(uniforms.uCloudShade.value, v.shade, e);
    uniforms.uLightDir.value.copy(key.position).normalize();
    uniforms.uSunColor.value.copy(key.color).multiplyScalar(sunAmount);
    // Stars come out in the second half of dusk, after the sun is down, so they never pop in.
    const t = Math.min(1, Math.max(0, (e - 0.55) / 0.4));
    uniforms.uStars.value.w = t * t * (3 - 2 * t);
    uniforms.uMoon.value.w = moonAmount;
  };

  if (import.meta.hot) {
    watchLook(read, (next) => {
      v = next;
      setDome();
      if (lastKey) setLighting(lastE, lastKey, lastSun, lastMoon);
    });
    watchFragment(material, () => glsl(look('sky.dome').fragmentShader));
  }

  return {
    setLighting,
    setTime: (t) => {
      time = t;
      uniforms.uTime.value = t;
      setNear();
    },
  };
}
