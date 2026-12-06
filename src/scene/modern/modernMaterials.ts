// Fair-faced cast concrete, weathering shader, warm oak & interior textures, and static merger.
import * as THREE from 'three';
import { type PaintCanvas, toHtmlCanvas } from '../paintCanvas';
import { takePaint } from '../paintBake';
import { mergeIndexed, mergePart } from '../mergeParts';
import { getTerrainHeight } from '../terrain';

/**
 * Generates silky-smooth fair-faced architectural cast concrete PBR maps matched to reference_modern.jpg:
 *   - Albedo: pale warm alabaster/limestone architectural concrete (#d8d4cb .. #e6e2da) with soft silky
 *     mineral clouding, whisper-faint formwork panel seams & delicate subtle tie-rod dimples (ZERO harsh grit!)
 *   - NormalMap: gentle low-amplitude tangent-space relief so concrete reads smooth, architectural & clean.
 *   - RoughnessMap: soft satin-matte architectural cast finish (0.72..0.82).
 */
export function createBoardConcreteTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T,
  [colCanvas, normCanvas, rghCanvas]: PaintCanvas[] = takePaint({ type: 'boardConcrete' })
): { map: THREE.CanvasTexture; normalMap: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture } {
  const prep = (canvas: PaintCanvas, srgb: boolean) => {
    const tex = track(new THREE.CanvasTexture(toHtmlCanvas(canvas)));
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = 8;
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  return {
    map: prep(colCanvas, true),
    normalMap: prep(normCanvas, false),
    roughnessMap: prep(rghCanvas, false),
  };
}

/**
 * Mask for rain streaks. u runs along a wall (tiles every 1.25 units); v runs DOWN from the top edge
 * of a cast piece (0.7 units per tile), so each run is painted whole: a crisp core that wanders,
 * narrows and ends in a rounded tip. At walking distance a noise band reads as a blurred curtain;
 * a painted run reads as a stain.
 *   R = the runs, G = wide wash columns, B = fine dirt grain (1.2 mm texels).
 * It is a mipped texture, not shader lines, because thin repeated lines crawl when the walker moves.
 */
export function createWeatherStreakTexture(
  track: <T extends { dispose: () => void }>(obj: T) => T,
  [streak]: PaintCanvas[] = takePaint({ type: 'weatherStreak' })
): THREE.DataTexture {
  const data = new Uint8Array(streak.pixels!.buffer);
  const tex = track(new THREE.DataTexture(data, streak.width, streak.height, THREE.RGBAFormat, THREE.UnsignedByteType));
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Ages a concrete material: the building has stood through some decades of weather.
 * Every stain has a cause and none is green:
 *   - rain runs hang from the top edge of each cast piece (`aAge.x`, set in the merge step),
 *   - soil splash spatters up from the ground (`aAge.y` = height above the terrain),
 *   - tall faces (`aAge.z` = height of the piece) also carry wide, faint washes,
 *   - `aAge.w` is a random offset per piece, so two edges never show the same runs,
 *   - dust settles on flat tops, and the pale body has faded unevenly,
 *   - some tie-rod holes weep a short rust stain.
 * Faces that rain runs do not reach have their own causes:
 *   - the pour joints of a tall face leak: short dark runs below a joint, and pale lime bloom in places,
 *   - grime gathers at the foot of a tall piece that stands on a slab (`aAge.z - aAge.x` = height above its base),
 *   - puddles on flat tops dry to a darker patch with a tide line, and grit collects there.
 * Cost per fragment: 5 texture fetches and two octaves of 3D value noise.
 * `streakAmt` / `splashAmt` scale the two main stains (0 = none, 1 = full).
 */
export function applyConcreteWeathering(
  mat: THREE.MeshStandardMaterial,
  streakTex: THREE.DataTexture,
  streakAmt: number,
  splashAmt: number
): void {
  mat.userData.weathered = true;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uAgeTex = { value: streakTex };
    shader.uniforms.uAgeAmt = { value: new THREE.Vector2(streakAmt, splashAmt) };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aAge;
        varying vec4 vAge;
        varying vec3 vAgePos;
        varying vec3 vAgeNrm;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vAge = aAge;
        vAgePos = position;
        vAgeNrm = normal;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uAgeTex;
        uniform vec2 uAgeAmt;
        varying vec4 vAge;
        varying vec3 vAgePos;
        varying vec3 vAgeNrm;
        float ageHash(vec3 p) {
          p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }
        float ageNoise3(vec3 x) {
          vec3 i = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(ageHash(i), ageHash(i + vec3(1.0, 0.0, 0.0)), f.x),
                mix(ageHash(i + vec3(0.0, 1.0, 0.0)), ageHash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
            mix(mix(ageHash(i + vec3(0.0, 0.0, 1.0)), ageHash(i + vec3(1.0, 0.0, 1.0)), f.x),
                mix(ageHash(i + vec3(0.0, 1.0, 1.0)), ageHash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
            f.z);
        }`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        {
          vec3 ageN = normalize(vAgeNrm);
          vec3 ageA = abs(ageN);
          float wall = 1.0 - smoothstep(0.30, 0.70, ageA.y);
          float top = smoothstep(0.55, 0.90, ageN.y);
          // Broad patchiness in true 3D: no projection seam on the curved slabs.
          float blotch = ageNoise3(vAgePos * 1.15) * 0.65 + ageNoise3(vAgePos * 3.4 + 7.3) * 0.35;

          // Streak mask: u along the wall, v down from the piece's top edge. Blended between the
          // two wall axes for curved faces.
          float drip = vAge.x;
          vec2 bw = ageA.xz * ageA.xz;
          bw /= max(bw.x + bw.y, 1e-4);
          float sv = drip * 1.4286;
          // One tile would repeat every 1.25 units and on every edge. Two layers at unrelated scales,
          // each shown only where the other layer's wash column is strong, never line up again; and
          // each cast piece (vAge.w) starts at its own place in the tile. The 0.30-0.50 gate shows a
          // layer on 79 % of the wall, so the clean stretches are short.
          float po = vAge.w;
          // A flat top has no drip distance: there the first fetch reads the mask in the ground plane
          // (same texel size on both axes), so tops get real grain at no extra fetch.
          float topSel = step(0.70, ageN.y);
          vec2 bwS = mix(bw, vec2(1.0, 0.0), topSel);
          vec3 sa = texture2D(uAgeTex, vec2(vAgePos.z * 0.8 + po, mix(sv, vAgePos.x * 1.6, topSel))).rgb * bwS.x
                  + texture2D(uAgeTex, vec2(vAgePos.x * 0.8 + po + 0.37, sv)).rgb * bwS.y;
          vec3 sb = texture2D(uAgeTex, vec2(vAgePos.z * 0.57 - po * 1.7 + 0.61, sv * 0.83)).rgb * bw.x
                  + texture2D(uAgeTex, vec2(vAgePos.x * 0.57 - po * 1.7 + 0.13, sv * 0.83)).rgb * bw.y;
          float runA = sa.r * smoothstep(0.30, 0.50, sb.g) * (1.0 - smoothstep(0.60, 0.70, drip));
          float runB = sb.r * smoothstep(0.30, 0.50, sa.g) * (1.0 - smoothstep(0.74, 0.84, drip));
          vec3 st = vec3(max(runA, runB), clamp((sa.g + sb.g) * 0.7 - 0.2, 0.0, 1.0), sa.b);
          // The grain erodes every stain edge into specks; on the faces between wall and top it is flat.
          float grain = mix(0.5, smoothstep(0.32, 0.68, st.b), max(wall, topSel));

          // Some stretches of wall stay clean.
          float run = st.r * (0.40 + 0.80 * blotch);
          // Dirt band under each top edge; its depth changes along the wall, and the runs leave it.
          float lip = (1.0 - smoothstep(0.0, 0.015 + 0.085 * st.g * st.g, drip)) * (0.45 + 0.55 * st.g);
          // Wide, faint washes run most of the way down a tall face only.
          float wash = smoothstep(0.42, 0.74, st.g) * (1.0 - smoothstep(0.1, 1.9, drip))
                     * (0.35 + 0.65 * blotch) * smoothstep(0.45, 1.1, vAge.z);
          // Pour joints of a tall face leak. The mask restarts at each joint (v = distance below it),
          // each joint row starts at its own place and leaks at its own strength.
          // textureGrad with the gradients of the unbroken coordinate: fract() would give a mip seam.
          float tall = smoothstep(0.45, 1.1, vAge.z);
          float jRun = 0.0;
          float lime = 0.0;
          #ifdef USE_MAP
          {
            float jq = (1.0 - vMapUv.y) * 4.0;
            float dj = fract(jq) * 0.368;
            float jRow = floor(jq);
            vec2 jCont = vec2(vMapUv.x * 0.94, jq * 0.5257);
            vec3 sj = textureGrad(uAgeTex, vec2(jCont.x + jRow * 0.618 + po, dj * 1.4286), dFdx(jCont), dFdy(jCont)).rgb;
            float jWet = 0.45 + 0.55 * fract(sin(jRow * 91.7 + po * 37.0) * 43758.5453);
            jRun = sj.r * jWet * tall * smoothstep(0.004, 0.012, dj) * (1.0 - smoothstep(0.24, 0.34, dj))
                 * (0.40 + 0.80 * blotch);
            // Where the wash column is strong the leak carries lime: the run dries pale, not dark.
            lime = jRun * smoothstep(0.56, 0.70, sj.g);
            jRun -= lime;
          }
          #endif
          float streakRaw = run * 0.90 + lip * 0.60 + wash * 0.40 + jRun * 1.10;
          float streak = wall * smoothstep(0.05, 0.75, streakRaw * (0.35 + 1.3 * grain));
          lime = wall * smoothstep(0.05, 0.60, lime * (0.35 + 1.3 * grain));

          // Grime at the foot of a tall piece that stands on a slab: dust and splash-back gather in the
          // corner. Near the ground the soil splash below does this, so the foot band stays out of it.
          float footRaw = (1.0 - clamp((vAge.z - vAge.x) / (0.03 + 0.07 * blotch), 0.0, 1.0))
                        * tall * smoothstep(0.16, 0.30, vAge.y);
          float foot = wall * smoothstep(0.18, 0.80, footRaw * (0.40 + 1.2 * grain) + footRaw * footRaw * 0.35);

          // Rain throws soil up the first 20-70 cm of wall: dense at the ground line, specks above.
          float splashRaw = 1.0 - clamp(vAge.y / (0.07 + 0.16 * blotch), 0.0, 1.0);
          float splash = smoothstep(0.18, 0.80, splashRaw * (0.40 + 1.2 * grain) + splashRaw * splashRaw * 0.35);
          splash *= mix(0.5, 1.0, wall);
          float pool = top * smoothstep(0.42, 0.75, blotch);
          // Puddles on a flat top dry to a darker patch with a broken tide line; grit collects in specks.
          float tide = (1.0 - smoothstep(0.0, 0.028, abs(blotch - 0.54))) * (0.35 + 0.95 * grain);
          pool += top * (smoothstep(0.50, 0.58, blotch) * 0.70 + tide * 1.30 + smoothstep(0.62, 0.80, st.b) * 0.80);

          vec3 body = diffuseColor.rgb * mix(vec3(1.0), vec3(0.84, 0.81, 0.76), smoothstep(0.25, 0.80, blotch));
          // Soot from the rain is near neutral; the soil at the base is browner and lighter.
          body = mix(body, body * vec3(0.40, 0.375, 0.34), clamp((streak + foot * 0.90) * uAgeAmt.x + pool * 0.35, 0.0, 1.0));
          // Lime bloom is the concrete's own tone, lighter; the cap keeps it under white.
          body = mix(body, min(body * 1.20 + 0.02, vec3(0.90)), lime * 0.55 * uAgeAmt.x);
          body = mix(body, body * vec3(0.52, 0.46, 0.38), clamp(splash * uAgeAmt.y, 0.0, 1.0));

          #ifdef USE_MAP
          // Rust weep under a tie-rod hole. The hole grid is the one painted in createBoardConcreteTextures;
          // floor() of the unwrapped UV gives each hole on the building its own length and strength.
          vec2 tq = vec2(vMapUv.x * 2.0, (1.0 - vMapUv.y) * 4.0);
          float panel = floor(tq.y);
          float tx = tq.x + mod(panel, 2.0) * 0.5 + 0.25;
          float du = (fract(tx) - 0.5) * 0.735;       // scene units across the hole
          float dv = (fract(tq.y) - 0.5) * 0.368;     // scene units below the hole
          float hh = fract(sin(dot(vec2(floor(tx), panel), vec2(127.1, 311.7))) * 43758.5453);
          float weepLen = 0.035 + 0.11 * fract(hh * 7.31);
          float t = clamp(dv / weepLen, 0.0, 1.0);
          float halfW = mix(0.0075, 0.002, t);
          float aa = max(fwidth(vMapUv.x) * 1.47, 1e-5);
          float weep = (1.0 - smoothstep(halfW - aa, halfW + aa, abs(du))) * min(1.0, 2.0 * halfW / aa);
          weep *= smoothstep(-0.004, 0.006, dv) * (1.0 - t) * step(0.42, hh) * wall;
          body = mix(body, body * vec3(0.74, 0.52, 0.36), weep * (0.35 + 0.45 * hh));
          #endif

          diffuseColor.rgb = body;
        }`
      );
  };
  mat.customProgramCacheKey = () => 'concrete_weathered_v7';
}

/**
 * Generates crisp architectural warm honey-oak plank flooring (albedo + normalMap + roughnessMap)
 * with staggered butt joints, cathedral grain lines, and subtle satin oil finish variation.
 */
export function createWarmOakInteriorTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T,
  [colCanvas, normCanvas, rghCanvas]: PaintCanvas[] = takePaint({ type: 'warmOakInterior' })
): { map: THREE.CanvasTexture; normalMap: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture } {
  const prep = (c: PaintCanvas, srgb: boolean) => {
    const tex = track(new THREE.CanvasTexture(toHtmlCanvas(c)));
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(1.8, 1.8);
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.anisotropy = 8;
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  return {
    map: prep(colCanvas, true),
    normalMap: prep(normCanvas, false),
    roughnessMap: prep(rghCanvas, false),
  };
}

/**
 * Generates warm architectural hand-troweled limewash plaster albedo + soft tactile normal map
 * with gentle indirect ceiling-cove glow so interior walls read like real plastered masonry up close.
 */
export function createInteriorWallTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T,
  [c, normCanvas]: PaintCanvas[] = takePaint({ type: 'interiorWall' })
): { map: THREE.CanvasTexture; normalMap: THREE.CanvasTexture } {  const map = track(new THREE.CanvasTexture(toHtmlCanvas(c)));
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.ClampToEdgeWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  map.needsUpdate = true;

  const normalMap = track(new THREE.CanvasTexture(toHtmlCanvas(normCanvas)));
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.ClampToEdgeWrapping;
  normalMap.anisotropy = 8;
  normalMap.needsUpdate = true;

  return { map, normalMap };
}

export function mergeStaticGroupByMaterial(
  root: THREE.Object3D,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  exclude: Set<THREE.Object3D>
): void {
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const relMat = new THREE.Matrix4();
  const agePt = new THREE.Vector3();
  const buckets = new Map<
    string,
    { mat: THREE.Material; castShadow: boolean; receiveShadow: boolean; meshes: THREE.Mesh[] }
  >();
  const matIds = new Map<THREE.Material, number>();
  let nextId = 1;

  const walk = (obj: THREE.Object3D) => {
    if (exclude.has(obj)) return;
    if (obj instanceof THREE.Mesh && !(obj instanceof THREE.InstancedMesh)) {
      const mat = Array.isArray(obj.material) ? null : obj.material;
      const geo = obj.geometry;
      if (mat && geo && geo.attributes.position) {
        let mid = matIds.get(mat);
        if (mid === undefined) {
          mid = nextId++;
          matIds.set(mat, mid);
        }
        const key = `${mid}_${obj.castShadow ? 1 : 0}_${obj.receiveShadow ? 1 : 0}_${geo.attributes.uv ? 1 : 0}_${obj.renderOrder}`;
        let b = buckets.get(key);
        if (!b) {
          b = { mat, castShadow: obj.castShadow, receiveShadow: obj.receiveShadow, meshes: [] };
          buckets.set(key, b);
        }
        b.meshes.push(obj);
      }
      return;
    }
    for (const c of obj.children) walk(c);
  };
  walk(root);

  // Every weathered mesh, for the support ray below.
  const weatheredMeshes: THREE.Mesh[] = [];
  for (const b of buckets.values()) if (b.mat.userData.weathered === true) weatheredMeshes.push(...b.meshes);
  const supportRay = new THREE.Raycaster();
  const down = new THREE.Vector3(0, -1, 0);

  for (const b of buckets.values()) {
    const weathered = b.mat.userData.weathered === true;
    // A weathered material reads `aAge` on every vertex, so a lone mesh takes the same path.
    if (b.meshes.length < 2 && !weathered) continue;
    const geos: THREE.BufferGeometry[] = [];
    for (const m of b.meshes) {
      const g = mergePart(m.geometry);
      relMat.multiplyMatrices(invRoot, m.matrixWorld);
      g.applyMatrix4(relMat);
      if (!g.attributes.normal) g.computeVertexNormals();
      for (const attrName of Object.keys(g.attributes)) {
        if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
          g.deleteAttribute(attrName);
        }
      }
      if (weathered) {
        // x = distance below the top of this cast piece (rain runs start at that edge),
        // y = height above the terrain (soil splash), z = visible height of the piece,
        // w = a fixed random offset for this piece (golden-ratio sequence).
        // Pieces are in root space here, +Y up.
        const pos = g.attributes.position;
        g.computeBoundingBox();
        const topY = g.boundingBox!.max.y;
        // A tall piece often starts inside the slab it stands on (a column in the plinth). One ray down
        // its middle finds the top of that slab; the visible height and the foot are measured from there.
        let baseY = g.boundingBox!.min.y;
        if (topY - baseY > 0.45) {
          g.boundingBox!.getCenter(agePt).applyMatrix4(root.matrixWorld);
          supportRay.set(agePt, down);
          supportRay.far = (topY - baseY) * 0.5 + 0.02;
          const hit = supportRay.intersectObjects(weatheredMeshes.filter((o) => o !== m), false)[0];
          if (hit) baseY = Math.max(baseY, root.worldToLocal(hit.point).y);
        }
        const pieceH = topY - baseY;
        const pieceRnd = (geos.length * 0.6180339887) % 1;
        const age = new Float32Array(pos.count * 4);
        for (let i = 0; i < pos.count; i++) {
          age[i * 4] = topY - pos.getY(i);
          age[i * 4 + 2] = pieceH;
          age[i * 4 + 3] = pieceRnd;
          // Well above any ground under the building: skip the terrain sample.
          if (pos.getY(i) > 1.2) {
            age[i * 4 + 1] = 2;
          } else {
            agePt.fromBufferAttribute(pos, i).applyMatrix4(root.matrixWorld);
            age[i * 4 + 1] = agePt.y - getTerrainHeight(agePt.x, agePt.z);
          }
        }
        g.setAttribute('aAge', new THREE.BufferAttribute(age, 4));
      }
      geos.push(g);
    }
    const merged = mergeIndexed(geos, false);
    for (const g of geos) g.dispose();
    if (!merged) continue;
    track(merged);
    const mergedMesh = new THREE.Mesh(merged, b.mat);
    mergedMesh.castShadow = b.castShadow;
    mergedMesh.receiveShadow = b.receiveShadow;
    mergedMesh.renderOrder = b.meshes[0].renderOrder;
    root.add(mergedMesh);
    for (const m of b.meshes) m.parent?.remove(m);
  }
}

/**
 * Builds the 3-level cantilevered architectural modern green-roof residence for `?scene=modern`.
 * Clean minimalist architectural interiors (NO furniture blocks), crisp architectural doors (pivot entry door +
 * multi-track sliding patio doors with brushed hardware), board-formed concrete normal/roughness PBR,
 * parapet metal coping flashings, architectural oak slat feature walls, interior floating core stairs,
 * and sculpted 3D veined botanical ivy drapes.
 */
