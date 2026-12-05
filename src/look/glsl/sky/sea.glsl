      // Below the plate. Far down, a sea of clouds seen from above (an endless curved layer, like the
      // one above): sunlit tops, soft grey valleys, gaps onto the deep air, thinning into the horizon
      // haze. Nearer, a few loose clouds on a real plane under the plate (uNear.x below it): the ray
      // from the camera meets them, so they shift against the sea as the camera orbits. Both drift
      // with the clouds above. uSea: cover, softness, scale, fade-in depth (sine below the horizon).
      // uNear: plane height, cover, scale, reach (distance where they have thinned out).
      vec2 seaPlane = dir.xz / (max(-dir.y, 0.0) + 0.25) * uSea.z;
      float seaFp = length(fwidth(seaPlane));
      if (dir.y < 0.0) {
        // From above, the side toward the sun is the lit one; deep parts stand up into the light.
        float seaFade = smoothstep(0.0, uSea.w, -dir.y);
        vec2 sp = seaPlane + uCloudDrift * uTime * uSea.z;
        vec4 s = skyLayer(sp, seaFp, uSea.x, sunWay * 0.14);
        float seaCover = smoothstep(0.0, uSea.y + seaFp * 0.5, s.x);
        // Form: the side that faces the sun is lit, the far side and the valleys fall into a cool
        // shade; the gaps open onto deep air. The contrast curve keeps the tops bright and the
        // bases clearly darker, so the layer reads as a heap, not a cream sheet.
        float seaRaw = 0.24 + s.y * 15.0 + s.w * 2.6 + s.x * 0.3;
        float seaLit = smoothstep(0.0, 1.0, seaRaw);
        vec3 seaShade = mix(uCloudShade, uNadir, 0.45);
        vec3 seaCloud = mix(seaShade, uCloudLit, seaLit);
        seaCloud = mix(mix(sky, uNadir, 0.5), seaCloud, 0.35 + 0.65 * s.z);
        float seaHide = seaCover * seaFade;
        col = mix(col, seaCloud, seaHide);
        hide = max(hide, seaHide);
        // The loose clouds are a slab (uNear.x is its floor, 2.4 thick). The ray marches through it
        // top to bottom, and a cloud is the part of the slab under its own density, so each one
        // has a height: a bright top, a shaded base, and a silhouette that shifts as the camera
        // moves (not a texture on a plane). Fades with distance and right in front of the lens.
        const float slab = 2.4;
        float topT = (uNear.x + slab - cameraPosition.y) / min(dir.y, -1e-4);
        float nearFade = smoothstep(uNear.w, uNear.w * 0.4, topT) * smoothstep(1.0, 4.0, topT) * step(0.0, topT);
        if (nearFade > 0.0) {
          vec3 acc = vec3(0.0);
          float alpha = 0.0;
          float stepT = slab / max(-dir.y, 0.15) / 5.0;
          for (int i = 0; i < 5; i++) {
            float t = topT + (float(i) + 0.5) * stepT;
            vec3 q = cameraPosition + dir * t;
            float ph = clamp((q.y - uNear.x) / slab, 0.0, 1.0);
            vec2 np = q.xz * uNear.z + uNearDrift * uTime * uNear.z;
            float d = skyDensity(np, length(fwidth(q.xz * uNear.z)), uNear.y);
            float k = smoothstep(ph - 0.05, ph + 0.3, d) * 0.6 * (1.0 - alpha);
            // Top lit by the sun, the base cool; the side toward the sun a little brighter.
            float lit = smoothstep(0.0, 0.9, ph * 0.9 + 0.25 * d);
            vec3 c = mix(mix(uCloudShade, uNadir, 0.45), uCloudLit, lit);
            acc += c * k;
            alpha += k;
          }
          float nearCover = alpha * nearFade;
          col = mix(col, acc / max(alpha, 1e-3), nearCover);
          hide = max(hide, nearCover);
        }
      }
