      // 6. First-Person Underwater Optics, Curved Surface Meniscus & Wet-Lens Droplets (0 cost when dry!)
      bool waterFxActive = (uWaterOptics.w > 0.5 && uWaterOptics.y > -0.08) || (uWaterOptics.z > 0.005);
      if (waterFxActive) {
        float underMask = 0.0;
        float meniscusBand = 0.0;
        if (uWaterOptics.w > 0.5 && uWaterOptics.y > -0.08) {
          float cosRay = max(dot(viewRay, uCamFwd), 1e-4);
          // Exact world Y where this pixel's ray crosses the near lens plane (full screen height ~0.048m at near=0.04)
          float nearRayY = uCamPos.y + viewRay.y * (uCamNear / cosRay);
          float surfWave = sin(vUv.x * 10.5 + uTime * 2.6) * 0.0011 + cos(vUv.x * 21.0 - uTime * 3.4) * 0.00045;
          float subPx = (uWaterOptics.x + surfWave) - nearRayY;
          underMask = smoothstep(-0.0012, 0.0016, subPx);
          meniscusBand = exp(-pow(subPx / 0.0011, 2.0)) * smoothstep(-0.055, -0.004, uWaterOptics.y);
        }

        // A) Submerged underwater refraction, spectral Beer-Lambert turquoise depth fog & dancing caustics
        if (underMask > 0.002) {
          vec2 underWave = vec2(
            sin(vUv.y * 19.0 + uTime * 2.4 + vUv.x * 5.0),
            cos(vUv.x * 16.0 - uTime * 2.0 + vUv.y * 4.0)
          ) * 0.0028 * underMask;
          vec2 uUv = clamp(vUv + underWave, vec2(0.002), vec2(0.998));
          vec3 refrCol = texture2D(tDiffuse, uUv).rgb;
          // Subtle chromatic dispersion across the liquid wave offset
          refrCol.r = texture2D(tDiffuse, clamp(uUv + underWave * 0.45, vec2(0.002), vec2(0.998))).r;
          refrCol.b = texture2D(tDiffuse, clamp(uUv - underWave * 0.45, vec2(0.002), vec2(0.998))).b;
          // Blend refracted color smoothly with already-graded lighting
          vec3 baseU = mix(col, refrCol * 0.96, 0.55);

          // Spectral Beer-Lambert water absorption (reds vanish fast -> luminous alpine aquamarine-teal!)
          float uDepth = clamp(viewZ, 0.04, 10.0);
          vec3 waterAbsorb = exp(-uDepth * vec3(1.22, 0.44, 0.28));
          vec3 deepTurq = mix(vec3(0.035, 0.28, 0.32), vec3(0.008, 0.044, 0.092), uNight);
          float uFog = 1.0 - exp(-uDepth * 0.62);
          vec3 uCol = mix(baseU * mix(vec3(1.0), waterAbsorb, 0.72), deepTurq, uFog * 0.82);

          // Organic cellular sunlight caustic web dancing across submerged stones & riverbanks (daytime)
          if (uNight < 0.88 && viewZ < 6.5) {
            vec2 cp = worldPos.xz * 4.4;
            vec2 q1 = vec2(cp.x * 0.82 + cp.y * 0.57, -cp.x * 0.57 + cp.y * 0.82);
            vec2 q2 = vec2(cp.x * 0.38 - cp.y * 0.92,  cp.x * 0.92 + cp.y * 0.38);
            float w1 = 1.0 - abs(sin(q1.x + uTime * 1.45 + 0.7 * cos(q1.y * 1.15 - uTime * 1.1)));
            float w2 = 1.0 - abs(sin(q2.x * 1.35 - uTime * 1.25 + 0.7 * sin(q2.y * 1.2 + uTime * 1.35)));
            float caust = pow(clamp(w1 * w2, 0.0, 1.0), 2.4);
            float caustFade = exp(-uDepth * 0.65) * (1.0 - smoothstep(0.18, 0.75, viewRay.y)) * (1.0 - uNight);
            uCol += vec3(0.15, 0.36, 0.34) * caust * caustFade * 0.56;
          }

          // Subtle sunlit Snell's window overhead when gazing upward from below
          float snell = smoothstep(0.28, 0.76, viewRay.y) * (1.0 - uNight * 0.85);
          float upGlow = pow(max(viewRay.y, 0.0), 1.8) * (1.0 - uNight * 0.85);
          uCol += vec3(0.08, 0.26, 0.28) * upGlow * (0.26 + 0.32 * uFog) + vec3(0.10, 0.20, 0.22) * snell * 0.26;

          // Gentle underwater edge optical vignette
          float uVig = clamp(1.0 - dot(d, d) * 0.42, 0.72, 1.0);
          col = mix(col, uCol * uVig, underMask);
        }

        // B) Delicate glistening surface-tension meniscus ribbon right where the camera crosses waterY!
        if (meniscusBand > 0.005) {
          vec3 menCol = mix(vec3(0.42, 0.84, 0.86), vec3(0.10, 0.22, 0.36), uNight);
          col = mix(col, menCol, meniscusBand * 0.34);
        }

        // C) Emerging / splashing clear water droplets sliding slowly down the camera lens (air side only!)
        float lensWet = uWaterOptics.z * (1.0 - underMask * 0.92);
        if (lensWet > 0.01) {
          vec3 drops = wetLensDroplets(vUv, uAspect, uTime, lensWet);
          if (length(drops.xy) > 1e-4 || drops.z > 0.005) {
            vec3 dropRefr = texture2D(tDiffuse, clamp(vUv + drops.xy, vec2(0.002), vec2(0.998))).rgb;
            float dropBlend = clamp(length(drops.xy) * 45.0, 0.0, 0.85);
            col = mix(col, dropRefr * 1.04, dropBlend);
            vec3 specTint = mix(vec3(0.85, 0.96, 1.0), vec3(0.24, 0.36, 0.52), uNight);
            col += specTint * drops.z * 0.38;
          }
        }
      }

