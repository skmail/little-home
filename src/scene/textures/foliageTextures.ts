// Procedural canvas texture generators for leaf clusters, pine/spruce needles, ferns, flowers, mushrooms, and smoke.
import { fbm2D, mulberry32 } from '../noise';
import type {
  BladeDetailLook,
  FernFrondLook,
  FoliageAtlasLook,
  LeafClusterLook,
  PineBoughLook,
  SmokePuffLook,
  SpruceWhorlLook,
} from '../../look/atlas/texture';
import { bleedTransparentRGB, makeCanvas, packCanvasRaw, rgb, type TextureMaps } from './canvasUtils';

export function drawLeafCluster(p: LeafClusterLook): TextureMaps {
  const [leafC, leafCtx] = makeCanvas(512, 512);
  {
    leafCtx.clearRect(0, 0, 512, 512);
    const rng = mulberry32(31415);

    // Draws one real sculpted botanical ovate/beech leaf with acuminate pointed tip, serrated edges, midrib & lateral veins!
    const drawBotanicalLeaf = (
      cx: number,
      cy: number,
      ang: number,
      len: number,
      wid: number,
      tone: number, // 0 = deep interior shadow, 0.5 = mid canopy, 1.0 = sunlit top leaf
      drawShadow: boolean
    ) => {
      leafCtx.save();
      leafCtx.translate(cx, cy);
      leafCtx.rotate(ang);

      // Build realistic ovate-lanceolate leaf path from petiole base (0,0) -> acuminate tip (len, 0)
      const traceLeaf = (scale = 1.0) => {
        const L = len * scale;
        const W = wid * scale;
        leafCtx.beginPath();
        leafCtx.moveTo(0, 0);
        // Subtle serrated organic margin along upper & lower blade halves (6 teeth/side)
        const steps = 6;
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          const env = Math.sin(Math.pow(t, 0.72) * Math.PI);
          const ser = s < steps ? (1.0 + 0.09 * ((s % 2) ? 1 : -0.6)) : 0.0;
          const x = t * L;
          const y = -W * env * ser;
          const px = ((s - 0.5) / steps) * L;
          const py = -W * Math.sin(Math.pow((s - 0.5) / steps, 0.72) * Math.PI) * (s < steps ? 1.06 : 0.65);
          leafCtx.quadraticCurveTo(px, py, x, y);
        }
        // Return along opposite margin to petiole base
        for (let s = steps - 1; s >= 0; s--) {
          const t = s / steps;
          const env = Math.sin(Math.pow(t, 0.72) * Math.PI);
          const ser = s > 0 ? (1.0 + 0.09 * ((s % 2) ? 1 : -0.6)) : 0.0;
          const x = t * L;
          const y = W * env * ser;
          const px = ((s + 0.5) / steps) * L;
          const py = W * Math.sin(Math.pow((s + 0.5) / steps, 0.72) * Math.PI) * (s > 0 ? 1.06 : 0.65);
          leafCtx.quadraticCurveTo(px, py, x, y);
        }
        leafCtx.closePath();
      };

      // Soft cast ambient occlusion shadow onto deeper leaves behind this leaf
      if (drawShadow) {
        leafCtx.save();
        leafCtx.translate(-3, 4);
        traceLeaf(1.03);
        leafCtx.fillStyle = 'rgba(12, 18, 8, 0.34)';
        leafCtx.fill();
        leafCtx.restore();
      }

      // Rich base-to-tip & half-blade lighting gradient (gives each individual leaf real 3D folded volume!)
      const jitter = (rng() - 0.5) * 18;
      const baseR = Math.round(Math.max(18, Math.min(235, p.shade[0] + tone * (p.sun[0] - p.shade[0]) + jitter)));
      const baseG = Math.round(Math.max(26, Math.min(248, p.shade[1] + tone * (p.sun[1] - p.shade[1]) + jitter * 0.9)));
      const baseB = Math.round(Math.max(14, Math.min(180, p.shade[2] + tone * (p.sun[2] - p.shade[2]) + jitter * 0.5)));

      const grad = leafCtx.createLinearGradient(0, -wid * 0.6, len, wid * 0.6);
      grad.addColorStop(0.0, `rgb(${Math.round(baseR * 0.68)},${Math.round(baseG * 0.72)},${Math.round(baseB * 0.66)})`);
      grad.addColorStop(0.48, `rgb(${baseR},${baseG},${baseB})`);
      grad.addColorStop(1.0, `rgb(${Math.min(252, Math.round(baseR * 1.24))},${Math.min(255, Math.round(baseG * 1.20))},${Math.min(210, Math.round(baseB * 1.10))})`);

      traceLeaf(1.0);
      leafCtx.fillStyle = grad;
      leafCtx.fill();

      // Subtle darker leaf-half fold along the central midrib (classic botanical folded V-blade!)
      leafCtx.save();
      leafCtx.clip();
      leafCtx.fillStyle = 'rgba(18, 28, 10, 0.14)';
      leafCtx.fillRect(0, 0, len, wid * 1.2);
      // Warm sunlit upper-edge translucency sheen on upper-tier leaves
      if (tone > 0.45) {
        leafCtx.fillStyle = `rgba(${p.sheen[0]}, ${p.sheen[1]}, ${p.sheen[2]}, ${(0.08 + (tone - 0.45) * 0.14).toFixed(3)})`;
        leafCtx.fillRect(len * 0.18, -wid * 1.1, len * 0.85, wid * 0.95);
      }
      leafCtx.restore();

      // Crisp pale central midrib & 4 pairs of angled lateral veins!
      if (tone > 0.22 && len > 24) {
        const veinA = 0.22 + tone * 0.34;
        leafCtx.strokeStyle = `rgba(${Math.min(255, baseR + 58)},${Math.min(255, baseG + 54)},${Math.min(220, baseB + 34)},${veinA.toFixed(2)})`;
        leafCtx.lineCap = 'round';
        leafCtx.lineWidth = Math.max(1.0, wid * 0.065);
        leafCtx.beginPath();
        leafCtx.moveTo(-2, 0);
        leafCtx.lineTo(len * 0.88, 0);
        leafCtx.stroke();

        leafCtx.lineWidth = Math.max(0.7, wid * 0.036);
        for (let v = 1; v <= 4; v++) {
          const vt = 0.16 + v * 0.165;
          const vx = vt * len;
          const vw = wid * Math.sin(Math.pow(vt, 0.72) * Math.PI) * 0.80;
          for (const side of [-1, 1]) {
            leafCtx.beginPath();
            leafCtx.moveTo(vx, 0);
            leafCtx.quadraticCurveTo(vx + len * 0.08, side * vw * 0.45, vx + len * 0.15, side * vw);
            leafCtx.stroke();
          }
        }
      }

      // Delicate dark woody petiole stem attaching leaf cleanly to the branch
      leafCtx.strokeStyle = 'rgb(64, 48, 30)';
      leafCtx.lineWidth = Math.max(1.2, wid * 0.075);
      leafCtx.beginPath();
      leafCtx.moveTo(-len * 0.12, 0);
      leafCtx.lineTo(len * 0.04, 0);
      leafCtx.stroke();

      leafCtx.restore();
    };

    // Build 7 organically radiating curved woody branchlets from the center-core of the foliage cluster
    const twigTips: Array<{ x: number; y: number; ang: number; len: number }> = [];
    const nTwigs = 7;
    for (let t = 0; t < nTwigs; t++) {
      const baseA = (t / nTwigs) * Math.PI * 2 - Math.PI * 0.5 + (rng() - 0.5) * 0.34;
      const tLen = 128 + rng() * 68;
      const sx = 256 + Math.cos(baseA) * 14;
      const sy = 256 + Math.sin(baseA) * 14;
      const ex = 256 + Math.cos(baseA) * tLen;
      const ey = 256 + Math.sin(baseA) * tLen;
      twigTips.push({ x: ex, y: ey, ang: baseA, len: tLen });
      void sx; void sy;
    }

    // Layer 0 (Deep Shaded Back Foliage): fills organic interior silhouette with real overlapping dark leaves
    for (let i = 0; i < 64; i++) {
      const a = (i / 64) * Math.PI * 2 + (rng() - 0.5) * 0.28;
      const r = 18 + Math.pow(rng(), 0.72) * 138;
      const cx = 256 + Math.cos(a) * r;
      const cy = 256 + Math.sin(a) * r;
      const leafA = a + (rng() - 0.5) * 1.1;
      drawBotanicalLeaf(cx, cy, leafA, 48 + rng() * 34, 20 + rng() * 14, 0.08 + rng() * 0.22, false);
    }

    // Layer 1 (Woody Dark-Bark Branch Skeleton visible organically peeking between leaf gaps!)
    leafCtx.lineCap = 'round';
    for (const tw of twigTips) {
      leafCtx.strokeStyle = 'rgb(62, 46, 30)';
      leafCtx.lineWidth = 5.5;
      leafCtx.beginPath();
      leafCtx.moveTo(256, 256);
      const midA = tw.ang + (rng() - 0.5) * 0.22;
      leafCtx.quadraticCurveTo(
        256 + Math.cos(midA) * tw.len * 0.52,
        256 + Math.sin(midA) * tw.len * 0.52,
        tw.x,
        tw.y
      );
      leafCtx.stroke();
    }

    // Layer 2 (Mid-Tier Botanical Branchlet Leaves arranged in natural alternating opposite pairs along every twig!)
    for (const tw of twigTips) {
      const pairs = 5;
      for (let p = 0; p < pairs; p++) {
        const f = 0.22 + (p / pairs) * 0.72;
        const bx = 256 + Math.cos(tw.ang) * (tw.len * f);
        const by = 256 + Math.sin(tw.ang) * (tw.len * f);
        const sz = (1.05 - f * 0.34) * (44 + rng() * 20);
        for (const side of [-1, 1]) {
          const la = tw.ang + side * (0.58 + (rng() - 0.5) * 0.32);
          drawBotanicalLeaf(bx, by, la, sz, sz * (0.42 + rng() * 0.12), 0.38 + f * 0.28 + rng() * 0.14, true);
        }
      }
      // Terminal end leaf at tip of every twig!
      drawBotanicalLeaf(tw.x - Math.cos(tw.ang) * 8, tw.y - Math.sin(tw.ang) * 8, tw.ang + (rng() - 0.5) * 0.25, 42 + rng() * 18, 19 + rng() * 8, 0.66 + rng() * 0.22, true);
    }

    // Layer 3 (Sunlit Foreground Crown Leaves with crisp venation & warm sunlight translucency!)
    for (let i = 0; i < 42; i++) {
      const a = rng() * Math.PI * 2;
      const r = 14 + Math.pow(rng(), 0.65) * 148;
      const cx = 256 + Math.cos(a) * r + 6;
      const cy = 256 + Math.sin(a) * r - 6;
      const la = a + (rng() - 0.5) * 1.25;
      const lLen = 36 + rng() * 28;
      drawBotanicalLeaf(cx, cy, la, lLen, lLen * (0.42 + rng() * 0.10), 0.68 + rng() * 0.32, true);
    }

    bleedTransparentRGB(leafC, 6);
  }
  return { map: packCanvasRaw(leafC, { srgb: true, clamp: true }) };
}

/** 9. HIGH-CONTRAST FEATHERY SPRUCE/PINE BOUGH (dark shaded interior + crisp fine needles + RGB bleed!) */
export function drawPineBough({ core, needle }: PineBoughLook): TextureMaps {
  const [pineC, pineCtx] = makeCanvas(256, 256);
  {
    pineCtx.clearRect(0, 0, 256, 256);
    const rng = mulberry32(27182);
    // Deep shadow core needles (keeps interior dark P10 ~ 20 & prevents mipmap pinholes!)
    for (let i = 0; i < 110; i++) {
      const a = rng() * Math.PI * 2;
      const r = Math.pow(rng(), 0.68) * 80;
      const shade = Math.round(40 + (r / 80) * 62 + (rng() - 0.5) * 24);
      pineCtx.fillStyle = `rgb(${Math.max(14, shade + core[0])},${Math.max(18, shade + core[1])},${Math.max(12, shade + core[2])})`;
      pineCtx.beginPath();
      pineCtx.ellipse(128 + Math.cos(a) * r, 128 + Math.sin(a) * r, 12 + rng() * 9, 6 + rng() * 5, a, 0, Math.PI * 2);
      pineCtx.fill();
    }
    const branches = 18;
    for (let b = 0; b < branches; b++) {
      const ang = (b / branches) * Math.PI * 2 + (rng() - 0.5) * 0.16;
      const bLen = 82 + rng() * 38;
      const cos = Math.cos(ang), sin = Math.sin(ang);
      for (let d = 12; d < bLen; d += 2.6) {
        const t = d / bLen;
        const bx = 128 + cos * d;
        const by = 128 + sin * d;
        const nLen = (1 - t * 0.50) * (15 + rng() * 9);
        const shade = Math.round(78 + t * 135 + (rng() - 0.5) * 36);
        pineCtx.strokeStyle = `rgb(${Math.max(18, Math.min(255, shade + needle[0]))},${Math.max(22, Math.min(255, shade + needle[1]))},${Math.max(16, Math.min(255, shade + needle[2]))})`;
        pineCtx.lineWidth = 3.1;
        for (const side of [-1, 1]) {
          const na = ang + side * (0.45 + rng() * 0.38);
          pineCtx.beginPath();
          pineCtx.moveTo(bx, by);
          pineCtx.lineTo(bx + Math.cos(na) * nLen, by + Math.sin(na) * nLen);
          pineCtx.stroke();
        }
      }
    }
    bleedTransparentRGB(pineC, 4);
  }
  return { map: packCanvasRaw(pineC, { srgb: true, clamp: true }) };
}

/** 9b. Spruce whorl seen from above: 11 boughs of uneven length, each with forward-swept side twigs
 * that carry fine needles. Drawn at 1024 px so single needles still resolve in close-up views.
 * Gaps between boughs are transparent, which gives each tier a feathered outline. */
export function drawSpruceWhorl({ underlay, needle: needleTint, fresh: freshTint, twig: twigTint }: SpruceWhorlLook): TextureMaps {
  const [spruceC, spruceCtx] = makeCanvas(1024, 1024);
  {
    const ctx = spruceCtx;
    const rng = mulberry32(77031);
    const C = 512;
    ctx.clearRect(0, 0, 1024, 1024);
    ctx.lineCap = 'round';
    const twigColor = rgb(twigTint);
    // One needled twig from (x, y) along angle a. `tip` (0..1) marks pale new growth at bough ends.
    const twig = (x: number, y: number, a: number, len: number, needle: number, tip: number) => {
      const ux = Math.cos(a);
      const uy = Math.sin(a);
      // Shaded lower needle underlay (deep pine green, never crushed near-black that reads as black bars up close)
      const r0 = Math.hypot(x - C, y - C) / C;
      const u0 = Math.round(76 + r0 * 52);
      ctx.strokeStyle = `rgb(${Math.max(24, u0 + underlay[0])},${Math.max(32, u0 + underlay[1])},${Math.max(20, u0 + underlay[2])})`;
      ctx.lineWidth = needle * 0.68;
      // Stop short of the tip: the needles shorten there, and the round cap would show past them as a dark blob.
      const uLen = Math.max(0, len - needle * 1.15);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + ux * uLen, y + uy * uLen);
      ctx.stroke();

      // Deep shaded woody spruce twig core visible near inner branch junctions
      ctx.strokeStyle = twigColor;
      ctx.lineWidth = Math.max(1.8, (1.15 - r0 * 0.7) * 4.2);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + ux * len * 0.84, y + uy * len * 0.84);
      ctx.stroke();

      // Crisp upper sunlit needles + fresh warm-green spring buds at outer shoot tips!
      for (let d = 0; d < len; d += 2.3) {
        const t = d / len;
        const px = x + ux * d;
        const py = y + uy * d;
        const rad = Math.hypot(px - C, py - C) / C;
        const fresh = tip * smooth(0.58, 1.0, t);
        const v = 86 + rad * 144 + (rng() - 0.5) * 44 + fresh * 34;
        const rr = Math.max(24, Math.min(255, v + needleTint[0] + fresh * freshTint[0]));
        const gg = Math.max(34, Math.min(255, v + needleTint[1] + fresh * freshTint[1]));
        const bb = Math.max(22, Math.min(255, v + needleTint[2] + fresh * freshTint[2]));
        ctx.strokeStyle = `rgb(${rr | 0},${gg | 0},${bb | 0})`;
        ctx.lineWidth = 2.05;
        for (const side of [-1, 1]) {
          const na = a + side * (0.68 + rng() * 0.48);
          const nl = needle * (1 - t * 0.42) * (0.76 + rng() * 0.48);
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(px + Math.cos(na) * nl, py + Math.sin(na) * nl);
          ctx.stroke();
        }
      }
    };
    const smooth = (a: number, b: number, v: number) => {
      const k = Math.max(0, Math.min(1, (v - a) / (b - a)));
      return k * k * (3 - 2 * k);
    };
    const boughs = 11;
    for (let b = 0; b < boughs; b++) {
      const ang = (b / boughs) * Math.PI * 2 + (rng() - 0.5) * 0.26;
      const L = (0.68 + rng() * 0.3) * C * 0.97;
      const ux = Math.cos(ang);
      const uy = Math.sin(ang);
      for (let d = L * 0.1; d < L * 0.96; d += 21) {
        const t = d / L;
        for (const side of [-1, 1]) {
          if (rng() < 0.08) continue; // a missing twig now and then
          const tl = (Math.pow(1 - t, 0.75) * 0.44 * L + 16) * (0.75 + rng() * 0.45);
          const ta = ang + side * (0.82 - 0.3 * t + (rng() - 0.5) * 0.16);
          twig(C + ux * d, C + uy * d, ta, tl, 12, 1);
        }
      }
      twig(C + ux * 10, C + uy * 10, ang, L - 10, 14, 1);
    }
    bleedTransparentRGB(spruceC, 3);
  }
  return { map: packCanvasRaw(spruceC, { srgb: true, clamp: true }) };
}

/** 9b. High-Resolution 512x512 Bipinnate Woodland Lady-Fern Frond (delicate rounded pinnules, dark rachis & venation!) */
export function drawFernFrond(p: FernFrondLook): TextureMaps {
  const [fernC, fernCtx] = makeCanvas(512, 512);
  {
    const W = 512, H = 512;
    fernCtx.clearRect(0, 0, W, H);
    const fRng = mulberry32(44921);

    // Tapered organic central rachis stem (dark chestnut-olive at base -> fresh bright chartreuse at tip)
    const stemGrad = fernCtx.createLinearGradient(0, H, 0, 12);
    stemGrad.addColorStop(0.0, rgb(p.stem[0]));
    stemGrad.addColorStop(0.45, rgb(p.stem[1]));
    stemGrad.addColorStop(1.0, rgb(p.stem[2]));
    fernCtx.strokeStyle = stemGrad;
    fernCtx.lineCap = 'round';
    for (let y = H - 6; y > 16; y -= 6) {
      const t = 1 - y / H;
      fernCtx.lineWidth = Math.max(1.8, (1 - t * 0.84) * 9.5);
      fernCtx.beginPath();
      fernCtx.moveTo(W * 0.5, y);
      fernCtx.lineTo(W * 0.5, y - 7);
      fernCtx.stroke();
    }

    // 26 alternating pairs of true bipinnate pinnae (each pinna carries individual rounded-tip pinnule sub-leaflets!)
    const pairs = 26;
    for (let i = 0; i < pairs; i++) {
      const t = 0.06 + (i / (pairs - 1)) * 0.90;
      const env = Math.sin(Math.pow(t, 0.70) * Math.PI) * (1.0 - t * 0.10);
      const pinnaLen = (18 + env * 212) * (0.94 + fRng() * 0.12);
      const baseY = H * (1 - t);

      for (const side of [-1, 1]) {
        const py = baseY + (side === 1 ? -6.5 : 0);
        const angle = side * (1.36 - t * 0.48 + (fRng() - 0.5) * 0.05);
        const dx = Math.sin(angle);
        const dy = -Math.cos(angle);
        const nx = -dy * side;
        const ny = dx * side;

        const fresh = Math.pow(t, 1.25);
        const baseR = Math.round(p.old[0] + fresh * (p.fresh[0] - p.old[0]) + (fRng() - 0.5) * 14);
        const baseG = Math.round(p.old[1] + fresh * (p.fresh[1] - p.old[1]) + (fRng() - 0.5) * 16);
        const baseB = Math.round(p.old[2] + fresh * (p.fresh[2] - p.old[2]) + (fRng() - 0.5) * 8);

        // Delicate pinna midrib stalk
        fernCtx.strokeStyle = `rgb(${Math.round(baseR * 0.84)},${Math.round(baseG * 0.90)},${Math.round(baseB * 0.78)})`;
        fernCtx.lineWidth = Math.max(1.2, (1 - t * 0.65) * 3.0);
        fernCtx.beginPath();
        fernCtx.moveTo(W * 0.5, py);
        fernCtx.lineTo(W * 0.5 + dx * pinnaLen * 0.96, py + dy * pinnaLen * 0.96);
        fernCtx.stroke();

        // Individual botanical pinnule sub-leaflets along BOTH sides of every pinna!
        const pinnulePairs = Math.max(3, Math.round(3 + env * 11));
        for (let k = 0; k < pinnulePairs; k++) {
          const u = (k + 0.35) / pinnulePairs;
          const pEnv = Math.sin(Math.pow(u, 0.68) * Math.PI * 0.96) * (1.0 - u * 0.26);
          const subLen = Math.max(5.0, (6.0 + env * 20.5) * pEnv * (0.90 + fRng() * 0.20));
          const subW = Math.max(3.4, subLen * 0.50);
          const ox = W * 0.5 + dx * (pinnaLen * u);
          const oy = py + dy * (pinnaLen * u);

          for (const pSide of [-1, 1]) {
            const pAng = Math.atan2(dy, dx) + pSide * (1.08 - u * 0.28) * side;

            const shade = 0.78 + 0.28 * u + (pSide === 1 ? 0.08 : -0.04);
            const r = Math.min(242, Math.round(baseR * shade));
            const g = Math.min(248, Math.round(baseG * shade));
            const b = Math.min(188, Math.round(baseB * shade));

            fernCtx.save();
            fernCtx.translate(ox, oy);
            fernCtx.rotate(pAng);
            const grad = fernCtx.createLinearGradient(0, 0, subLen, 0);
            grad.addColorStop(0.0, `rgb(${Math.round(r * 0.76)},${Math.round(g * 0.82)},${Math.round(b * 0.74)})`);
            grad.addColorStop(1.0, `rgb(${Math.min(244, r + 28)},${Math.min(250, g + 26)},${Math.min(198, b + 10)})`);
            fernCtx.fillStyle = grad;
            fernCtx.beginPath();
            fernCtx.moveTo(-0.5, -subW * 0.46);
            fernCtx.quadraticCurveTo(subLen * 0.60, -subW * 0.92, subLen, 0);
            fernCtx.quadraticCurveTo(subLen * 0.60, subW * 0.92, -0.5, subW * 0.46);
            fernCtx.closePath();
            fernCtx.fill();
            fernCtx.restore();
          }
        }
        void nx; void ny;
      }
    }
    bleedTransparentRGB(fernC, 5);
  }
  return { map: packCanvasRaw(fernC, { srgb: true, clamp: true }) };
}

/** 9d. High-Resolution 512x512 Botanical Flower Petal, Stamen & Spire Floret Atlas:
 *   - Left half  (u 0.00..0.50, v 0.00..1.00): Silky ruffled obovate wildflower petal (translucent radiating veins, soft apical cleft, shaded nectar throat)
 *   - Top-right  (u 0.50..1.00, v 0.50..1.00): Stippled golden pollen disc + fine radiating botanical anther filaments
 *   - Bot-right  (u 0.50..1.00, v 0.00..0.50): Open-lipped speckled foxglove/lupine floret petal with ruffled margin & throat spots */
export function drawFlowerPetals(): TextureMaps {
  const [petalC, petalCtx] = makeCanvas(512, 512);
  {
    const pRng = mulberry32(88421);
    petalCtx.clearRect(0, 0, 512, 512);

    // --- A) LEFT HALF (x 0..256, y 0..512): Silk-veined organic obovate wildflower petal ---
    // UV v=0 is bottom (y=512 = claw base), UV v=1 is top (y=0 = ruffled petal tip)
    petalCtx.save();
    petalCtx.beginPath();
    petalCtx.moveTo(128, 496);
    petalCtx.bezierCurveTo(96, 466, 22, 340, 20, 206);
    petalCtx.bezierCurveTo(18, 92, 62, 24, 114, 24);
    // Subtle natural organic apical cleft / gentle ruffle wave at petal tip
    petalCtx.quadraticCurveTo(128, 40, 142, 22);
    petalCtx.bezierCurveTo(194, 20, 238, 90, 236, 208);
    petalCtx.bezierCurveTo(234, 342, 160, 466, 128, 496);
    petalCtx.closePath();

    // Base luminous translucent silk gradient (shaded claw -> creamy luminous mid-blade -> crisp rim)
    const pGrad = petalCtx.createLinearGradient(128, 496, 128, 20);
    pGrad.addColorStop(0.00, 'rgb(168, 164, 152)');
    pGrad.addColorStop(0.16, 'rgb(218, 215, 206)');
    pGrad.addColorStop(0.45, 'rgb(246, 245, 240)');
    pGrad.addColorStop(0.85, 'rgb(255, 254, 250)');
    pGrad.addColorStop(1.00, 'rgb(242, 240, 234)');
    petalCtx.fillStyle = pGrad;
    petalCtx.fill();

    // Clip interior to draw delicate translucent radial petal veins & silky lengthwise pleats
    petalCtx.clip();
    // Subtle cupped side-margin warmth & central mid-fold shading
    const foldGrad = petalCtx.createLinearGradient(20, 240, 236, 240);
    foldGrad.addColorStop(0.00, 'rgba(210, 205, 195, 0.24)');
    foldGrad.addColorStop(0.25, 'rgba(255, 255, 255, 0.14)');
    foldGrad.addColorStop(0.50, 'rgba(185, 180, 170, 0.16)');
    foldGrad.addColorStop(0.75, 'rgba(255, 255, 255, 0.14)');
    foldGrad.addColorStop(1.00, 'rgba(210, 205, 195, 0.24)');
    petalCtx.fillStyle = foldGrad;
    petalCtx.fillRect(0, 0, 256, 512);

    // 15 delicate radiating botanical petal veins fanning gracefully from the claw to the ruffled margin
    petalCtx.lineCap = 'round';
    for (let v = -7; v <= 7; v++) {
      const frac = v / 7;
      const spreadX = 128 + frac * 116;
      const midX = 128 + frac * 68;
      const tipY = 34 + Math.abs(frac) * 118;
      petalCtx.strokeStyle = v === 0 ? 'rgba(155, 150, 138, 0.36)' : 'rgba(170, 166, 154, 0.24)';
      petalCtx.lineWidth = v === 0 ? 3.2 : (2.2 - Math.abs(frac) * 0.9);
      petalCtx.beginPath();
      petalCtx.moveTo(128 + frac * 8, 492);
      petalCtx.bezierCurveTo(128 + frac * 34, 360, midX, 200, spreadX, tipY);
      petalCtx.stroke();

      // Delicate fine highlight vein running alongside
      petalCtx.strokeStyle = 'rgba(255, 255, 255, 0.30)';
      petalCtx.lineWidth = 1.0;
      petalCtx.beginPath();
      petalCtx.moveTo(128 + frac * 8 + 2, 488);
      petalCtx.bezierCurveTo(128 + frac * 34 + 2, 358, midX + 2, 198, spreadX + 1.5, tipY + 4);
      petalCtx.stroke();
    }
    // Fine nectar-guide radial streaks deep in the flower throat
    for (let n = -4; n <= 4; n++) {
      const nf = n / 4;
      petalCtx.strokeStyle = 'rgba(128, 120, 102, 0.28)';
      petalCtx.lineWidth = 2.0;
      petalCtx.beginPath();
      petalCtx.moveTo(128 + nf * 6, 494);
      petalCtx.quadraticCurveTo(128 + nf * 22, 425, 128 + nf * 38, 365);
      petalCtx.stroke();
    }
    petalCtx.restore();

    // --- B) TOP-RIGHT (x 256..512, y 0..256): Stippled golden-amber stamen & pollen disc ---
    // (Canvas y=0..256 corresponds to Three.js UV v=0.5..1.0!)
    const sx = 384, sy = 128;
    const sGrad = petalCtx.createRadialGradient(sx, sy, 6, sx, sy, 118);
    sGrad.addColorStop(0.00, 'rgb(255, 218, 72)');
    sGrad.addColorStop(0.45, 'rgb(236, 174, 36)');
    sGrad.addColorStop(0.80, 'rgb(178, 112, 20)');
    sGrad.addColorStop(1.00, 'rgb(112, 66, 14)');
    petalCtx.fillStyle = sGrad;
    petalCtx.fillRect(256, 0, 256, 256);

    // Dense phyllotaxis spiral of tiny raised golden pollen florets & dark amber crevices!
    for (let i = 0; i < 240; i++) {
      const r = Math.sqrt(i / 240) * 112;
      const a = i * 2.39996;
      const px = sx + Math.cos(a) * r;
      const py = sy + Math.sin(a) * r;
      const rad = 2.8 + (r / 112) * 3.0 + pRng() * 1.4;
      // Dark crevice shadow under each floret
      petalCtx.fillStyle = 'rgba(92, 48, 8, 0.45)';
      petalCtx.beginPath();
      petalCtx.arc(px + 1.2, py + 1.4, rad, 0, Math.PI * 2);
      petalCtx.fill();
      // Sunlit golden pollen bead
      const bright = 0.78 + pRng() * 0.26 - (r / 112) * 0.22;
      petalCtx.fillStyle = `rgb(${Math.min(255, Math.round(255 * bright))},${Math.min(255, Math.round(205 * bright))},${Math.round(48 * bright)})`;
      petalCtx.beginPath();
      petalCtx.arc(px, py, rad * 0.85, 0, Math.PI * 2);
      petalCtx.fill();
    }

    // --- C) BOTTOM-RIGHT (x 256..512, y 256..512): Speckled open-lipped foxglove/lupine bell petal ---
    // (Canvas y=256..512 corresponds to Three.js UV v=0.0..0.5! Base at y=506, lip at y=264)
    petalCtx.save();
    petalCtx.beginPath();
    petalCtx.moveTo(384, 506);
    petalCtx.bezierCurveTo(346, 484, 286, 404, 284, 336);
    petalCtx.bezierCurveTo(282, 286, 326, 266, 366, 268);
    petalCtx.quadraticCurveTo(384, 260, 402, 268);
    petalCtx.bezierCurveTo(442, 266, 486, 286, 484, 336);
    petalCtx.bezierCurveTo(482, 404, 422, 484, 384, 506);
    petalCtx.closePath();

    const fGrad = petalCtx.createLinearGradient(384, 506, 384, 264);
    fGrad.addColorStop(0.00, 'rgb(142, 138, 146)');
    fGrad.addColorStop(0.28, 'rgb(214, 210, 218)');
    fGrad.addColorStop(0.68, 'rgb(248, 246, 250)');
    fGrad.addColorStop(1.00, 'rgb(255, 254, 255)');
    petalCtx.fillStyle = fGrad;
    petalCtx.fill();
    petalCtx.clip();

    // Subtle delicate foxglove throat speckles & longitudinal bell veins
    for (let v = -4; v <= 4; v++) {
      const f = v / 4;
      petalCtx.strokeStyle = 'rgba(155, 148, 162, 0.24)';
      petalCtx.lineWidth = 1.6;
      petalCtx.beginPath();
      petalCtx.moveTo(384 + f * 6, 504);
      petalCtx.quadraticCurveTo(384 + f * 48, 395, 384 + f * 78, 280);
      petalCtx.stroke();
    }
    for (let s = 0; s < 18; s++) {
      const spX = 384 + (pRng() - 0.5) * 90;
      const spY = 340 + pRng() * 115;
      const spR = 3.2 + pRng() * 4.2;
      petalCtx.fillStyle = 'rgba(255, 255, 255, 0.35)';
      petalCtx.beginPath();
      petalCtx.arc(spX, spY, spR * 1.35, 0, Math.PI * 2);
      petalCtx.fill();
      petalCtx.fillStyle = 'rgba(110, 86, 108, 0.42)';
      petalCtx.beginPath();
      petalCtx.arc(spX, spY, spR * 0.72, 0, Math.PI * 2);
      petalCtx.fill();
    }
    petalCtx.restore();

    bleedTransparentRGB(petalC, 5);
  }
  return { map: packCanvasRaw(petalC, { srgb: true, clamp: true }) };
}

/** 9e. 256x256 Woodland Fungi / Toadstool Atlas (top half = speckled organic cap, bottom-left = radial gills, bottom-right = fibrous stalk) */
export function drawMushrooms(): TextureMaps {
  const [mushC, mushCtx] = makeCanvas(256, 256);
  {
    const mRng = mulberry32(51903);
    // Top half (y 0..128 => UV v 0.5..1.0): organic woodland cap with radial striations & cream flecks
    const capGrad = mushCtx.createLinearGradient(0, 0, 0, 128);
    capGrad.addColorStop(0.0, 'rgb(218, 198, 182)');
    capGrad.addColorStop(0.5, 'rgb(238, 228, 218)');
    capGrad.addColorStop(1.0, 'rgb(186, 174, 162)');
    mushCtx.fillStyle = capGrad;
    mushCtx.fillRect(0, 0, 256, 128);
    // Fine fibrous cap streaks
    for (let i = 0; i < 160; i++) {
      const x = mRng() * 256;
      const shade = 150 + Math.round(mRng() * 90);
      mushCtx.strokeStyle = `rgba(${shade},${shade - 6},${shade - 14},0.28)`;
      mushCtx.lineWidth = 1.0 + mRng() * 1.8;
      mushCtx.beginPath();
      mushCtx.moveTo(x, 0);
      mushCtx.lineTo(x + (mRng() - 0.5) * 8, 128);
      mushCtx.stroke();
    }
    // Natural cream/ivory speckled warts (subtle organic woodland mushroom patina)
    for (let i = 0; i < 48; i++) {
      const x = mRng() * 256;
      const y = 12 + mRng() * 102;
      const rx = 3.0 + mRng() * 6.5;
      const ry = rx * (0.62 + mRng() * 0.35);
      mushCtx.fillStyle = 'rgba(130, 112, 92, 0.26)';
      mushCtx.beginPath();
      mushCtx.ellipse(x + 1, y + 1.5, rx, ry, mRng() * 3, 0, Math.PI * 2);
      mushCtx.fill();
      mushCtx.fillStyle = 'rgba(252, 246, 232, 0.78)';
      mushCtx.beginPath();
      mushCtx.ellipse(x, y, rx * 0.88, ry * 0.88, mRng() * 3, 0, Math.PI * 2);
      mushCtx.fill();
    }

    // Bottom-left (x 0..128, y 128..256 => UV u 0..0.5, v 0..0.5): crisp radial underside gills (lamellae)
    const gx = 64, gy = 192;
    mushCtx.fillStyle = 'rgb(198, 184, 152)';
    mushCtx.fillRect(0, 128, 128, 128);
    for (let g = 0; g < 64; g++) {
      const a = (g / 64) * Math.PI * 2;
      const r0 = (g % 2 === 0) ? 10 : 28;
      mushCtx.strokeStyle = (g % 2 === 0) ? 'rgba(92, 74, 48, 0.65)' : 'rgba(116, 96, 66, 0.45)';
      mushCtx.lineWidth = 1.4;
      mushCtx.beginPath();
      mushCtx.moveTo(gx + Math.cos(a) * r0, gy + Math.sin(a) * r0);
      mushCtx.lineTo(gx + Math.cos(a) * 63, gy + Math.sin(a) * 63);
      mushCtx.stroke();
    }

    // Bottom-right (x 128..256, y 128..256 => UV u 0.5..1.0, v 0..0.5): fibrous cream mushroom stalk
    mushCtx.fillStyle = 'rgb(228, 220, 202)';
    mushCtx.fillRect(128, 128, 128, 128);
    for (let i = 0; i < 90; i++) {
      const x = 128 + mRng() * 128;
      mushCtx.strokeStyle = `rgba(148, 134, 110, ${(0.18 + mRng() * 0.24).toFixed(2)})`;
      mushCtx.lineWidth = 1.2 + mRng() * 1.4;
      mushCtx.beginPath();
      mushCtx.moveTo(x, 128);
      mushCtx.lineTo(x + (mRng() - 0.5) * 4, 256);
      mushCtx.stroke();
    }
  }
  return { map: packCanvasRaw(mushC, { srgb: true, clamp: true }) };
}

/** 9f. 256x256 Fibrous Botanical Blade & Velvet Cattail Texture:
 *   - Left half  (u 0..0.5): Parallel chlorophyll veins + central vascular midrib for grass, sedge, stems & basal leaves
 *   - Right half (u 0.5..1.0): Dense velvety fuzzy seed-fluff micro-grain for dark-espresso cattail heads */
export function drawBladeDetail(p: BladeDetailLook): TextureMaps {
  const [bladeC, bladeCtx] = makeCanvas(256, 256);
  {
    const bRng = mulberry32(30917);
    // Left half: smooth botanical blade base with subtle midrib highlight & parallel veins
    const bGrad = bladeCtx.createLinearGradient(0, 0, 128, 0);
    bGrad.addColorStop(0.00, rgb(p.blade[0]));
    bGrad.addColorStop(0.42, rgb(p.blade[1]));
    bGrad.addColorStop(0.50, rgb(p.blade[2]));
    bGrad.addColorStop(0.58, rgb(p.blade[1]));
    bGrad.addColorStop(1.00, rgb(p.blade[0]));
    bladeCtx.fillStyle = bGrad;
    bladeCtx.fillRect(0, 0, 128, 256);
    for (let i = 0; i < 42; i++) {
      const x = (i / 42) * 128;
      bladeCtx.strokeStyle = i % 2 === 0 ? 'rgba(130, 148, 110, 0.34)' : 'rgba(255, 255, 240, 0.24)';
      bladeCtx.lineWidth = 1.4;
      bladeCtx.beginPath();
      bladeCtx.moveTo(x, 0);
      bladeCtx.lineTo(x, 256);
      bladeCtx.stroke();
    }

    // Right half: tactile velvety fuzzy cattail micro-grain (warm-shaded stippled fibers)
    bladeCtx.fillStyle = 'rgb(218, 206, 194)';
    bladeCtx.fillRect(128, 0, 128, 256);
    for (let i = 0; i < 1600; i++) {
      const x = 128 + bRng() * 128;
      const y = bRng() * 256;
      const v = Math.round(135 + bRng() * 115);
      bladeCtx.fillStyle = `rgba(${v},${Math.round(v * 0.94)},${Math.round(v * 0.88)},0.58)`;
      bladeCtx.fillRect(x, y, 2.2, 1.5);
    }
  }
  return { map: packCanvasRaw(bladeC, { srgb: true, clamp: true }) };
}

/** 9g. 512x512 Botanical 3D Single-Leaf, Hosta, Fern-Pinna & Woody-Twig Atlas (alpha-cutout with edge-bled RGB!):
 *   - Top-Left  (u 0.00..0.50, v 0.50..1.00): Single finely serrated ovate beech/hazel leaf (14 teeth, midrib, lateral veins)
 *   - Top-Right (u 0.50..1.00, v 0.50..1.00): Smooth curved cordate-ovate ribbed woodland hosta leaf (zero polygon corners!)
 *   - Bot-Left  (u 0.00..0.50, v 0.00..0.50): Feathered individual fern pinna with 9 pairs of rounded sub-pinnules (for 3D bipinnate ferns!)
 *   - Bot-Right (u 0.50..1.00, v 0.00..0.50): Solid opaque dark fibrous woody shrub twig bark with pale lenticels */
export function drawFoliageAtlas(p: FoliageAtlasLook): TextureMaps {
  const [f3dC, f3dCtx] = makeCanvas(512, 512);
  {
    const lRng = mulberry32(94127);
    f3dCtx.clearRect(0, 0, 512, 512);

    // --- A) TOP-LEFT (x 0..256, y 0..256 => UV u 0..0.5, v 0.5..1.0): Finely Serrated Single Ovate Botanical Leaf ---
    // Base petiole at y=248 (v=0.515), pointed acuminate apex at y=8 (v=0.985)
    f3dCtx.save();
    f3dCtx.beginPath();
    f3dCtx.moveTo(128, 246);
    const teeth = 9;
    // Left serrated ovate margin from base (t=0) to apex (t=1)
    for (let i = 0; i < teeth; i++) {
      const t0 = i / teeth;
      const t1 = (i + 0.65) / teeth;
      const t2 = (i + 1) / teeth;
      const w0 = Math.sin(Math.pow(t0, 0.72) * Math.PI) * 102;
      const w1 = Math.sin(Math.pow(t1, 0.72) * Math.PI) * 112;
      const w2 = Math.sin(Math.pow(t2, 0.72) * Math.PI) * 96;
      const y1 = 244 - t1 * 234;
      const y2 = 244 - t2 * 234;
      f3dCtx.quadraticCurveTo(128 - (w0 + w1) * 0.52, y1 + 8, 128 - w1, y1);
      f3dCtx.lineTo(128 - w2, y2);
    }
    f3dCtx.lineTo(128, 8);
    // Right serrated ovate margin from apex (t=1) down to base (t=0)
    for (let i = teeth - 1; i >= 0; i--) {
      const t0 = i / teeth;
      const t1 = (i + 0.65) / teeth;
      const t2 = (i + 1) / teeth;
      const w0 = Math.sin(Math.pow(t0, 0.72) * Math.PI) * 102;
      const w1 = Math.sin(Math.pow(t1, 0.72) * Math.PI) * 112;
      const w2 = Math.sin(Math.pow(t2, 0.72) * Math.PI) * 96;
      const y0 = 244 - t0 * 234;
      const y1 = 244 - t1 * 234;
      f3dCtx.lineTo(128 + w1, y1);
      f3dCtx.quadraticCurveTo(128 + (w0 + w1) * 0.52, y1 + 8, 128 + w0, y0);
      void w2;
    }
    f3dCtx.closePath();

    const bladeGrad = f3dCtx.createLinearGradient(128, 248, 128, 8);
    bladeGrad.addColorStop(0.00, rgb(p.leaf[0]));
    bladeGrad.addColorStop(0.32, rgb(p.leaf[1]));
    bladeGrad.addColorStop(0.78, rgb(p.leaf[2]));
    bladeGrad.addColorStop(1.00, rgb(p.leaf[3]));
    f3dCtx.fillStyle = bladeGrad;
    f3dCtx.fill();
    f3dCtx.clip();

    // Subtle 3D V-fold shading across central midrib
    const foldGrad = f3dCtx.createLinearGradient(20, 128, 236, 128);
    foldGrad.addColorStop(0.00, 'rgba(84, 108, 60, 0.28)');
    foldGrad.addColorStop(0.46, 'rgba(130, 154, 96, 0.14)');
    foldGrad.addColorStop(0.50, 'rgba(92, 118, 62, 0.24)');
    foldGrad.addColorStop(0.55, 'rgba(252, 255, 224, 0.22)');
    foldGrad.addColorStop(1.00, 'rgba(84, 108, 60, 0.26)');
    f3dCtx.fillStyle = foldGrad;
    f3dCtx.fillRect(0, 0, 256, 256);

    // Fine natural chlorophyll cell dappling
    for (let i = 0; i < 180; i++) {
      f3dCtx.fillStyle = lRng() > 0.45 ? 'rgba(250, 255, 212, 0.08)' : 'rgba(72, 96, 48, 0.09)';
      f3dCtx.beginPath();
      f3dCtx.ellipse(16 + lRng() * 224, 16 + lRng() * 224, 3 + lRng() * 9, 2 + lRng() * 6, lRng() * 3.14, 0, Math.PI * 2);
      f3dCtx.fill();
    }

    // 7 pairs of crisp curved embossed lateral veins reaching into the marginal teeth
    f3dCtx.lineCap = 'round';
    for (let v = 1; v <= 7; v++) {
      const vt = v / 8.2;
      const vy = 244 - vt * 232;
      const rise = 34 + (1 - vt) * 22;
      const span = Math.sin(Math.pow(vt, 0.72) * Math.PI) * 108;
      for (const side of [-1, 1]) {
        f3dCtx.strokeStyle = 'rgba(70, 92, 44, 0.36)';
        f3dCtx.lineWidth = Math.max(1.2, (1 - vt * 0.5) * 3.0);
        f3dCtx.beginPath();
        f3dCtx.moveTo(128, vy + 2);
        f3dCtx.quadraticCurveTo(128 + side * span * 0.56, vy - rise * 0.35 + 2, 128 + side * span, vy - rise + 2);
        f3dCtx.stroke();

        f3dCtx.strokeStyle = 'rgba(244, 254, 198, 0.54)';
        f3dCtx.lineWidth = Math.max(0.9, (1 - vt * 0.5) * 2.0);
        f3dCtx.beginPath();
        f3dCtx.moveTo(128, vy);
        f3dCtx.quadraticCurveTo(128 + side * span * 0.56, vy - rise * 0.35, 128 + side * span, vy - rise);
        f3dCtx.stroke();
      }
    }
    // Tapered central midrib
    f3dCtx.strokeStyle = 'rgba(248, 255, 208, 0.70)';
    f3dCtx.lineWidth = 3.2;
    f3dCtx.beginPath();
    f3dCtx.moveTo(128, 248);
    f3dCtx.lineTo(128, 16);
    f3dCtx.stroke();
    f3dCtx.restore();

    // --- B) TOP-RIGHT (x 256..512, y 0..256 => UV u 0.5..1.0, v 0.5..1.0): Smooth Curved Ribbed Woodland Hosta Leaf ---
    f3dCtx.save();
    f3dCtx.beginPath();
    f3dCtx.moveTo(384, 248);
    // Smooth cordate heart-ovate silhouette (zero jagged corners!)
    f3dCtx.bezierCurveTo(324, 246, 266, 198, 268, 134);
    f3dCtx.bezierCurveTo(270, 72, 326, 28, 384, 8);
    f3dCtx.bezierCurveTo(442, 28, 498, 72, 500, 134);
    f3dCtx.bezierCurveTo(502, 198, 444, 246, 384, 248);
    f3dCtx.closePath();

    const hGrad = f3dCtx.createLinearGradient(384, 248, 384, 8);
    hGrad.addColorStop(0.00, rgb(p.hosta[0]));
    hGrad.addColorStop(0.45, rgb(p.hosta[1]));
    hGrad.addColorStop(0.88, rgb(p.hosta[2]));
    hGrad.addColorStop(1.00, rgb(p.hosta[3]));
    f3dCtx.fillStyle = hGrad;
    f3dCtx.fill();
    f3dCtx.clip();

    // 9 bold curved parallel pleated woodland hosta ribs (deep furrow + subtle satin highlight!)
    for (let r = -4; r <= 4; r++) {
      const frac = r / 4;
      const midX = 384 + frac * 112;
      f3dCtx.strokeStyle = 'rgba(42, 68, 28, 0.56)';
      f3dCtx.lineWidth = r === 0 ? 5.5 : 4.2;
      f3dCtx.beginPath();
      f3dCtx.moveTo(384 + frac * 10, 248);
      f3dCtx.bezierCurveTo(midX, 174, midX, 82, 384 + frac * 8, 8);
      f3dCtx.stroke();

      f3dCtx.strokeStyle = 'rgba(218, 240, 164, 0.44)';
      f3dCtx.lineWidth = r === 0 ? 2.6 : 1.8;
      f3dCtx.beginPath();
      f3dCtx.moveTo(384 + frac * 10 + 3, 248);
      f3dCtx.bezierCurveTo(midX + 3, 174, midX + 3, 82, 384 + frac * 8 + 2, 8);
      f3dCtx.stroke();
    }
    f3dCtx.restore();

    // --- C) BOTTOM-LEFT (x 0..256, y 256..512 => UV u 0..0.5, v 0..0.5): Feathered Individual Bipinnate Fern Pinna ---
    // Pinna base at y=504 (v=0.015), tip at y=264 (v=0.485)
    f3dCtx.save();
    f3dCtx.strokeStyle = 'rgb(118, 152, 68)';
    f3dCtx.lineWidth = 4.5;
    f3dCtx.lineCap = 'round';
    f3dCtx.beginPath();
    f3dCtx.moveTo(128, 506);
    f3dCtx.lineTo(128, 268);
    f3dCtx.stroke();

    // 11 pairs of lush rounded overlapping sub-pinnules along this single fern pinna!
    const subPairs = 11;
    for (let k = 0; k < subPairs; k++) {
      const u = (k + 0.3) / subPairs;
      const y = 500 - u * 228;
      const env = Math.sin(Math.pow(u, 0.65) * Math.PI * 0.96) * (1 - u * 0.22);
      const subLen = 22 + env * 86;
      const subW = Math.max(8, 11 + env * 12);
      const sh = 0.76 + u * 0.28;
      for (const side of [-1, 1]) {
        const ang = side * (1.28 - u * 0.34);
        f3dCtx.save();
        f3dCtx.translate(128, y + (side === 1 ? -4 : 0));
        f3dCtx.rotate(ang - Math.PI * 0.5);
        const sg = f3dCtx.createLinearGradient(0, 0, subLen, 0);
        sg.addColorStop(0.0, `rgb(${Math.round(p.pinna[0][0] * sh)},${Math.round(p.pinna[0][1] * sh)},${Math.round(p.pinna[0][2] * sh)})`);
        sg.addColorStop(1.0, `rgb(${Math.round(p.pinna[1][0] * sh)},${Math.round(p.pinna[1][1] * sh)},${Math.round(p.pinna[1][2] * sh)})`);
        f3dCtx.fillStyle = sg;
        f3dCtx.beginPath();
        f3dCtx.moveTo(-2, -subW * 0.55);
        f3dCtx.quadraticCurveTo(subLen * 0.62, -subW * 0.95, subLen, 0);
        f3dCtx.quadraticCurveTo(subLen * 0.62, subW * 0.95, -2, subW * 0.55);
        f3dCtx.closePath();
        f3dCtx.fill();
        f3dCtx.restore();
      }
    }
    f3dCtx.restore();

    // --- D) BOTTOM-RIGHT (x 256..512, y 256..512 => UV u 0.5..1.0, v 0.0..0.5): Solid Opaque Woody Shrub Bark ---
    f3dCtx.fillStyle = rgb(p.twig);
    f3dCtx.fillRect(256, 256, 256, 256);
    for (let i = 0; i < 120; i++) {
      const bx = 256 + lRng() * 256;
      const shade = 78 + Math.round(lRng() * 88);
      f3dCtx.strokeStyle = `rgba(${shade},${Math.round(shade * 0.78)},${Math.round(shade * 0.58)},0.48)`;
      f3dCtx.lineWidth = 1.2 + lRng() * 2.4;
      f3dCtx.beginPath();
      f3dCtx.moveTo(bx, 256);
      f3dCtx.lineTo(bx + (lRng() - 0.5) * 10, 512);
      f3dCtx.stroke();
    }
    for (let i = 0; i < 65; i++) {
      f3dCtx.fillStyle = 'rgba(210, 192, 164, 0.45)';
      f3dCtx.fillRect(258 + lRng() * 246, 258 + lRng() * 250, 5 + lRng() * 7, 1.5);
    }

    bleedTransparentRGB(f3dC, 5);
  }
  return { map: packCanvasRaw(f3dC, { srgb: true, clamp: true }) };
}

/** 10. Soft Wispy Smoke Puff Sprite */
export function drawSmokePuff({ smoke }: SmokePuffLook): TextureMaps {
  const [smC, smCtx] = makeCanvas(128, 128);
  {
    const img = smCtx.createImageData(128, 128);
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        const dx = (x - 64) / 56;
        const dy = (y - 64) / 56;
        const r2 = dx * dx + dy * dy;
        const falloff = Math.max(0, 1 - r2);
        const wisp = fbm2D(x * 0.08 + 2, y * 0.08 + 5, 4, 1313);
        const a = Math.pow(falloff, 1.35) * (0.55 + 0.72 * wisp);
        const i = (y * 128 + x) * 4;
        img.data[i] = smoke[0];
        img.data[i + 1] = smoke[1];
        img.data[i + 2] = smoke[2];
        img.data[i + 3] = Math.max(0, Math.min(255, a * 255));
      }
    }
    smCtx.putImageData(img, 0, 0);
  }
  return { map: packCanvasRaw(smC, { srgb: true, clamp: true }) };
}


