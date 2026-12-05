      // Cumulus above, on a curved layer: clear-sky pixels early-out after 1 fbm, avoiding puff and
      // shadow work. Lit clouds use 2-octave directional shadow taps toward the sun + silver-lining.
      // Derivatives outside the branch: inside it a 2x2 pixel quad may split.
      vec2 plane = dir.xz / (max(dir.y, 0.0) + 0.28) * uCloudShape.z;
      float fp = length(fwidth(plane));
      float cloudFade = smoothstep(0.0, uCloudShape.w, dir.y);
      vec2 sunWay = normalize(uLightDir.xz + vec2(1e-4));
      vec3 sky = col;
      if (cloudFade > 0.0) {
        vec2 p = plane + uCloudDrift * uTime * uCloudShape.z;
        float shape = skyFbm(p, fp);
        // Clear blue sky early-out: skip puffs and shadow taps where no cloud can reach.
        if (shape > uCloudShape.x - 0.16) {
          float puffs = skyPuffs(p, fp);
          float raw = shape - uCloudShape.x + (puffs - 0.5) * 0.24;
          float cover = smoothstep(0.0, uCloudShape.y + fp * 0.45, raw);
          if (cover > 0.001) {
            // Two cheap 2-octave taps toward the sun for directional self-shadowing.
            float s1 = max(skyFbm2(p + sunWay * 0.09, fp) - uCloudShape.x + 0.06, 0.0);
            float s2 = max(skyFbm2(p + sunWay * 0.24, fp) - uCloudShape.x + 0.06, 0.0);
            float shadow = (s1 * 0.6 + s2 * 0.4) * 3.8;
            float direct = exp(-shadow * 2.4);
            float crown = smoothstep(-0.22, 0.22, puffs - 0.5);
            float core = smoothstep(0.0, 0.24, raw);
            float lit = clamp(direct * (0.55 + 0.45 * crown) - core * 0.18 + (1.0 - core) * 0.12, 0.0, 1.0);
            float sunAlign = pow(max(dot(dir, normalize(uLightDir)), 0.0), 6.0);
            float silver = sunAlign * (1.0 - core * 0.75) * 0.28;
            vec3 cloud = mix(uCloudShade, uCloudLit, smoothstep(0.05, 0.95, lit));
            cloud += uSunColor * silver * 0.25;
            float distHaze = 1.0 - smoothstep(0.06, 0.38, dir.y);
            cloud = mix(cloud, uHorizon, distHaze * 0.45);
            cloud = mix(sky, cloud, 0.45 + 0.55 * cover);
            hide = cover * cloudFade * uCloudOpacity;
            col = mix(col, cloud, hide);
          }
        }
      }
      // The disc goes behind the clouds.
      col += uSunColor * uSun.w * disc * (1.0 - hide);
