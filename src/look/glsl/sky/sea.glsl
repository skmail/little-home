      // Below the plate: a calm, sweeping sea of clouds seen from high above. Uses a single
      // seaHeight sample plus one cheap 2-octave directional sun tap (instead of 3 full finite-diff
      // height taps) so the entire lower hemisphere runs in minimal fragment ALU.
      vec2 seaPlane = dir.xz / (max(-dir.y, 0.0) + 0.28) * uSea.z;
      float seaFp = length(fwidth(seaPlane));
      if (dir.y < 0.0) {
        float down = -dir.y;
        float seaFade = smoothstep(0.0, uSea.w, down);
        float far = 1.0 - smoothstep(0.02, 0.48, down);
        vec2 sp = seaPlane + uCloudDrift * uTime * uSea.z;
        float seaCov = uSea.x - 0.12 * far;
        float base0 = skyFbm(sp, seaFp);
        float kp = skyKeep(seaFp * 1.65);
        float puff0 = kp > 0.0 ? mix(0.5, skyBillow(sp * 1.65), kp) : 0.5;
        float h0 = base0 * 0.78 + puff0 * 0.22;
        float seaCover = smoothstep(seaCov, seaCov + uSea.y + seaFp * 0.5, h0);
        vec3 seaGap = mix(uHorizon, uNadir, 0.58 * smoothstep(0.06, 0.85, down));
        vec3 seaCol = seaGap;
        if (seaCover > 0.001) {
          float e = max(0.16, seaFp * 1.4);
          // Compare matching broad fbm fields so directional slope has zero puff-mismatch rings.
          float baseSun = skyFbm2(sp + sunWay * e, seaFp);
          float seaSun = clamp(0.50 + (base0 - baseSun) / e * 1.15, 0.0, 1.0);
          float seaCrest = smoothstep(seaCov, seaCov + 0.24, h0);
          vec3 seaShade = mix(uCloudShade, uHorizon, 0.22);
          vec3 seaCloud = mix(seaShade, uCloudLit, smoothstep(0.12, 0.94, seaSun * (0.38 + 0.62 * seaCrest)));
          seaCol = mix(seaGap, seaCloud, seaCover);
        }
        seaCol = mix(seaCol, uHorizon, far * 0.55);
        // Dark contact + soft drop-shadow touching the bottom of the plate (y = -0.15).
        if (cameraPosition.y > -0.15 && down > 0.01) {
          float tSea = (-0.15 - cameraPosition.y) / dir.y;
          vec3 seaWp = cameraPosition + dir * tSea;
          float pShad = plateShadow(seaWp, normalize(uLightDir));
          vec3 shadowTint = vec3(0.010, 0.011, 0.014);
          seaCol = mix(seaCol, shadowTint, pShad * 0.92);
        }
        col = mix(col, seaCol, seaFade);
        hide = max(hide, seaCover * seaFade);
      }
