      // Below the plate. Far down, a sea of clouds seen from above (an endless curved layer, like the
      // one above): sunlit tops, soft grey valleys, gaps onto the deep air, thinning into the horizon
      // haze. Nearer, a few loose clouds on a real plane under the plate (uNear.x below it): the ray
      // from the camera meets them, so they shift against the sea as the camera orbits. Both drift
      // with the clouds above. uSea: cover, softness, scale, fade-in depth (sine below the horizon).
      // uNear: plane height, cover, scale, reach (distance where they have thinned out).
      vec2 seaPlane = dir.xz / (max(-dir.y, 0.0) + 0.25) * uSea.z;
      float seaFp = length(fwidth(seaPlane));
      float nearT = (uNear.x - cameraPosition.y) / min(dir.y, -1e-4);
      vec2 nearPlane = (cameraPosition.xz + dir.xz * nearT) * uNear.z;
      float nearFp = length(fwidth(nearPlane));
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
        // The loose clouds, only where the ray meets their plane in front of the camera, fading
        // with distance (finer than a pixel there) and right in front of the lens.
        float nearFade = smoothstep(uNear.w, uNear.w * 0.4, nearT) * smoothstep(1.0, 4.0, nearT) * step(0.0, nearT);
        if (nearFade > 0.0) {
          vec2 np = nearPlane + uNearDrift * uTime * uNear.z;
          vec4 n = skyLayer(np, nearFp, uNear.y, sunWay * 0.14);
          float nearCover = smoothstep(0.0, uSea.y + nearFp * 0.5, n.x) * nearFade;
          float nearLit = smoothstep(0.05, 0.95, 0.5 + n.y * 15.0 + n.w * 1.5);
          col = mix(col, mix(sky, mix(mix(uCloudShade, uNadir, 0.45), uCloudLit, nearLit), 0.5 + 0.5 * n.z), nearCover);
          hide = max(hide, nearCover);
        }
      }
