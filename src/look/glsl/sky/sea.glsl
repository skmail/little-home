      // Below the plate. Far down, a sea of clouds seen from above (an endless curved layer, like the
      // one above): sunlit tops, soft cool valleys, a few gaps onto the land far below, all of it
      // going into the horizon haze with distance. Drifts with the clouds above. The loose clouds
      // nearer are their own stage (glsl.sky.near). uSea: cover, softness, scale, fade-in depth
      // (sine below the horizon).
      vec2 seaPlane = dir.xz / (max(-dir.y, 0.0) + 0.25) * uSea.z;
      float seaFp = length(fwidth(seaPlane));
      if (dir.y < 0.0) {
        float down = -dir.y;
        float seaFade = smoothstep(0.0, uSea.w, down);
        // Far off, the air between is thick: the colours go to the haze, and the gaps close up,
        // because a grazing view sees the clouds' sides, not down through the holes.
        float far = 1.0 - smoothstep(0.02, 0.5, down);
        vec2 sp = seaPlane + uCloudDrift * uTime * uSea.z;
        // The tops are a height field (the large shape plus the puffs): its slope against the sun
        // lights the faces turned to it and shades the far ones, and the low parts sit in shade.
        float seaCov = uSea.x - 0.16 * far;
        float e = max(0.06, seaFp);
        float h0 = seaHeight(sp, seaFp);
        float hx = seaHeight(sp + vec2(e, 0.0), seaFp);
        float hz = seaHeight(sp + vec2(0.0, e), seaFp);
        vec3 seaN = normalize(vec3(-(hx - h0) / e, 0.35, -(hz - h0) / e));
        float seaSun = clamp(dot(seaN, normalize(uLightDir)) * 0.6 + 0.4, 0.0, 1.0);
        float seaCover = smoothstep(seaCov, seaCov + uSea.y + seaFp * 0.5, h0);
        float seaLow = smoothstep(seaCov, seaCov + 0.22, h0);
        vec3 seaShade = mix(uCloudShade, uHorizon, 0.2);
        vec3 seaCloud = mix(seaShade, uCloudLit, seaSun * (0.45 + 0.55 * seaLow));
        // The gaps: land far below, seen through haze. Pale near the horizon, a soft blue straight down.
        vec3 seaGap = mix(uHorizon, uNadir, 0.55 * smoothstep(0.1, 0.9, down));
        vec3 seaCol = mix(seaGap, seaCloud, seaCover);
        seaCol = mix(seaCol, uHorizon, far * 0.55);
        col = mix(col, seaCol, seaFade);
        hide = max(hide, seaCover * seaFade);
      }
