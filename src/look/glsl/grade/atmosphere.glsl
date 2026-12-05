      // 3. Lightweight Atmospheric Depth Cue (matches LensBlurPass.prefilter identically — zero flat white washout!)
      if (dioramaMask > 0.001) {
        float depthNear = max(vFocusBand.z - 6.8, 1.0);
        float depthSpan = smoothstep(depthNear, depthNear + 18.5, viewZ);
        float heightFog = exp(-max(worldPos.y - 0.35, 0.0) * 0.65);
        float sunSide = smoothstep(-5.5, 6.5, worldPos.x * 0.55 - worldPos.z * 0.85);
        float sunAlign = pow(max(dot(viewRay, uSunDir), 0.0), 3.2);
        vec3 shadowMistCol = mix(vec3(0.14, 0.21, 0.30), vec3(0.04, 0.08, 0.17), uNight);
        vec3 sunlitMistCol = mix(vec3(0.50, 0.41, 0.30), vec3(0.10, 0.18, 0.34), uNight);
        vec3 fogCol = mix(shadowMistCol, sunlitMistCol, clamp(sunSide * 0.60 + sunAlign * 0.50, 0.0, 1.0));
        float fogAmt = depthSpan * (0.014 + 0.024 * heightFog) * dioramaMask;

        col = mix(col, fogCol, fogAmt);
        col += vec3(0.68, 0.46, 0.22) * sunAlign * depthSpan * heightFog * 0.022 * (1.0 - uNight * 0.85) * dioramaMask;

        if (uModernLook > 0.5) {
          float farDepth = smoothstep(vFocusBand.z + 2.5, vFocusBand.z + 18.0, viewZ);
          float aerialAmt = clamp(farDepth * 0.024, 0.0, 0.028) * dioramaMask;
          vec3 aerialCol = mix(
            mix(vec3(0.18, 0.28, 0.40), vec3(0.42, 0.36, 0.28), clamp(sunSide * 0.50 + sunAlign * 0.45, 0.0, 1.0)),
            vec3(0.04, 0.08, 0.18),
            uNight
          );
          col = mix(col, aerialCol, aerialAmt * mix(1.0, 0.65, uNight));
        }
      }

      // 3b. Crisp 3D Heterogeneous Atmospheric Mist (trimmed in Daylight so colors NEVER look faded or dusty!)
      vec4 volSample = (dioramaMask > 0.001)
        ? sampleVolBilateral(vUv, viewZ / uCamFar)
        : texture2D(tVolumetric, vUv);
      if (dioramaMask > 0.001 && volSample.a > 0.002) {
        float sunF = pow(max(dot(viewRay, uSunDir), 0.0), 2.8);
        float litRatio = clamp(volSample.r / max(volSample.a * 1.15 + 0.08, 0.08), 0.0, 1.0);
        vec3 coolFog = mix(vec3(0.12, 0.22, 0.36), vec3(0.032, 0.068, 0.165), uNight);
        vec3 warmFog = mix(vec3(0.54, 0.42, 0.26), vec3(0.105, 0.195, 0.385), uNight);
        vec3 hFogCol = mix(coolFog, warmFog, clamp(litRatio * 0.68 + sunF * 0.42, 0.0, 1.0));
        float fogDofGuard = 1.0 - smoothstep(0.005, 0.026, max(0.0, pixelCoc)) * 0.65 * uDofScale;
        float fpFogBoost = mix(1.05, 1.0, uDofScale);
        // Keep delicate depth separation in valley hollows WITHOUT throwing a grey veil over the hero!
        float fogAlpha = clamp(volSample.a * mix(0.32, 0.54, uNight) * fogDofGuard * fpFogBoost * dioramaMask, 0.0, mix(0.18, 0.32, uNight));
        col = mix(col, hFogCol, fogAlpha);
      }

