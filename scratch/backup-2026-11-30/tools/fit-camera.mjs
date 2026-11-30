import sharp from 'sharp';

const REF_PATH = 'analysis/reference_full.jpeg';
const { data, info } = await sharp(REF_PATH).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const W = info.width, H = info.height;

function getRGB(x, y) {
  const i = (Math.round(y) * W + Math.round(x)) * 4;
  return [data[i], data[i+1], data[i+2]];
}

// Measure plate outer rim points carefully along several vertical/horizontal slices
// Right rim is cleanly against warm beige (~191,180,163), top-right rim from u=0.58 to 0.70 and u=0.84 to 0.935, bottom rim from u=0.15 to 0.85
const rimPts = [];

// Bottom rim: scan upward from y=H-2 until pixel brightness > 195 (white rim) or strong jump
for (let u = 0.16; u <= 0.84; u += 0.04) {
  const x = Math.round(u * W);
  for (let y = H - 5; y > Math.round(H * 0.55); y--) {
    const [r, g, b] = getRGB(x, y);
    const l = 0.299*r + 0.587*g + 0.114*b;
    // Outer lower rim lip is around L=155..200 transitioning from dark shadow (L<90) on left/bottom or beige (180) on right
    if (l > 195) {
      // step down slightly to find outer edge of rim (where L drops below 165)
      let ey = y;
      while (ey < H - 2) {
        const [r2, g2, b2] = getRGB(x, ey);
        const l2 = 0.299*r2 + 0.587*g2 + 0.114*b2;
        if (l2 < 165) break;
        ey++;
      }
      rimPts.push({ side: 'bot', x, y: ey, u: +(x/W).toFixed(4), v: +(ey/H).toFixed(4) });
      break;
    }
  }
}

// Top gap rim: u=0.58..0.67
for (let u = 0.58; u <= 0.67; u += 0.015) {
  const x = Math.round(u * W);
  for (let y = Math.round(H * 0.24); y < Math.round(H * 0.35); y++) {
    const [r, g, b] = getRGB(x, y);
    if (r > 205 && g > 205 && b > 195) {
      rimPts.push({ side: 'top', x, y, u: +(x/W).toFixed(4), v: +(y/H).toFixed(4) });
      break;
    }
  }
}

// Leftmost outer rim: scan right from x=30 at y=0.52..0.68
let minX = W, minXY = 0;
for (let v = 0.50; v <= 0.70; v += 0.02) {
  const y = Math.round(v * H);
  for (let x = 30; x < W * 0.25; x++) {
    const [r, g, b] = getRGB(x, y);
    if (r > 155 && g > 160 && b > 165) {
      if (x < minX) { minX = x; minXY = y; }
      rimPts.push({ side: 'left', x, y, u: +(x/W).toFixed(4), v: +(y/H).toFixed(4) });
      break;
    }
  }
}

// Rightmost outer rim: scan left from x=W-20 at y=0.45..0.72
let maxX = 0, maxXY = 0;
for (let v = 0.48; v <= 0.70; v += 0.02) {
  const y = Math.round(v * H);
  for (let x = W - 20; x > W * 0.75; x--) {
    const [r, g, b] = getRGB(x, y);
    if (r > 210 && g > 208 && b > 200) {
      if (x > maxX) { maxX = x; maxXY = y; }
      rimPts.push({ side: 'right', x, y, u: +(x/W).toFixed(4), v: +(y/H).toFixed(4) });
      break;
    }
  }
}

console.log('Measured key rim bounds:');
console.log('  leftmost:', { x: minX, y: minXY, u: +(minX/W).toFixed(4), v: +(minXY/H).toFixed(4) });
console.log('  rightmost:', { x: maxX, y: maxXY, u: +(maxX/W).toFixed(4), v: +(maxXY/H).toFixed(4) });
console.log('  top sample:', rimPts.filter(p => p.side === 'top').slice(0, 4));
console.log('  bot center:', rimPts.filter(p => p.side === 'bot' && Math.abs(p.u - 0.5) < 0.06));

// Optimize camera parameters (fov, dist, pitchDeg, targetY) to match projected 3D circle of R=10 on y=0.5 (rim height)
const aspect = W / H;
const R = 10.0;

function projectCirclePoint(theta, fovDeg, dist, pitchDeg, targetY) {
  const px = R * Math.cos(theta);
  const py = 0;
  const pz = R * Math.sin(theta);

  const pitch = pitchDeg * Math.PI / 180;
  const camY = targetY + dist * Math.sin(pitch);
  const camZ = dist * Math.cos(pitch);

  // Camera at (0, camY, camZ) looking at (0, targetY, 0)
  // Forward vector f = normalize(0, -sin(pitch), -cos(pitch))
  // Right vector r = (1, 0, 0)
  // Up vector u = cross(r, f) = (0, cos(pitch), -sin(pitch))
  const dx = px;
  const dy = py - camY;
  const dz = pz - camZ;

  const zCam = -(dy * (-Math.sin(pitch)) + dz * (-Math.cos(pitch))); // negative forward -> wait: depth along forward = dx*0 + dy*(-sin) + dz*(-cos)
  const depth = dy * (-Math.sin(pitch)) + dz * (-Math.cos(pitch));
  const yCam = dy * Math.cos(pitch) + dz * (-Math.sin(pitch));
  const xCam = dx;

  const f = 1 / Math.tan((fovDeg * Math.PI / 180) / 2);
  const ndcX = (xCam * (f / aspect)) / depth;
  const ndcY = (yCam * f) / depth;

  const u = (ndcX + 1) * 0.5;
  const v = (1 - ndcY) * 0.5;
  return { u, v };
}

// Compute distance from each measured rim point to nearest point on projected circle
function evalParams(fovDeg, dist, pitchDeg, targetY) {
  const N = 360;
  const proj = [];
  for (let i = 0; i < N; i++) {
    proj.push(projectCirclePoint((i / N) * Math.PI * 2, fovDeg, dist, pitchDeg, targetY));
  }
  let err = 0;
  for (const pt of rimPts) {
    let best = 1e9;
    for (const q of proj) {
      const du = (pt.u - q.u) * W;
      const dv = (pt.v - q.v) * H;
      const d2 = du * du + dv * dv;
      if (d2 < best) best = d2;
    }
    err += Math.sqrt(best);
  }
  return err / rimPts.length;
}

// Coarse grid search + coordinate refinement
let best = { err: 1e9, fov: 35, dist: 35, pitch: 25, targetY: 1.5 };
for (let fov = 20; fov <= 48; fov += 4) {
  for (let pitch = 20; pitch <= 32; pitch += 1.5) {
    for (let dist = 22; dist <= 60; dist += 3) {
      for (let ty = 0.0; ty <= 4.0; ty += 0.5) {
        const e = evalParams(fov, dist, pitch, ty);
        if (e < best.err) best = { err: e, fov, dist, pitch, targetY: ty };
      }
    }
  }
}
// Refine
for (const step of [1.0, 0.25, 0.05]) {
  let improved = true;
  while (improved) {
    improved = false;
    for (const key of ['fov', 'dist', 'pitch', 'targetY']) {
      for (const dir of [-1, 1]) {
        const cand = { ...best, [key]: best[key] + dir * step * (key === 'targetY' ? 0.2 : 1) };
        const e = evalParams(cand.fov, cand.dist, cand.pitch, cand.targetY);
        if (e < best.err - 1e-4) {
          best = { ...cand, err: e };
          improved = true;
        }
      }
    }
  }
}

console.log('\nFitted camera for plate outer circle (R=10 on y=0):');
console.log(best);
const pitch = best.pitch * Math.PI / 180;
console.log('Camera position:', {
  x: 0,
  y: +(best.targetY + best.dist * Math.sin(pitch)).toFixed(3),
  z: +(best.dist * Math.cos(pitch)).toFixed(3),
});
console.log('Camera target:', { x: 0, y: +best.targetY.toFixed(3), z: 0 });
// Print predicted extrema
const pts = Array.from({ length: 360 }, (_, i) => projectCirclePoint((i/360)*Math.PI*2, best.fov, best.dist, best.pitch, best.targetY));
const uMin = Math.min(...pts.map(p => p.u));
const uMax = Math.max(...pts.map(p => p.u));
const vMin = Math.min(...pts.map(p => p.v));
const vMax = Math.max(...pts.map(p => p.v));
console.log('Predicted screen bounds:', { uMin: +uMin.toFixed(4), uMax: +uMax.toFixed(4), vMin: +vMin.toFixed(4), vMax: +vMax.toFixed(4) });
