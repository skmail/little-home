// Swept rail geometry, trestle strut/beam placement helpers, and aged wood/rail/iron shaders.
import * as THREE from 'three';
import { glslRgb } from '../water';
import type { RailLook } from '../../look/atlas/metal';
import { sampleTrackFrame } from './trackCurve';

export function buildSweptRailGeo(
  curve: THREE.CatmullRomCurve3,
  segments: number,
  profiles: ReadonlyArray<ReadonlyArray<[number, number]>>,
  uvScale = 1.0
): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const totalLen = curve.getLength();
  const pos = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const nTmp = new THREE.Vector3();

  // Pre-sample frames along closed loop (segments + 1 rings, last == first)
  const ringPos: THREE.Vector3[] = [];
  const ringRight: THREE.Vector3[] = [];
  const ringUp: THREE.Vector3[] = [];
  for (let s = 0; s <= segments; s++) {
    const u = (s % segments) / segments;
    sampleTrackFrame(curve, u, pos, tan, right, up);
    ringPos.push(pos.clone());
    ringRight.push(right.clone());
    ringUp.push(up.clone());
  }

  let vertBase = 0;
  for (const prof of profiles) {
    const m = prof.length;
    // Emit each profile face with crisp flat normals per side (faceted rail/girder edges, zero mushy shading!)
    for (let e = 0; e < m; e++) {
      const a = prof[e];
      const b = prof[(e + 1) % m];
      const dr = b[0] - a[0];
      const du = b[1] - a[1];
      const edgeLen = Math.hypot(dr, du) || 1;
      // Outward 2D normal for CCW profile in (right, up) plane: (du, -dr)
      const nr2 = du / edgeLen;
      const nu2 = -dr / edgeLen;

      for (let s = 0; s <= segments; s++) {
        const rp = ringPos[s];
        const rr = ringRight[s];
        const ru = ringUp[s];
        const vCoord = (s / segments) * totalLen * uvScale;

        nTmp.set(
          rr.x * nr2 + ru.x * nu2,
          rr.y * nr2 + ru.y * nu2,
          rr.z * nr2 + ru.z * nu2
        ).normalize();

        // Vertex A
        positions.push(
          rp.x + rr.x * a[0] + ru.x * a[1],
          rp.y + rr.y * a[0] + ru.y * a[1],
          rp.z + rr.z * a[0] + ru.z * a[1]
        );
        normals.push(nTmp.x, nTmp.y, nTmp.z);
        uvs.push(0, vCoord);

        // Vertex B
        positions.push(
          rp.x + rr.x * b[0] + ru.x * b[1],
          rp.y + rr.y * b[0] + ru.y * b[1],
          rp.z + rr.z * b[0] + ru.z * b[1]
        );
        normals.push(nTmp.x, nTmp.y, nTmp.z);
        uvs.push(1, vCoord);
      }

      for (let s = 0; s < segments; s++) {
        const i0 = vertBase + s * 2;
        const i1 = i0 + 1;
        const i2 = i0 + 2;
        const i3 = i0 + 3;
        // Outward winding checked against (right x up = -tan) -> (i0, i2, i1), (i1, i2, i3)
        indices.push(i0, i2, i1, i1, i2, i3);
      }
      vertBase += (segments + 1) * 2;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/** Helper to push an oriented box strut from point A to point B into an instance matrix array. */
export function pushStrutMatrix(
  out: THREE.Matrix4[],
  a: THREE.Vector3,
  b: THREE.Vector3,
  thickX: number,
  thickZ: number
): void {
  const dir = b.clone().sub(a);
  const len = dir.length();
  if (len < 1e-4) return;
  const mid = a.clone().add(b).multiplyScalar(0.5);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.divideScalar(len));
  const m = new THREE.Matrix4().compose(mid, q, new THREE.Vector3(thickX, len, thickZ));
  out.push(m);
}

/** Like pushStrutMatrix, but for a horizontal beam: the cross-section stays upright (height on world Y) instead of twisting with the shortest-arc rotation. */
export function pushBeamMatrix(
  out: THREE.Matrix4[],
  a: THREE.Vector3,
  b: THREE.Vector3,
  width: number,
  height: number
): void {
  const along = b.clone().sub(a);
  const len = along.length();
  if (len < 1e-4) return;
  along.divideScalar(len);
  const up = new THREE.Vector3(0, 1, 0);
  const side = new THREE.Vector3().crossVectors(along, up).normalize();
  const basis = new THREE.Matrix4().makeBasis(side, along, side.clone().cross(along));
  const q = new THREE.Quaternion().setFromRotationMatrix(basis);
  out.push(new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, new THREE.Vector3(width, len, height)));
}

/** Value noise shared by the sleeper and rail shaders. */
export const SLP_NOISE_GLSL = /* glsl */ `
        float slpHash(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }
        float slpNoise(vec3 x) {
          vec3 i = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(slpHash(i), slpHash(i + vec3(1.0, 0.0, 0.0)), f.x),
                mix(slpHash(i + vec3(0.0, 1.0, 0.0)), slpHash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
            mix(mix(slpHash(i + vec3(0.0, 0.0, 1.0)), slpHash(i + vec3(1.0, 0.0, 1.0)), f.x),
                mix(slpHash(i + vec3(0.0, 1.0, 1.0)), slpHash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
            f.z);
        }`;

/**
 * Pressed-steel trough sleepers, aged the way the house concrete is: a plain body, and stains that
 * each have a cause. The rail sits on steel, the steel on the girders. All in sleeper space (x along
 * the tie +-0.32, top at y 0.022, skirts down to -0.022, spades to -0.034, z +-0.046), so the stains
 * sit at the same place on every tie whatever the curve does; a per-tie seed moves their details.
 *   - body: rust-brown steel, with dark mill scale left in patches where rain does not wash,
 *   - rain runs from the top edge down the skirts dry as orange rust bloom,
 *   - water held under each tie plate corrodes the steel around it hardest, and runs down below it,
 *   - the guard-timber bolts weep a smaller run,
 *   - engines drip oil between the rails, heavy on some ties, none on others,
 *   - the foot of each skirt stays damp over a girder; the hollow underside is dark,
 *   - fine pitting on the top, faded by pixel footprint so it never shimmers.
 */
export function ageSleeperMaterial(mat: THREE.MeshLambertMaterial, halfGauge: number, guardX: number): void {
  mat.customProgramCacheKey = () => 'steelSleeperAge';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSlpRail = { value: new THREE.Vector2(halfGauge, guardX) };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vSlp;
        varying vec3 vSlpN;
        varying float vSlpSeed;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vSlp = position;
        vSlpN = normal;
        #ifdef USE_INSTANCING
          vSlpSeed = fract(sin(dot(instanceMatrix[3].xyz, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
        #else
          vSlpSeed = 0.5;
        #endif`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec2 uSlpRail;
        varying vec3 vSlp;
        varying vec3 vSlpN;
        varying float vSlpSeed;
        ${SLP_NOISE_GLSL}
        // Short rust runs hanging from a source at (x = cx) down a side face from its top edge.
        float slpRuns(float x, float cx, float halfW, float dTop, float maxLen, float sd, float fine) {
          float dx = abs(x - cx);
          float inBand = 1.0 - smoothstep(halfW * 0.7, halfW * 1.25, dx);
          // Columns about 2.5 mm apart; each its own length.
          float col = x * 380.0;
          float cid = floor(col);
          float cf = fract(col);
          float h = slpHash(vec3(cid, sd * 91.0, cx * 13.0));
          float core = smoothstep(0.5, 0.15, abs(cf - 0.5)) * step(0.35, h);
          float len = maxLen * (0.35 + 0.65 * slpHash(vec3(cid, 3.1, sd * 57.0)));
          float alongRun = 1.0 - smoothstep(len * 0.55, len, dTop);
          // A soft wash under the whole source, shorter than the runs.
          float wash = 1.0 - smoothstep(0.0, maxLen * 0.45, dTop);
          // Under a pixel the columns blend to their mean cover (~1/3), so they never alias.
          float runsAA = mix(0.33 * (1.0 - smoothstep(maxLen * 0.3, maxLen * 0.8, dTop)), core * alongRun, fine);
          return inBand * max(runsAA, wash * 0.55);
        }`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec3 p = vSlp;
          vec3 n = normalize(vSlpN);
          float sd = vSlpSeed;
          float ax = abs(p.x);
          float top = smoothstep(0.6, 0.95, n.y);
          float side = smoothstep(0.6, 0.95, abs(n.z));
          float endF = smoothstep(0.6, 0.95, abs(n.x));
          float dTop = 0.022 - p.y;
          // Pixel footprint: fine detail fades before it can alias.
          float fw = length(fwidth(p));
          float fine = 1.0 - smoothstep(0.0008, 0.003, fw);

          float under = smoothstep(0.3, 0.9, -n.y);
          // Body: rust-brown steel; mill scale survives in dark patches, more on the sheltered skirts.
          float m1 = slpNoise(vec3(p.x * 11.0 + sd * 31.0, p.y * 11.0, p.z * 11.0));
          float m2 = slpNoise(p * 46.0 + sd * 7.0);
          float blot = m1 * 0.7 + m2 * 0.3;
          vec3 col = mix(vec3(0.034, 0.033, 0.032), vec3(0.056, 0.050, 0.045), 0.45 + 0.6 * (m2 - 0.5));
          float millScale = smoothstep(0.52, 0.70, blot) * (top * 0.6 + side + endF);
          col = mix(col, vec3(0.040, 0.038, 0.039), millScale * 0.75);
          col *= diffuseColor.rgb;
          col *= 1.0 - under * 0.55;

          // Rain runs from the top edge down both skirts and the spades dry as orange bloom.
          vec3 bloomCol = vec3(0.150, 0.062, 0.022) * (0.85 + 0.3 * m1);
          // Runs hang straight down (along x on the skirts, z on the spades) in loose groups.
          float rainGroup = smoothstep(0.50, 0.72, slpNoise(vec3(mix(p.x, p.z, endF) * 16.0, sd * 5.0, sign(p.z) + 2.0 * sign(p.x) * endF)));
          float rain = (side + endF) * rainGroup * slpRuns(mix(p.x, p.z, endF), 0.0, 1.0, dTop, 0.050, sd + sign(p.z) * 2.0 + sign(p.x) * endF, fine);
          col = mix(col, bloomCol, rain * 0.35);

          // Damp foot on the skirts, darkest where the tie sits on a girder.
          float onGirder = 1.0 - smoothstep(0.02, 0.06, abs(ax - uSlpRail.x));
          float foot = side * smoothstep(0.020, 0.044, dTop);
          foot *= 0.55 + 0.9 * slpNoise(vec3(p.x * 22.0, sd * 9.0, n.z));
          col *= 1.0 - clamp(foot * (0.18 + 0.18 * onGirder), 0.0, 0.45);

          // Water held under each tie plate eats the steel around it and runs down below it.
          float rustK = 0.35 + 0.65 * slpHash(vec3(sd * 7.0, 1.7, 2.3));
          float pdx = abs(ax - uSlpRail.x);
          float halo = top * (1.0 - smoothstep(0.030, 0.030 + 0.026 * (0.5 + blot), pdx));
          halo *= 0.5 + 0.7 * slpNoise(vec3(p.x * 70.0, p.z * 70.0, sd * 11.0));
          float runs = side * slpRuns(ax, uSlpRail.x, 0.036, dTop, 0.040, sd + sign(p.z), fine);
          float boltRun = side * slpRuns(ax, uSlpRail.y, 0.010, dTop, 0.030, sd + sign(p.z) + 4.0, fine) * 0.7;
          float rust = clamp((halo + runs + boltRun) * rustK, 0.0, 1.0);
          col = mix(col, bloomCol * 1.15, rust * 0.6);

          // Iron dust from wheels and brakes settles near each rail.
          col *= 1.0 - top * 0.12 * (1.0 - smoothstep(0.03, 0.08, pdx));

          // Engines drip oil between the rails; some ties carry a lot, some none.
          float oilK = smoothstep(0.30, 0.85, slpHash(vec3(sd * 3.1, 5.5, 0.7)));
          float oilB = slpNoise(vec3(p.x * 14.0, p.z * 14.0, sd * 23.0)) * 0.6
                     + slpNoise(vec3(p.x * 38.0, p.z * 38.0, sd * 29.0)) * 0.4;
          // Soft-edged soak with a darker core where the drip landed.
          float oil = (1.0 - smoothstep(0.05, 0.13, ax)) * (smoothstep(0.40, 0.60, oilB) * 0.7 + smoothstep(0.58, 0.72, oilB) * 0.3);
          oil *= top + side * (1.0 - smoothstep(0.004, 0.016, dTop));
          col = mix(col, col * vec3(0.38, 0.36, 0.35), clamp(oil * oilK, 0.0, 1.0) * 0.75);

          // Pitting on the top plate.
          float pit = smoothstep(0.80, 0.92, slpNoise(p * 520.0 + sd * 3.0)) * top * fine;
          col *= 1.0 - pit * 0.18;

          // The pressed top edge is rubbed bright by ballast and boots.
          col *= 1.0 + top * 0.10 * fine * smoothstep(0.036, 0.0395, abs(p.z));

          diffuseColor.rgb = col;
        }`
      );
  };
}

/**
 * Matte rails: rust-brown sides and foot, the running top worn to dull steel by the wheels. A shiny
 * metal rail mirrored the bright sky, and its flat head read as a pale strip of concrete.
 * The swept rail geometry has flat per-face normals in track space, so the head top is the only
 * face that points straight up; the foot's top slopes (n.y ~0.96) and stays rusty.
 */
export function ageRailMaterial(mat: THREE.MeshLambertMaterial, r: RailLook): void {
  const rust = glslRgb(r.rust);
  const head = glslRgb(r.head);
  mat.customProgramCacheKey = () => `railAge${rust}${head}`;
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec3 vRailP;
        varying vec3 vRailN;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vRailP = position;
        vRailN = normal;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vRailP;
        varying vec3 vRailN;
        ${SLP_NOISE_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          float run = smoothstep(0.985, 0.997, normalize(vRailN).y);
          vec3 p = vRailP;
          float m = slpNoise(p * 9.0) * 0.6 + slpNoise(p * 31.0) * 0.4;
          // Dark iron sides with only a hint of rust; the worn head is the brightest line on the track.
          vec3 rust = ${rust} * (0.8 + 0.45 * m);
          vec3 steel = ${head} * (0.92 + 0.16 * slpNoise(p * 60.0));
          diffuseColor.rgb = mix(rust, steel, run);
        }`);
  };
}

/**
 * Weathered brushed-rust patina for structural viaduct steel (lattice towers, arch ribs & rock brackets):
 *   - Brushed anisotropic steel grain + subtle per-beam mill-batch variation
 *   - Brushed burnt-sienna & deep ferric-oxide rust streaks along rolled steel grain
 *   - Heavier water-trapped rust crusts at bolted/riveted beam ends (|localY| -> 0.5) & exposed top flanges
 *   - Subtle gravity rain-drip runs & damp lower-pier patina, fwidth-filtered for zero shimmer!
 */
export function ageIronLatticeMaterial(mat: THREE.MeshLambertMaterial, isDarkCast = false): void {
  mat.customProgramCacheKey = () => (isDarkCast ? 'castIronRustAge' : 'latticeSteelRustAge');
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vLatL;
        varying vec3 vLatW;
        varying vec3 vLatWN;
        varying float vLatSeed;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vLatL = position;
        #ifdef USE_INSTANCING
          vec4 latWp = modelMatrix * instanceMatrix * vec4(position, 1.0);
          vLatWN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
          vLatSeed = fract(sin(dot(instanceMatrix[3].xyz, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
        #else
          vec4 latWp = modelMatrix * vec4(position, 1.0);
          vLatWN = normalize(mat3(modelMatrix) * normal);
          vLatSeed = fract(sin(dot(latWp.xyz, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
        #endif
        vLatW = latWp.xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vLatL;
        varying vec3 vLatW;
        varying vec3 vLatWN;
        varying float vLatSeed;
        ${SLP_NOISE_GLSL}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec3 wp = vLatW;
          vec3 lp = vLatL;
          vec3 wn = normalize(vLatWN);
          float sd = vLatSeed;

          // Distance-adaptive anti-aliasing footprint -> crisp macro brush detail, zero far shimmer!
          float fw = length(fwidth(wp));
          float fine = 1.0 - smoothstep(0.004, 0.022, fw);

          float topMask = smoothstep(0.40, 0.92, wn.y);
          float underMask = smoothstep(0.30, 0.88, -wn.y);

          // 1. Directional brushed-steel mill variation along beam length + per-member tone variance
          float beamTone = 0.88 + 0.22 * sd;
          float brushFine = mix(0.5, slpNoise(vec3(lp.x * 26.0 + sd * 17.0, lp.y * 5.5, lp.z * 26.0)), fine);
          float broadPatina = slpNoise(wp * 2.8 + vec3(0.0, sd * 3.1, 0.0));
          vec3 steelBase = diffuseColor.rgb * beamTone * (0.88 + 0.24 * broadPatina + (brushFine - 0.5) * 0.14);

          // 2. Anisotropic brushed rust strokes (stretched naturally along beam grain + world warp!)
          vec3 brushCoord = vec3(lp.x * 7.5 + wp.x * 2.4, lp.y * 2.1 + wp.y * 1.4, lp.z * 7.5 + wp.z * 2.4);
          float b1 = slpNoise(brushCoord + sd * 13.0);
          float b2 = slpNoise(brushCoord * 2.35 + vec3(b1 * 1.4, -b1 * 0.8, b1 * 1.1));
          float brushedStr = smoothstep(0.46, 0.78, b1 * 0.58 + b2 * 0.42);

          // 3. Water-trapped joint rust at riveted strut ends (|lp.y| -> 0.5) + exposed sky-facing flanges
          float jointEnd = ${isDarkCast ? '0.28' : 'smoothstep(0.28, 0.50, abs(lp.y))'};
          float jointRust = jointEnd * (0.42 + 0.58 * slpNoise(wp * 11.5 + sd * 5.0));
          float topRust = topMask * smoothstep(0.34, 0.72, slpNoise(wp * 6.5 + vec3(sd * 7.0)));

          // 4. Gravity rain-drip rust runs hanging vertically down exposed steel webs
          float dripCols = slpNoise(vec3(wp.x * 24.0, wp.y * 4.2, wp.z * 24.0));
          float dripMask = (1.0 - topMask * 0.6) * (1.0 - underMask) * smoothstep(0.54, 0.82, dripCols) * (0.35 + 0.65 * fine);

          // 5. Damp river-spray / ground-base oxidation near lower bridge footings (y < 1.8)
          float dampBase = (1.0 - smoothstep(1.05, 2.05, wp.y)) * (0.35 + 0.65 * broadPatina);

          // 6. Sharp rolled-flange corner wear & oxide edge catching
          float cornerEdge = ${isDarkCast ? '0.0' : 'smoothstep(0.36, 0.495, max(min(abs(lp.x), abs(lp.z)), min(abs(lp.x), abs(lp.y)))) * fine'};

          // Combine brushed rust coverage (organic mid-span brush strokes + heavier joint oxidation!)
          float rustAmt = clamp(
            brushedStr * ${isDarkCast ? '0.46' : '0.58'} +
            jointRust * ${isDarkCast ? '0.34' : '0.50'} +
            topRust * 0.36 +
            dripMask * 0.38 +
            dampBase * 0.24 +
            cornerEdge * 0.28,
            0.0, 0.92
          );
          // Break up uniform coverage with organic brushed-flake contrast
          float flake = slpNoise(wp * 22.0 + vec3(b2 * 2.0));
          rustAmt = smoothstep(0.20, 0.80, rustAmt + (flake - 0.5) * 0.26 * fine);

          // Authentic multi-tone iron-oxide palette (linear HDR):
          //   Deep ferric-brown crust -> warm brushed burnt-sienna -> subtle ochre bloom on fresh streaks!
          vec3 deepOxide   = vec3(0.072, 0.026, 0.012);
          vec3 burntSienna = vec3(0.235, 0.076, 0.022);
          vec3 ochreBloom  = vec3(0.365, 0.140, 0.036);
          vec3 rustCol = mix(deepOxide, burntSienna, smoothstep(0.18, 0.70, b2 * 0.65 + flake * 0.35));
          rustCol = mix(rustCol, ochreBloom, smoothstep(0.58, 0.88, b1 * 0.5 + dripCols * 0.5) * 0.60);

          vec3 col = mix(steelBase, rustCol, rustAmt * ${isDarkCast ? '0.62' : '0.78'});
          // Subtle sheltered underside grime & dark rivet-corner shading
          col *= 1.0 - underMask * 0.22 - dampBase * 0.14;
          diffuseColor.rgb = col;
        }`
      );
  };
}

export const GIRDER_UV_SCALE = 0.35;

/**
 * Flat, brushed finish for the swept girders and guard timbers. Their UV runs 0..1 across a face
 * only a few cm wide but one unit per ~3 m along the track, so any texture map smears into long
 * streaks. This paints a flat tone with short brush strokes sized in metres instead.
 */
export function brushedFlat(mat: THREE.MeshLambertMaterial, uvScale: number): void {
  mat.customProgramCacheKey = () => 'brushedFlat';
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec2 vBrushUv;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vBrushUv = uv;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec2 vBrushUv;
        ${SLP_NOISE_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          // Metres along the track, and about 5 cm across a face.
          float along = vBrushUv.y / ${uvScale.toFixed(3)};
          float across = vBrushUv.x * 0.05;
          vec2 q = vec2(along, across);
          float fw = length(fwidth(q));
          float fine = 1.0 - smoothstep(0.0015, 0.006, fw);
          // Strokes 2-4 cm long and a few mm wide, in loose overlapping passes.
          float stroke = slpNoise(vec3(along * 38.0, across * 260.0, 0.0)) * 0.6
                       + slpNoise(vec3(along * 90.0, across * 520.0, 3.7)) * 0.4;
          // Broad, soft patches where one pass was laid heavier than the next.
          float pass = slpNoise(vec3(along * 3.0, across * 20.0, 9.1));
          float k = mix(0.5, stroke, fine);
          diffuseColor.rgb *= 0.84 + 0.28 * k + 0.14 * (pass - 0.5);
        }`);
  };
}

/** The arc parameter on `curve` closest to `target` (sampled). */
