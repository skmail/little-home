import * as THREE from 'three';

/**
 * Applies seamless object-space triplanar fabric color + per-pixel bump mapping to a StandardMaterial
 * so sculpted SDF garments (wool cardigan, herringbone tweed trousers & flat cap) show crisp tactile
 * weave with ZERO UV seams and ZERO texture swimming while the rocking chair sways.
 */
export function applyObjectTriplanarFabric(
  mat: THREE.MeshStandardMaterial,
  scale: number,
  cacheKey: string
): THREE.MeshStandardMaterial {
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vFabPos;
        varying vec3 vFabNorm;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vFabPos = position;
        vFabNorm = objectNormal;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vFabPos;
        varying vec3 vFabNorm;`
      )
      .replace(
        '#include <bumpmap_pars_fragment>',
        `#include <bumpmap_pars_fragment>
        #ifdef USE_BUMPMAP
          float sampleFabBumpTri( vec3 p, vec3 w ) {
            float sc = ${scale.toFixed(2)};
            float bx = texture2D( bumpMap, p.zy * sc ).x;
            float by = texture2D( bumpMap, p.xz * sc ).x;
            float bz = texture2D( bumpMap, p.xy * sc ).x;
            return bx * w.x + by * w.y + bz * w.z;
          }
        #endif`
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
          vec3 fabN = abs( normalize( vFabNorm ) );
          vec3 fabW = pow( fabN, vec3( 3.2 ) );
          fabW /= max( fabW.x + fabW.y + fabW.z, 1e-4 );
          float fabSc = ${scale.toFixed(2)};
          vec3 fabCol = texture2D( map, vFabPos.zy * fabSc ).rgb * fabW.x
                      + texture2D( map, vFabPos.xz * fabSc ).rgb * fabW.y
                      + texture2D( map, vFabPos.xy * fabSc ).rgb * fabW.z;
          diffuseColor.rgb *= fabCol;
        #endif`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#ifdef USE_BUMPMAP
          vec3 fabBN = abs( normalize( vFabNorm ) );
          vec3 fabBW = pow( fabBN, vec3( 3.2 ) );
          fabBW /= max( fabBW.x + fabBW.y + fabBW.z, 1e-4 );
          vec3 fabDpX = dFdx( vFabPos );
          vec3 fabDpY = dFdy( vFabPos );
          float fabH0 = sampleFabBumpTri( vFabPos, fabBW );
          float fabHx = sampleFabBumpTri( vFabPos + fabDpX, fabBW );
          float fabHy = sampleFabBumpTri( vFabPos + fabDpY, fabBW );
          vec2 fabDh = vec2( fabHx - fabH0, fabHy - fabH0 ) * bumpScale;
          normal = perturbNormalArb( - vViewPosition, normal, fabDh, faceDirection );
        #endif`
      );
  };
  return mat;
}

export interface GrandfatherFabricMaterials {
  cardiganMat: THREE.MeshStandardMaterial;
  cardiganLoftMat: THREE.MeshStandardMaterial;
  cardiganPlainMat: THREE.MeshStandardMaterial;
  cardiganTrimMat: THREE.MeshStandardMaterial;
  tweedMat: THREE.MeshStandardMaterial;
  tweedLoftMat: THREE.MeshStandardMaterial;
  tweedPlainMat: THREE.MeshStandardMaterial;
  capTweedMat: THREE.MeshStandardMaterial;
  scarfMat: THREE.MeshStandardMaterial;
  scarfStripeMat: THREE.MeshStandardMaterial;
  shirtMat: THREE.MeshStandardMaterial;
  leatherMat: THREE.MeshStandardMaterial;
  soleMat: THREE.MeshStandardMaterial;
  buttonMat: THREE.MeshStandardMaterial;
  skinMat: THREE.MeshStandardMaterial;
  handSkinMat: THREE.MeshStandardMaterial;
}

/**
 * Generates crisp 256x256 procedural cable-knit wool & herringbone country tweed textures
 * for the grandfather's tailored outfit (zero blurry Play-Doh surfaces!).
 */
export function createGrandfatherFabricMaterials(
  track: <T extends { dispose: () => void }>(obj: T) => T
): GrandfatherFabricMaterials {
  const sz = 256;

  // 1. Cable-knit wool sweater albedo + bump (crisp vertical V-stitch knit wales + warm yarn heather!)
  const cKnit = document.createElement('canvas'); cKnit.width = cKnit.height = sz;
  const bKnit = document.createElement('canvas'); bKnit.width = bKnit.height = sz;
  const ck = cKnit.getContext('2d')!;
  const bk = bKnit.getContext('2d')!;
  ck.fillStyle = '#38543e'; ck.fillRect(0, 0, sz, sz);
  bk.fillStyle = '#707070'; bk.fillRect(0, 0, sz, sz);

  const cols = 16;
  const rows = 24;
  const cw = sz / cols;
  const rh = sz / rows;
  for (let col = 0; col < cols; col++) {
    const cx = (col + 0.5) * cw;
    const isCable = col % 4 === 1;
    // Soft valley shadow between vertical knit columns
    ck.fillStyle = 'rgba(18, 30, 21, 0.34)';
    ck.fillRect(col * cw, 0, 2.2, sz);
    bk.fillStyle = '#2c2c2c';
    bk.fillRect(col * cw, 0, 2.2, sz);

    for (let row = 0; row < rows; row++) {
      const cy = (row + 0.5) * rh;
      const sway = isCable ? Math.sin((row / rows) * Math.PI * 4) * 2.4 : 0;
      // Classic knitted V-loop stitches (left & right angled yarn strands)
      for (const s of [-1, 1]) {
        const shade = ((col * 7 + row * 13) % 5) * 4;
        ck.strokeStyle = isCable
          ? `rgb(${70 + shade}, ${102 + shade}, ${76 + shade})`
          : `rgb(${58 + shade}, ${88 + shade}, ${64 + shade})`;
        ck.lineWidth = 2.6;
        ck.lineCap = 'round';
        ck.beginPath();
        ck.moveTo(cx + sway + s * (cw * 0.32), cy - rh * 0.42);
        ck.lineTo(cx + sway + s * (cw * 0.08), cy + rh * 0.38);
        ck.stroke();

        bk.strokeStyle = isCable ? '#dcdcdc' : '#bcbcbc';
        bk.lineWidth = 2.6;
        bk.lineCap = 'round';
        bk.beginPath();
        bk.moveTo(cx + sway + s * (cw * 0.32), cy - rh * 0.42);
        bk.lineTo(cx + sway + s * (cw * 0.08), cy + rh * 0.38);
        bk.stroke();
      }
    }
  }
  const knitColorTex = track(new THREE.CanvasTexture(cKnit));
  knitColorTex.colorSpace = THREE.SRGBColorSpace;
  knitColorTex.wrapS = knitColorTex.wrapT = THREE.RepeatWrapping;
  knitColorTex.anisotropy = 4;
  const knitBumpTex = track(new THREE.CanvasTexture(bKnit));
  knitBumpTex.wrapS = knitBumpTex.wrapT = THREE.RepeatWrapping;
  knitBumpTex.anisotropy = 4;

  // 2. Classic Country Herringbone Tweed albedo + bump (warm charcoal-brown woven chevrons + yarn flecks!)
  const cTweed = document.createElement('canvas'); cTweed.width = cTweed.height = sz;
  const bTweed = document.createElement('canvas'); bTweed.width = bTweed.height = sz;
  const ct = cTweed.getContext('2d')!;
  const bt = bTweed.getContext('2d')!;
  ct.fillStyle = '#4f4135'; ct.fillRect(0, 0, sz, sz);
  bt.fillStyle = '#787878'; bt.fillRect(0, 0, sz, sz);

  const bands = 16;
  const bw = sz / bands;
  for (let b = 0; b < bands; b++) {
    const x0 = b * bw;
    const dir = b % 2 === 0 ? 1 : -1;
    for (let y = -bw; y < sz + bw; y += 6) {
      const alt = (Math.floor((y + sz) / 6) % 2) === 0;
      ct.strokeStyle = alt ? 'rgba(118, 100, 82, 0.52)' : 'rgba(42, 33, 26, 0.56)';
      ct.lineWidth = 2.4;
      ct.beginPath();
      ct.moveTo(x0, y);
      ct.lineTo(x0 + bw, y + dir * bw * 0.65);
      ct.stroke();

      bt.strokeStyle = alt ? '#c4c4c4' : '#3a3a3a';
      bt.lineWidth = 2.2;
      bt.beginPath();
      bt.moveTo(x0, y);
      bt.lineTo(x0 + bw, y + dir * bw * 0.65);
      bt.stroke();
    }
  }
  // Subtle Donegal tweed colorful wool flecks
  for (let f = 0; f < 140; f++) {
    const fx = ((f * 73) % sz);
    const fy = ((f * 139) % sz);
    ct.fillStyle = f % 3 === 0 ? 'rgba(182, 152, 114, 0.32)' : 'rgba(28, 22, 17, 0.32)';
    ct.fillRect(fx, fy, 2.2, 2.2);
  }
  const tweedColorTex = track(new THREE.CanvasTexture(cTweed));
  tweedColorTex.colorSpace = THREE.SRGBColorSpace;
  tweedColorTex.wrapS = tweedColorTex.wrapT = THREE.RepeatWrapping;
  tweedColorTex.anisotropy = 4;
  const tweedBumpTex = track(new THREE.CanvasTexture(bTweed));
  tweedBumpTex.wrapS = tweedBumpTex.wrapT = THREE.RepeatWrapping;
  tweedBumpTex.anisotropy = 4;

  const cardiganMat = applyObjectTriplanarFabric(
    track(new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: knitColorTex,
      bumpMap: knitBumpTex,
      bumpScale: 0.0085,
      roughness: 0.90,
      metalness: 0.01,
    })),
    16.5,
    'grandfatherCardiganKnitV1'
  );

  const cardiganLoftMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    map: knitColorTex,
    bumpMap: knitBumpTex,
    bumpScale: 0.009,
    roughness: 0.90,
    metalness: 0.01,
  }));

  const cardiganPlainMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: knitColorTex,
    bumpMap: knitBumpTex,
    bumpScale: 0.008,
    roughness: 0.90,
    metalness: 0.01,
  }));

  const cardiganTrimMat = track(new THREE.MeshStandardMaterial({
    color: 0x263b2a,
    bumpMap: knitBumpTex,
    bumpScale: 0.007,
    roughness: 0.92,
    metalness: 0.01,
  }));

  const tweedMat = applyObjectTriplanarFabric(
    track(new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: tweedColorTex,
      bumpMap: tweedBumpTex,
      bumpScale: 0.0075,
      roughness: 0.90,
      metalness: 0.01,
    })),
    17.5,
    'grandfatherTrouserTweedV1'
  );

  const tweedLoftMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    map: tweedColorTex,
    bumpMap: tweedBumpTex,
    bumpScale: 0.008,
    roughness: 0.90,
    metalness: 0.01,
  }));

  const tweedPlainMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: tweedColorTex,
    bumpMap: tweedBumpTex,
    bumpScale: 0.007,
    roughness: 0.90,
    metalness: 0.01,
  }));

  const capTweedMat = applyObjectTriplanarFabric(
    track(new THREE.MeshStandardMaterial({
      color: 0xc29e78,
      vertexColors: true,
      map: tweedColorTex,
      bumpMap: tweedBumpTex,
      bumpScale: 0.0075,
      roughness: 0.88,
      metalness: 0.01,
    })),
    19.0,
    'grandfatherCapTweedV1'
  );

  const scarfMat = track(new THREE.MeshStandardMaterial({
    color: 0x922f25,
    bumpMap: knitBumpTex,
    bumpScale: 0.011,
    roughness: 0.90,
    metalness: 0.01,
  }));

  const scarfStripeMat = track(new THREE.MeshStandardMaterial({
    color: 0xc78f3a,
    bumpMap: knitBumpTex,
    bumpScale: 0.007,
    roughness: 0.88,
    metalness: 0.01,
  }));

  const shirtMat = track(new THREE.MeshStandardMaterial({
    color: 0xe6dac4,
    bumpMap: tweedBumpTex,
    bumpScale: 0.0025,
    roughness: 0.84,
    metalness: 0.0,
  }));

  const leatherMat = track(new THREE.MeshStandardMaterial({
    color: 0x3b2214,
    roughness: 0.42,
    metalness: 0.04,
  }));

  const soleMat = track(new THREE.MeshStandardMaterial({
    color: 0x1a120d,
    roughness: 0.82,
    metalness: 0.02,
  }));

  const buttonMat = track(new THREE.MeshStandardMaterial({
    color: 0x362214,
    roughness: 0.34,
    metalness: 0.05,
  }));

  const skinMat = track(new THREE.MeshStandardMaterial({
    color: 0xc4865e,
    roughness: 0.72,
    metalness: 0.01,
  }));

  const handSkinMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.70,
    metalness: 0.01,
  }));

  return {
    cardiganMat,
    cardiganLoftMat,
    cardiganPlainMat,
    cardiganTrimMat,
    tweedMat,
    tweedLoftMat,
    tweedPlainMat,
    capTweedMat,
    scarfMat,
    scarfStripeMat,
    shirtMat,
    leatherMat,
    soleMat,
    buttonMat,
    skinMat,
    handSkinMat,
  };
}
