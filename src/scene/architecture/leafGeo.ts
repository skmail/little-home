// Reusable 3-plane crossed leaf sprig geometry with upward-biased normals for double-sided foliage.
import * as THREE from 'three';

// Reusable 3-plane crossed sprig geometry with EXPLICIT double-sided faces all sharing upward (0,1,0) normals
// so Three.js DoubleSide NEVER flips normals downward into pitch-black shading!
export function createCrossedLeafGeo(size = 0.28): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const h = size * 0.5;

  const planes: Array<[number, number]> = [
    [0, 0.25],
    [Math.PI / 3, -0.2],
    [(2 * Math.PI) / 3, 0.15],
  ];

  let vBase = 0;
  for (let p = 0; p < planes.length; p++) {
    const [rotY, tiltX] = planes[p];
    const cosY = Math.cos(rotY), sinY = Math.sin(rotY);
    const cosX = Math.cos(tiltX), sinX = Math.sin(tiltX);
    const corners: Array<[number, number]> = [
      [-h, -h],
      [h, -h],
      [h, h],
      [-h, h],
    ];
    // Emit front side and back side explicitly, BOTH with upward-biased normals (0, 1, 0)!
    for (const flip of [false, true]) {
      for (const [cx, cy] of corners) {
        const y1 = cy * cosX;
        const z1 = cy * sinX;
        const x2 = cx * cosY + z1 * sinY;
        const z2 = -cx * sinY + z1 * cosY;
        positions.push(x2, y1, z2);
        normals.push(0.18, 0.96, 0.12); // soft sunlit upward normal
      }
      uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
      if (!flip) {
        indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
      } else {
        indices.push(vBase, vBase + 2, vBase + 1, vBase, vBase + 3, vBase + 2);
      }
      vBase += 4;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}
