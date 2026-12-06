// Foliage brush sensor and wading water-splash particle system for first-person walking.
import * as THREE from 'three';
import type { FoliageBrushContact } from '../firstPerson';
import { WATER_ENV_UNIFORMS } from '../scene/water';

export interface FoliagePoint {
  x: number;
  y: number;
  z: number;
  r: number;
  h: number;
  kind: 0 | 1 | 2 | 3 | 4 | 5; // 0:grass 1:fern 2:flower 3:reed 4:bush 5:pine
}

export const FOLIAGE_MESH_KIND: Array<{ re: RegExp; kind: FoliagePoint['kind']; radius: number; vertHalf: number; yOff: number }> = [
  { re: /^grassTufts$/i, kind: 0, radius: 0.42, vertHalf: 0.45, yOff: 0.08 },
  { re: /^fernRosettes$/i, kind: 1, radius: 0.64, vertHalf: 0.52, yOff: 0.16 },
  { re: /^wildflowerStems$|^wildflowerSpires$/i, kind: 2, radius: 0.48, vertHalf: 0.50, yOff: 0.14 },
  { re: /^riverbankReedsAndCattails$/i, kind: 3, radius: 0.62, vertHalf: 0.65, yOff: 0.24 },
  { re: /^bushFoliage$/i, kind: 4, radius: 0.66, vertHalf: 0.68, yOff: 0.0 },
  { re: /^pineBoughs$/i, kind: 5, radius: 0.88, vertHalf: 0.72, yOff: -0.06 },
];

/**
 * Spatial-hashed botanical proximity sensor built once from the live instanced vegetation meshes.
 * Reports per-type contact density (0..1) in O(1) time with zero per-frame allocations so audio foley
 * can layer distinct rustles for grass, ferns, flowers, reeds, leafy bushes, and spruce boughs.
 */
export class FoliageSensor {
  private readonly pts: FoliagePoint[] = [];
  private readonly grid = new Map<number, number[]>();
  private readonly cellSize = 0.92;

  /** The plants under `roots`: the scene, or (dev) the scene with a rebuilt section's new root in place. */
  constructor(roots: readonly THREE.Object3D[]) {
    for (const root of roots) root.updateMatrixWorld(true);
    const instMat = new THREE.Matrix4();
    const worldMat = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3();

    for (const root of roots) root.traverse((obj) => {
      if (!(obj instanceof THREE.InstancedMesh) || !obj.visible || !obj.name) return;
      const spec = FOLIAGE_MESH_KIND.find((s) => s.re.test(obj.name));
      if (!spec) return;

      for (let i = 0; i < obj.count; i++) {
        obj.getMatrixAt(i, instMat);
        worldMat.multiplyMatrices(obj.matrixWorld, instMat);
        worldMat.decompose(pos, quat, scl);
        const avgS = Math.max(0.45, Math.min(2.2, (Math.abs(scl.x) + Math.abs(scl.z)) * 0.5));
        const r = spec.radius * Math.min(1.65, Math.sqrt(avgS));
        const idx = this.pts.length;
        this.pts.push({
          x: pos.x,
          y: pos.y + spec.yOff * avgS,
          z: pos.z,
          r,
          h: spec.vertHalf,
          kind: spec.kind,
        });
        const ix = Math.floor(pos.x / this.cellSize);
        const iz = Math.floor(pos.z / this.cellSize);
        const key = this.cellKey(ix, iz);
        let bucket = this.grid.get(key);
        if (!bucket) {
          bucket = [];
          this.grid.set(key, bucket);
        }
        bucket.push(idx);
      }
    });
  }

  get count(): number {
    return this.pts.length;
  }

  private cellKey(ix: number, iz: number): number {
    return ((ix + 4096) & 0x1fff) | (((iz + 4096) & 0x1fff) << 13);
  }

  sample(x: number, torsoY: number, z: number, out: FoliageBrushContact): void {
    let g = 0;
    let fe = 0;
    let fl = 0;
    let re = 0;
    let bu = 0;
    let pi = 0;

    const ix0 = Math.floor((x - 1.05) / this.cellSize);
    const ix1 = Math.floor((x + 1.05) / this.cellSize);
    const iz0 = Math.floor((z - 1.05) / this.cellSize);
    const iz1 = Math.floor((z + 1.05) / this.cellSize);

    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const bucket = this.grid.get(this.cellKey(ix, iz));
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length; bi++) {
          const p = this.pts[bucket[bi]];
          const dy = Math.abs(p.y - torsoY);
          if (dy > p.h) continue;
          const dx = p.x - x;
          const dz = p.z - z;
          const dSq = dx * dx + dz * dz;
          const rSq = p.r * p.r;
          if (dSq >= rSq) continue;
          const d = Math.sqrt(dSq);
          const w = (1 - d / p.r) * (1 - dy / p.h);
          switch (p.kind) {
            case 0: g += w * 0.55; break;
            case 1: fe += w * 0.85; break;
            case 2: fl += w * 0.65; break;
            case 3: re += w * 0.90; break;
            case 4: bu += w * 0.42; break;
            case 5: pi += w * 0.52; break;
          }
        }
      }
    }

    // Soft saturating knee (1 - e^-x) so dense clusters feel rich without harsh clipping
    out.grass = 1 - Math.exp(-g);
    out.fern = 1 - Math.exp(-fe);
    out.flower = 1 - Math.exp(-fl);
    out.reed = 1 - Math.exp(-re);
    out.bush = 1 - Math.exp(-bu);
    out.pine = 1 - Math.exp(-pi);
  }
}

/**
 * Lightweight zero-allocation pooled 3D water-splash droplet spray around the wading player's feet.
 * Hidden (`visible = false`) when no droplets are active -> 0 draw calls on dry land!
 */
export class WadingSplashSystem {
  private readonly maxCount = 48;
  private readonly pos: Float32Array;
  private readonly vel: Float32Array;
  private readonly life: Float32Array;
  private readonly maxLife: Float32Array;
  private readonly alpha: Float32Array;
  private readonly size: Float32Array;
  private readonly geo: THREE.BufferGeometry;
  private readonly mat: THREE.ShaderMaterial;
  private readonly points: THREE.Points;
  private readonly scene: THREE.Scene;
  private cursor = 0;
  private rngState = 0x9e3779b9;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    const n = this.maxCount;
    this.pos = new Float32Array(n * 3);
    this.vel = new Float32Array(n * 3);
    this.life = new Float32Array(n);
    this.maxLife = new Float32Array(n);
    this.alpha = new Float32Array(n);
    this.size = new Float32Array(n);

    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1));
    this.geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));

    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uNight: WATER_ENV_UNIFORMS.uWaterNight,
      },
      vertexShader: /* glsl */ `
        attribute float aAlpha;
        attribute float aSize;
        varying float vAlpha;
        void main() {
          vAlpha = aAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp((aSize * 260.0) / max(-mv.z, 0.12), 1.5, 18.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uNight;
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.01) discard;
          vec2 p = gl_PointCoord - 0.5;
          float r2 = dot(p, p);
          if (r2 > 0.25) discard;
          float rim = smoothstep(0.25, 0.04, r2);
          float spec = exp(-dot(p - vec2(-0.12, -0.14), p - vec2(-0.12, -0.14)) * 28.0);
          vec3 col = mix(vec3(0.76, 0.94, 0.96), vec3(0.22, 0.34, 0.48), uNight) + vec3(0.32, 0.36, 0.38) * spec * (1.0 - uNight * 0.7);
          gl_FragColor = vec4(col, rim * vAlpha * 0.82);
        }
      `,
      transparent: true,
      depthWrite: false,
    });

    this.points = new THREE.Points(this.geo, this.mat);
    this.points.name = 'wadingSplashSpray';
    this.points.frustumCulled = false;
    this.points.visible = false;
    this.points.renderOrder = 3;
    scene.add(this.points);
  }

  private rand(): number {
    let x = this.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x;
    return ((x >>> 0) & 0xffffff) / 0x1000000;
  }

  emit(x: number, waterY: number, z: number, count: number, power: number, vxBias = 0, vzBias = 0): void {
    for (let k = 0; k < count; k++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % this.maxCount;
      const ang = this.rand() * Math.PI * 2;
      const rad = 0.07 + this.rand() * 0.14;
      const outSpd = (0.35 + this.rand() * 0.65) * power;
      const upSpd = (0.85 + this.rand() * 1.15) * power;
      this.pos[i * 3] = x + Math.cos(ang) * rad;
      this.pos[i * 3 + 1] = waterY + 0.015 + this.rand() * 0.04;
      this.pos[i * 3 + 2] = z + Math.sin(ang) * rad;
      this.vel[i * 3] = Math.cos(ang) * outSpd + vxBias * 0.35;
      this.vel[i * 3 + 1] = upSpd;
      this.vel[i * 3 + 2] = Math.sin(ang) * outSpd + vzBias * 0.35;
      const ml = 0.28 + this.rand() * 0.28;
      this.life[i] = ml;
      this.maxLife[i] = ml;
      this.alpha[i] = 1.0;
      this.size[i] = (0.014 + this.rand() * 0.018) * (0.75 + 0.35 * power);
    }
    this.points.visible = true;
  }

  step(dt: number, waterY: number): void {
    if (!this.points.visible) return;
    let alive = 0;
    for (let i = 0; i < this.maxCount; i++) {
      const rem = this.life[i];
      if (rem <= 0) {
        this.alpha[i] = 0;
        continue;
      }
      const nextRem = rem - dt;
      if (nextRem <= 0) {
        this.life[i] = 0;
        this.alpha[i] = 0;
        continue;
      }
      this.life[i] = nextRem;
      const i3 = i * 3;
      this.vel[i3 + 1] -= 5.6 * dt;
      this.pos[i3] += this.vel[i3] * dt;
      this.pos[i3 + 1] += this.vel[i3 + 1] * dt;
      this.pos[i3 + 2] += this.vel[i3 + 2] * dt;
      if (this.pos[i3 + 1] < waterY - 0.02 && this.vel[i3 + 1] < 0) {
        this.life[i] = 0;
        this.alpha[i] = 0;
        continue;
      }
      const u = nextRem / Math.max(0.01, this.maxLife[i]);
      this.alpha[i] = Math.min(1, u * 1.45);
      alive++;
    }
    if (alive === 0) {
      this.points.visible = false;
      return;
    }
    (this.geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
  }

  reset(): void {
    this.life.fill(0);
    this.alpha.fill(0);
    this.points.visible = false;
  }

  dispose(): void {
    this.scene.remove(this.points);
    this.geo.dispose();
    this.mat.dispose();
  }
}

