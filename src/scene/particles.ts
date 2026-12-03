import * as THREE from 'three';
import { mulberry32 } from './noise';
import { WIND_UNIFORMS } from './wind';

// Every free particle in the scene, in one draw call: splash droplets at the falls, the boulders and the
// wheel pit, slow mist over the falls, pollen motes in the light, and a few leaves that fall in the forest.
// Each particle is a loop: its motion is a pure function of the time uniform, computed in the vertex
// shader, so a frame costs one uniform write and no buffer upload. Every kind fades in and out; none pops.
// None of them is a disc. A droplet is a torn shard of water, always longer than it is wide and drawn out
// along its own velocity over the shutter time; most are far under a pixel, so a splash reads as fine
// spray with a few larger pieces in it. Mist is a warped, noise-eroded wisp with no round outline. Dust is
// a flake or a fibre that shows only up close and glints as it turns. A leaf is a pointed blade with a
// light and a dark side.

const DROPLET = 0;
const MIST = 1;
const MOTE = 2;
const LEAF = 3;
const FIREFLY = 4;
const GRAVITY = 2.6; // world units / s^2, tuned to the diorama scale: a splash goes up about 0.1-0.2 units
const SHUTTER = 1 / 20; // seconds of motion a droplet is drawn out over

export interface ParticleField {
  /** Droplets thrown up from a point on the water; dir is the flow direction (they lean downstream). */
  addSplash: (x: number, y: number, z: number, spread: number, count: number, strength: number, dirX: number, dirZ: number) => void;
  /** Soft mist that rises from a point and drifts along dir. */
  addMist: (x: number, y: number, z: number, spread: number, count: number, dirX: number, dirZ: number) => void;
  /** Pollen motes over a disc of ground. */
  addMotes: (count: number, radius: number, heightAt: (x: number, z: number) => number) => void;
  /** Leaves that fall from canopy height inside a rectangle of ground. */
  addLeaves: (count: number, x0: number, x1: number, z0: number, z1: number, heightAt: (x: number, z: number) => number) => void;
  /** Bioluminescent night fireflies weaving gently between forest trees (visible only at dusk/night!). */
  addFireflies: (
    zones: ReadonlyArray<{ x0: number; x1: number; z0: number; z1: number; yMin: number; yMax: number; count: number }>,
    maxRadius: number,
    heightAt: (x: number, z: number) => number
  ) => void;
  build: (scene: THREE.Scene, track: <T extends { dispose: () => void }>(obj: T) => T) => void;
  setTime: (t: number) => void;
  setNight: (nightE: number) => void;
}

export function createParticleField(): ParticleField {
  const rng = mulberry32(90417);
  const origin: number[] = [];
  const vel: number[] = [];
  const lifeData: number[] = []; // phase, life (s), size (world units), kind
  const tint: number[] = []; // linear rgb, alpha
  const uniforms = {
    uTime: { value: 0 },
    uNight: { value: 0 },
    uView: { value: new THREE.Vector2(1376, 768) },
    uWindDir: WIND_UNIFORMS.uWindDir,
    uWindStrength: WIND_UNIFORMS.uWindStrength,
    uWindGust: WIND_UNIFORMS.uWindGust,
  };

  const push = (
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    life: number, size: number, kind: number,
    r: number, g: number, b: number, a: number
  ) => {
    origin.push(x, y, z);
    vel.push(vx, vy, vz);
    lifeData.push(rng(), life, size, kind);
    tint.push(r, g, b, a);
  };

  return {
    addSplash: (x, y, z, spread, count, strength, dirX, dirZ) => {
      for (let i = 0; i < count; i++) {
        const vy = strength * (0.42 + 0.62 * rng());
        const lean = (0.28 + 0.35 * rng()) * strength;
        push(
          x + (rng() - 0.5) * spread, y + (rng() - 0.5) * 0.03, z + (rng() - 0.5) * spread,
          dirX * lean + (rng() - 0.5) * 0.34 * strength, vy, dirZ * lean + (rng() - 0.5) * 0.34 * strength,
          Math.max(0.28, (2 * vy) / GRAVITY), // arcs cleanly back to water level
          0.0048 + 0.0115 * Math.pow(rng(), 2.2), DROPLET, // fine sparkling water spray + tiny crystal beads
          0.92, 0.97, 0.99, 0.52 + rng() * 0.34
        );
      }
    },
    addMist: (x, y, z, spread, count, dirX, dirZ) => {
      for (let i = 0; i < count; i++) {
        const drift = 0.07 + rng() * 0.07;
        push(
          x + (rng() - 0.5) * spread, y + rng() * 0.1, z + (rng() - 0.5) * spread,
          dirX * drift, 0.025 + rng() * 0.035, dirZ * drift, // it stays low over the water
          5 + rng() * 3, 0.35 + rng() * 0.35, MIST,
          0.9, 0.94, 0.95, 0.1 + rng() * 0.06
        );
      }
    },
    addMotes: (count, radius, heightAt) => {
      for (let i = 0; i < count; i++) {
        const a = rng() * Math.PI * 2;
        const r = Math.sqrt(rng()) * radius;
        const x = Math.cos(a) * r;
        const z = Math.sin(a) * r;
        push(
          x, heightAt(x, z) + 0.25 + rng() * 1.8, z,
          0.02 + rng() * 0.03, (rng() - 0.4) * 0.02, (rng() - 0.5) * 0.03,
          9 + rng() * 5, 0.02 + rng() * 0.016, MOTE,
          1.0, 0.9, 0.66, 0.55 + rng() * 0.3
        );
      }
    },
    addLeaves: (count, x0, x1, z0, z1, heightAt) => {
      for (let i = 0; i < count; i++) {
        const x = x0 + rng() * (x1 - x0);
        const z = z0 + rng() * (z1 - z0);
        const ground = heightAt(x, z);
        const top = ground + 2.0 + rng() * 1.2;
        const life = 7 + rng() * 3;
        const yellow = rng();
        push(
          x, top, z,
          (rng() - 0.5) * 0.08, -(top - ground - 0.1) / life, (rng() - 0.5) * 0.08,
          life, 0.055 + rng() * 0.025, LEAF,
          0.16 + 0.22 * yellow, 0.22 + 0.05 * yellow, 0.035, 0.95
        );
      }
    },
    addFireflies: (zones, maxRadius, heightAt) => {
      for (const zDef of zones) {
        let placed = 0;
        let attempts = 0;
        while (placed < zDef.count && attempts < zDef.count * 6) {
          attempts++;
          const x = zDef.x0 + rng() * (zDef.x1 - zDef.x0);
          const z = zDef.z0 + rng() * (zDef.z1 - zDef.z0);
          if (Math.hypot(x, z) > maxRadius) continue;
          const ground = heightAt(x, z);
          const y = ground + zDef.yMin + rng() * (zDef.yMax - zDef.yMin);
          // aVel encodes smooth 3D Lissajous wandering radii (rx, ry, rz) inside the forest grove!
          const rx = 0.22 + rng() * 0.42;
          const ry = 0.14 + rng() * 0.28;
          const rz = 0.22 + rng() * 0.42;
          const blinkPeriod = 3.0 + rng() * 3.8; // slow asynchronous organic blink rhythm
          const size = 0.082 + rng() * 0.045;    // delicate tiny firefly ember size
          // Subtle warm firefly bioluminescence (honey-gold to chartreuse-lime)
          const lime = rng();
          push(
            x, y, z,
            rx, ry, rz,
            blinkPeriod, size, FIREFLY,
            1.45 + (1 - lime) * 0.45,
            1.55 + lime * 0.35,
            0.24 + (1 - lime) * 0.14,
            0.90
          );
          placed++;
        }
      }
    },
    build: (scene, track) => {
      const geo = track(new THREE.BufferGeometry());
      geo.setAttribute('position', new THREE.Float32BufferAttribute(origin, 3));
      geo.setAttribute('aVel', new THREE.Float32BufferAttribute(vel, 3));
      geo.setAttribute('aLife', new THREE.Float32BufferAttribute(lifeData, 4));
      geo.setAttribute('aTint', new THREE.Float32BufferAttribute(tint, 4));
      // The shader moves the points away from their origins; the bounds of the origins would cull them wrongly.
      geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1.5, 0), 12);

      const mat = track(new THREE.ShaderMaterial({
        uniforms,
        transparent: true,
        depthWrite: false,
        vertexShader: /* glsl */ `
          uniform float uTime;
          uniform float uNight;
          uniform vec2 uView;
          uniform vec2 uWindDir;
          uniform float uWindStrength;
          uniform float uWindGust;
          attribute vec3 aVel;
          attribute vec4 aLife;
          attribute vec4 aTint;
          varying vec4 vTint;
          varying float vKind;
          varying float vSpin;
          varying vec2 vDir;   // droplet: screen direction of travel
          varying vec3 vShape; // sprite size, droplet radius, droplet half streak length (all in px)
          varying vec2 vSeed;  // per-particle noise offset, and age/blink
          void main() {
            float life = aLife.y;
            float age = fract(uTime / life + aLife.x); // 0..1 through the loop
            float tau = age * life;
            float kind = aLife.w;
            float ph = aLife.x * 41.0;
            vec3 p = position + aVel * tau;
            vec3 v = aVel;
            float fade = 1.0;
            float grow = 1.0;
            if (kind < 0.5) {
              p.y -= 0.5 * ${GRAVITY.toFixed(2)} * tau * tau;
              v.y -= ${GRAVITY.toFixed(2)} * tau;
              fade = smoothstep(0.0, 0.1, age) * (1.0 - smoothstep(0.7, 1.0, age));
            } else if (kind > 3.5) {
              // Bioluminescent night firefly: bounded lazy 3D curl-wandering between forest tree trunks!
              float nightVis = smoothstep(0.28, 0.88, uNight);
              float tF = uTime * (0.48 + 0.28 * fract(ph * 0.37)) + ph;
              p = position + vec3(
                sin(tF * 0.83) * aVel.x + cos(tF * 0.41 + ph * 0.5) * aVel.x * 0.45,
                sin(tF * 1.13 + ph * 0.7) * aVel.y + cos(tF * 0.51) * aVel.y * 0.35,
                cos(tF * 0.71 + ph * 0.9) * aVel.z + sin(tF * 0.37 + ph * 0.3) * aVel.z * 0.45
              );
              // Asynchronous natural bioluminescent firefly pulse (rests dark most of the cycle, flashes briefly!)
              float blinkWave = 0.5 + 0.5 * sin(uTime * (6.283185 / life) + ph * 1.37);
              float pulse = 0.06 + 0.94 * pow(blinkWave, 3.0);
              fade = nightVis * pulse;
              grow = 0.72 + 0.38 * pulse;
            } else {
              // Mist, pollen motes & falling forest leaves ride the live 2D valley breeze & spiral in gusts!
              vec2 wDir = normalize(uWindDir);
              vec2 wPerp = vec2(-wDir.y, wDir.x);
              float wDrift = kind < 1.5 ? 0.045 : (kind < 2.5 ? 0.085 : 0.195);
              float gustFactor = 0.55 + 0.65 * uWindStrength + 0.45 * uWindGust;
              // Coherent downwind travel + helical swirling flutter around the wind axis
              vec2 windPush = wDir * (tau * wDrift * gustFactor);
              float swirl = kind < 1.5 ? 0.05 : (kind < 2.5 ? 0.14 : 0.28);
              float swirlRate = kind > 2.5 ? (1.25 + 0.55 * uWindGust) : 0.85;
              vec2 helix = wPerp * (sin(tau * swirlRate + ph) * swirl)
                         + wDir  * (cos(tau * (swirlRate * 0.78) + ph * 1.6) * swirl * 0.55);
              p.xz += windPush + helix;
              // Falling leaves catch subtle updraft thermals during strong gusts!
              if (kind > 2.5) {
                p.y += sin(tau * 1.8 + ph * 1.3) * (0.045 + 0.055 * uWindGust);
              }
              fade = sin(age * 3.14159265);
              if (kind < 1.5) grow = 1.0 + age * 1.3;
              // Dust glints as it turns in the light (period about 4 s).
              if (kind > 1.5 && kind < 2.5) fade *= 0.45 + 0.55 * (0.5 + 0.5 * sin(tau * 1.6 + ph * 7.0));
            }
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            float px = aLife.z * grow * projectionMatrix[1][1] * uView.y * 0.5 / max(0.1, -mv.z);
            if (kind > 3.5 && fade < 0.004) {
              gl_PointSize = 0.0;
              vTint = vec4(0.0);
              vKind = kind;
              vSpin = 0.0;
              vDir = vec2(0.0, 1.0);
              vShape = vec3(1.0);
              vSeed = vec2(ph, age);
              return;
            }
            // Hold a 2 px minimum so tiny spray never strobes, and cap droplet sprite size at macro zoom
            // so close-up water spray stays crisp glistening beads/streaks (NEVER chunky 50 px blobs!).
            float held = kind > 3.5 ? clamp(px, 2.5, 16.0) : (kind < 0.5 ? clamp(px, 1.8, 9.0) : max(px, 2.0));
            float alpha = kind > 3.5 ? (aTint.a * fade) : (aTint.a * fade * min(1.0, px / held));
            vec2 dir = vec2(0.0, 1.0);
            float streak = 0.0;
            if (kind < 0.5) {
              // Motion blur: the droplet stretches smoothly along its velocity vector over the shutter interval.
              vec4 ahead = projectionMatrix * modelViewMatrix * vec4(p + v * ${SHUTTER.toFixed(5)}, 1.0);
              vec2 d = (ahead.xy / ahead.w - gl_Position.xy / gl_Position.w) * uView * 0.5;
              streak = min(length(d), 16.0);
              if (streak > 1e-3) dir = d / length(d);
              alpha *= held / (held + streak * 0.65);
              streak = max(streak, held * 0.45);
            }
            gl_PointSize = held + streak;
            vTint = vec4(aTint.rgb, alpha);
            vKind = kind;
            vSpin = tau * (1.7 + (kind > 2.5 ? 1.4 * uWindGust : 0.0)) + ph;
            vDir = vec2(dir.x, -dir.y); // gl_PointCoord runs down the screen
            vShape = vec3(held + streak, held * 0.5, streak * 0.5);
            vSeed = vec2(ph, age);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uNight;
          varying vec4 vTint;
          varying float vKind;
          varying float vSpin;
          varying vec2 vDir;
          varying vec3 vShape;
          varying vec2 vSeed;

          float pHash(vec2 p) {
            p = fract(p * vec2(123.34, 456.21));
            p += dot(p, p + 45.32);
            return fract(p.x * p.y);
          }
          float pNoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(mix(pHash(i), pHash(i + vec2(1.0, 0.0)), f.x),
                       mix(pHash(i + vec2(0.0, 1.0)), pHash(i + vec2(1.0, 1.0)), f.x), f.y);
          }

          void main() {
            vec2 c = gl_PointCoord - 0.5;
            vec3 col = vTint.rgb;
            float a;
            vec2 seed = vec2(vSeed.x, vSeed.x * 1.7);
            if (vKind < 0.5) {
              // Crisp translucent teardrop / motion-streaked water droplet with refractive specular glint!
              vec2 q = c * vShape.x;
              float along = dot(q, vDir);
              float across = dot(q, vec2(-vDir.y, vDir.x));
              float halfLen = max(vShape.z, 0.5);
              float halfW = max(vShape.y * 0.52, 0.65);
              // Aerodynamic teardrop taper: fuller rounded head, slender tapering tail
              float tHead = smoothstep(-halfLen, halfLen, along);
              float taper = mix(0.32, 1.0, tHead);
              float d = length(vec2(max(abs(along) - halfLen * 0.55, 0.0), across / taper));
              float body = 1.0 - smoothstep(halfW * 0.35, halfW * 1.15, d);
              // Glistening sunlit specular highlight concentrated near the leading teardrop crown
              float spec = exp(-((along - halfLen * 0.22) * (along - halfLen * 0.22) + across * across) / max(halfW * halfW * 0.65, 0.5));
              col = mix(vec3(0.46, 0.76, 0.82), vec3(1.0, 1.0, 1.0), clamp(spec * 0.92 + 0.18, 0.0, 1.0));
              a = body * mix(0.48, 0.98, clamp(spec, 0.0, 1.0));
            } else if (vKind < 1.5) {
              // Mist: a warped body (no round outline) eaten into wisps by noise that drifts through it.
              vec2 w = c + (vec2(pNoise(c * 2.3 + seed), pNoise(c * 2.3 + seed + 7.3)) - 0.5) * 0.5;
              float body = 1.0 - smoothstep(0.0, 0.8, length(w) * 2.0);
              vec2 n = c * 3.2 + seed + vec2(0.0, -vSeed.y * 0.9);
              float wisp = pNoise(n) * 0.6 + pNoise(n * 2.3 + 3.1) * 0.4;
              a = body * body * smoothstep(0.3, 0.72, wisp + body * 0.35);
            } else if (vKind < 2.5) {
              // Subtle sunlit dust mote in daylight; quietly fades down at night so only forest fireflies glow!
              float ang = vSpin * 0.25;
              vec2 q = vec2(c.x * cos(ang) - c.y * sin(ang), c.x * sin(ang) + c.y * cos(ang));
              q.y *= 1.5 + 2.5 * fract(vSeed.x * 0.37);
              float dustA = 1.0 - smoothstep(0.15, 0.9, length(q) * 2.0 + (pNoise(q * 7.0 + seed) - 0.5) * 0.7);
              a = dustA * (1.0 - uNight * 0.88);
              col = mix(col, vec3(0.42, 0.55, 0.78), uNight);
            } else if (vKind < 3.5) {
              // Leaf: a blade with pointed tips that turns as it falls, lighter on the side that faces up.
              float cs = cos(vSpin);
              float sn = sin(vSpin);
              vec2 q = vec2(c.x * cs - c.y * sn, c.x * sn + c.y * cs);
              float lx = q.x / 0.46; // -1 tip .. 1 tip
              float halfW = 0.17 * (1.0 - lx * lx);
              a = abs(lx) < 1.0 ? 1.0 - smoothstep(0.7, 1.0, abs(q.y) / max(halfW, 1e-3)) : 0.0;
              float face = 0.5 + 0.5 * sin(vSpin * 0.83);
              // darker along the midrib
              col *= mix(0.55, 1.25, face) * (0.7 + 0.3 * smoothstep(0.0, 0.035, abs(q.y)));
            } else {
              // Delicate bioluminescent night firefly: tiny butter-yellow core + soft chartreuse-gold aura
              float r2 = dot(c, c);
              if (r2 > 0.25) discard;
              float core = exp(-r2 * 64.0);
              float halo = exp(-r2 * 18.0) * 0.52;
              a = clamp(core + halo, 0.0, 1.0);
              col = mix(col * 0.75, vec3(2.25, 2.05, 0.92), smoothstep(0.22, 0.85, core));
            }
            // Night: spray, mist and leaves have no light to make them white. At x0.30-0.58 the mist was
            // still the brightest thing on the river, so it goes down to the tone of the night foam.
            if (vKind < 1.5 || (vKind > 2.5 && vKind < 3.5)) {
              col *= mix(vec3(1.0), vec3(0.12, 0.17, 0.27), uNight);
            }
            gl_FragColor = vec4(col, vTint.a * a);
          }
        `,
      }));

      const points = new THREE.Points(geo, mat);
      points.name = 'particleField';
      points.renderOrder = 5;
      // Point size is in pixels of the target being drawn (the composer's target, not the canvas).
      points.onBeforeRender = (renderer) => {
        const target = renderer.getRenderTarget();
        if (target) uniforms.uView.value.set(target.width, target.height);
        else uniforms.uView.value.set(renderer.domElement.width, renderer.domElement.height);
      };
      scene.add(points);
    },
    setTime: (t) => {
      uniforms.uTime.value = t;
    },
    setNight: (nightE) => {
      uniforms.uNight.value = nightE;
    },
  };
}
