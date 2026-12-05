import * as THREE from 'three';

/**
 * Adds fine procedural combed silver-hair strand shading (for beard/mustache/eyebrows) and warm
 * micro-pore skin finish to the grandfather's sculpted head material (kills smooth clay look up close!).
 */
export function enhanceGrandfatherHeadMaterial(mat: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  mat.customProgramCacheKey = () => 'grandfatherHeadHairSkinV1';
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vHeadObjPos;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vHeadObjPos = position;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vHeadObjPos;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          // Automatically distinguish low-saturation silver hair/beard from warm peach-rosy skin!
          float cMax = max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b));
          float cMin = min(diffuseColor.r, min(diffuseColor.g, diffuseColor.b));
          float sat = (cMax - cMin) / max(cMax, 1e-4);
          float hairMask = 1.0 - smoothstep(0.16, 0.32, sat);
          // Fine combed silver hair-strand striations following beard flow & mustache sweep
          vec3 hp = vHeadObjPos;
          float wave = sin(hp.y * 85.0 + hp.z * 70.0) * 0.0014;
          float s1 = sin((hp.x + wave) * 620.0 + hp.z * 140.0) * 0.5 + 0.5;
          float s2 = sin((hp.x - wave * 0.7) * 1180.0 - hp.y * 95.0) * 0.5 + 0.5;
          float s3 = sin((hp.y * 460.0 + abs(hp.x) * 280.0)) * 0.5 + 0.5;
          float isStache = smoothstep(0.032, 0.042, hp.y) * (1.0 - smoothstep(0.046, 0.054, hp.y)) * smoothstep(0.034, 0.046, hp.z);
          float strand = mix(s1 * 0.58 + s2 * 0.42, s3 * 0.65 + s2 * 0.35, isStache);
          float hairMod = mix(0.84, 1.09, strand);
          // Subtle warm skin micro-texture (zero smooth plastic look!)
          float pore = sin(hp.x * 920.0) * sin(hp.y * 920.0) * sin(hp.z * 920.0);
          float skinMod = 1.0 + pore * 0.022;
          diffuseColor.rgb *= mix(skinMod, hairMod, hairMask);
        }`
      );
  };
  return mat;
}

/**
 * Generates a crisp, soulful storybook eye texture (warm ivory sclera with soft orbital shadow,
 * rich hazel-amber radial iris fibers, dark limbal ring, velvety pupil & subtle sunlit catchlights).
 */
export function createGrandfatherEyeTexture(track: <T extends { dispose: () => void }>(obj: T) => T): THREE.CanvasTexture {
  const sz = 256;
  const c = document.createElement('canvas');
  c.width = c.height = sz;
  const ctx = c.getContext('2d')!;
  const cx = sz * 0.5, cy = sz * 0.5;

  // 1. Warm ivory-cream sclera with soft rosy-warm orbital shading around the perimeter (never harsh chalk white!)
  const scGrad = ctx.createRadialGradient(cx, cy - 6, sz * 0.08, cx, cy, sz * 0.50);
  scGrad.addColorStop(0.0, '#f4efe6');
  scGrad.addColorStop(0.58, '#ece3d5');
  scGrad.addColorStop(0.84, '#d2b8a3');
  scGrad.addColorStop(1.0, '#9e7660');
  ctx.fillStyle = scGrad;
  ctx.fillRect(0, 0, sz, sz);

  // 2. Crisp dark limbal outer ring + rich warm hazel-amber iris
  const irisR = sz * 0.255;
  const irisGrad = ctx.createRadialGradient(cx, cy, irisR * 0.16, cx, cy, irisR);
  irisGrad.addColorStop(0.0, '#9e7642');
  irisGrad.addColorStop(0.42, '#7d562d');
  irisGrad.addColorStop(0.80, '#4f3720');
  irisGrad.addColorStop(0.92, '#2a1c11');
  irisGrad.addColorStop(1.0, '#1f150e');
  ctx.beginPath();
  ctx.arc(cx, cy, irisR, 0, Math.PI * 2);
  ctx.fillStyle = irisGrad;
  ctx.fill();

  // 3. Fine radial iris stroma fibers & golden inner sunburst flecks
  ctx.save();
  ctx.translate(cx, cy);
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    const bright = (i % 3 === 0);
    ctx.strokeStyle = bright ? 'rgba(205, 162, 96, 0.34)' : 'rgba(34, 21, 11, 0.28)';
    ctx.lineWidth = bright ? 1.8 : 1.3;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * irisR * 0.36, Math.sin(a) * irisR * 0.36);
    ctx.lineTo(Math.cos(a) * irisR * 0.88, Math.sin(a) * irisR * 0.88);
    ctx.stroke();
  }
  ctx.restore();

  // 4. Deep velvety black pupil
  const pupilR = irisR * 0.45;
  const pGrad = ctx.createRadialGradient(cx, cy, pupilR * 0.2, cx, cy, pupilR * 1.12);
  pGrad.addColorStop(0.0, '#070504');
  pGrad.addColorStop(0.84, '#0c0907');
  pGrad.addColorStop(1.0, 'rgba(18, 12, 8, 0)');
  ctx.beginPath();
  ctx.arc(cx, cy, pupilR * 1.12, 0, Math.PI * 2);
  ctx.fillStyle = pGrad;
  ctx.fill();

  // 5. Soft upper-eyelid ambient shadow gradient across top of sclera & iris
  const lidShad = ctx.createLinearGradient(0, cy - irisR * 1.45, 0, cy + irisR * 0.15);
  lidShad.addColorStop(0.0, 'rgba(38, 20, 12, 0.48)');
  lidShad.addColorStop(0.55, 'rgba(38, 20, 12, 0.14)');
  lidShad.addColorStop(1.0, 'rgba(38, 20, 12, 0.0)');
  ctx.fillStyle = lidShad;
  ctx.fillRect(0, 0, sz, sz);

  // 6. Warm storybook specular catchlights (primary sunlit glint + tiny sky bounce speck)
  ctx.fillStyle = 'rgba(255, 250, 238, 0.92)';
  ctx.beginPath();
  ctx.ellipse(cx + irisR * 0.28, cy - irisR * 0.28, irisR * 0.14, irisR * 0.11, -0.45, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = 'rgba(225, 236, 255, 0.58)';
  ctx.beginPath();
  ctx.arc(cx - irisR * 0.24, cy + irisR * 0.26, irisR * 0.055, 0, Math.PI * 2);
  ctx.fill();

  const tex = track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Adds soulful glossy 3D eyeballs, warm sculpted blinking upper/lower eyelids, and brass reading spectacles
 * with subtle clear lenses to a grandfather `headGroup`.
 */
export function addGrandfatherEyesAndSpectacles(
  headGroup: THREE.Group,
  matBrass: THREE.Material,
  track: <T extends { dispose: () => void }>(obj: T) => T
): THREE.Object3D[] {
  const eyeTex = createGrandfatherEyeTexture(track);
  const eyeMat = track(new THREE.MeshStandardMaterial({
    map: eyeTex,
    roughness: 0.09,
    metalness: 0.02,
    envMapIntensity: 1.35,
  }));
  const lidMat = track(new THREE.MeshStandardMaterial({
    color: 0xc2835c,
    roughness: 0.78,
    metalness: 0.01,
  }));
  const lashMat = track(new THREE.MeshStandardMaterial({
    color: 0x4b3022,
    roughness: 0.82,
    metalness: 0.0,
  }));
  const specGlassMat = track(new THREE.MeshStandardMaterial({
    color: 0xeaf4ff,
    roughness: 0.06,
    metalness: 0.05,
    transparent: true,
    opacity: 0.14,
    depthWrite: false,
    envMapIntensity: 1.45,
  }));

  // Smooth glossy eyeball with distortion-free front-projected planar UVs (zero polar pinching on iris/pupil!)
  const eyeR = 0.0064;
  const eyeballGeo = track(new THREE.SphereGeometry(eyeR, 20, 16));
  {
    const pos = eyeballGeo.attributes.position;
    const uv = eyeballGeo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
      if (pz >= 0) {
        uv.setXY(i, 0.5 + (px / eyeR) * 0.48, 0.5 + (py / eyeR) * 0.48);
      } else {
        uv.setXY(i, 0.04, 0.04);
      }
    }
  }

  // Warm skin upper eyelid dome + subtle dark lash rim hugging the front lip
  const upperLidGeo = track(new THREE.SphereGeometry(eyeR + 0.0007, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.52));
  const lashRimGeo = track(new THREE.TorusGeometry(eyeR + 0.00075, 0.00048, 6, 16, Math.PI));
  const lowerLidGeo = track(new THREE.SphereGeometry(eyeR + 0.0006, 16, 8, 0, Math.PI * 2, Math.PI * 0.62, Math.PI * 0.38));

  const upperLids: THREE.Object3D[] = [];
  for (const sx of [-1, 1]) {
    const eyePivot = new THREE.Group();
    eyePivot.position.set(sx * 0.0156, 0.0655, 0.0410);
    eyePivot.rotation.y = sx * 0.06;

    const eyeball = new THREE.Mesh(eyeballGeo, eyeMat);
    eyeball.name = sx < 0 ? 'villagerEyeLeft' : 'villagerEyeRight';
    eyePivot.add(eyeball);

    // Relaxed smiling grandfather upper eyelid (rotates smoothly for natural blinking!)
    const upperLidPivot = new THREE.Group();
    upperLidPivot.rotation.x = -0.34;
    const upperLid = new THREE.Mesh(upperLidGeo, lidMat);
    upperLidPivot.add(upperLid);
    const lashRim = new THREE.Mesh(lashRimGeo, lashMat);
    lashRim.rotation.x = Math.PI * 0.5;
    upperLidPivot.add(lashRim);
    eyePivot.add(upperLidPivot);
    upperLids.push(upperLidPivot);

    // Gentle warm lower eyelid cradling the bottom of the eye (kind smiling cheek warmth!)
    const lowerLid = new THREE.Mesh(lowerLidGeo, lidMat);
    lowerLid.rotation.x = 0.24;
    eyePivot.add(lowerLid);

    headGroup.add(eyePivot);
  }

  // Delicate wire-rim brass reading spectacles seated cleanly in front of his eyes & nose bridge!
  const lensRimGeo = track(new THREE.TorusGeometry(0.0102, 0.00125, 6, 18));
  const lensDiskGeo = track(new THREE.CircleGeometry(0.0096, 16));
  const wireGeo = track(new THREE.CylinderGeometry(0.00105, 0.00105, 1.0, 6));
  const addWire = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    const m = new THREE.Mesh(wireGeo, matBrass);
    m.position.set((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
    m.scale.set(1, len, 1);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
    headGroup.add(m);
  };
  for (const sx of [-1, 1]) {
    const rim = new THREE.Mesh(lensRimGeo, matBrass);
    rim.position.set(sx * 0.0160, 0.0652, 0.0525);
    rim.rotation.y = sx * 0.14;
    headGroup.add(rim);

    const glass = new THREE.Mesh(lensDiskGeo, specGlassMat);
    glass.position.copy(rim.position);
    glass.rotation.copy(rim.rotation);
    headGroup.add(glass);

    addWire(sx * 0.0258, 0.0660, 0.0505, sx * 0.0410, 0.0630, 0.003);
  }
  addWire(-0.0056, 0.0665, 0.0535, 0.0056, 0.0665, 0.0535);

  return upperLids;
}
