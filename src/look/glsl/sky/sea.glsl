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
        float seaLit = clamp(0.55 + s.y * 6.0 + s.z * 0.25 + s.w * 0.6, 0.15, 1.0);
        vec3 seaCloud = mix(sky, mix(uCloudShade, uCloudLit, seaLit), 0.45 + 0.55 * s.z);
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
          float nearLit = clamp(0.68 + n.y * 6.0 + n.w * 0.6, 0.3, 1.0);
          col = mix(col, mix(sky, mix(uCloudShade, uCloudLit, nearLit), 0.5 + 0.5 * n.z), nearCover);
          hide = max(hide, nearCover);
        }
      }
