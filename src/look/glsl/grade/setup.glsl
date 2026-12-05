      const vec3 lumaW = vec3(0.299, 0.587, 0.114);
      vec3 rgbM = texture2D(tDiffuse, vUv).rgb;
      vec3 col = rgbM;

      // Reconstruct viewZ & plate mask FIRST so ~35-40% empty flat studio backdrop pixels skip
      // ALL 4 diagonal FXAA/CAS texture reads + GTAO + SSGI + atmospheric fog cleanly!
      float viewZ = lensViewZ(vUv);
      float pixelCoc = lensCocZ(viewZ);
      vec2 ndc = vUv * 2.0 - 1.0;
      vec3 viewRay = normalize(uCamFwd + uCamRight * (ndc.x * uTanHalfFov * uAspect) + uCamUp * (ndc.y * uTanHalfFov));
      vec3 worldPos = uCamPos + viewRay * (viewZ / max(dot(viewRay, uCamFwd), 1e-4));
      float rXZ = length(worldPos.xz);
      float dioramaMask = (1.0 - smoothstep(8.55, 9.25, rXZ)) * (1.0 - smoothstep(uCamFar * 0.85, uCamFar * 0.95, viewZ));
      float contactMask = (1.0 - smoothstep(8.75, 9.85, rXZ)) * (1.0 - smoothstep(uCamFar * 0.85, uCamFar * 0.95, viewZ));

      // Lightweight directional + sub-pixel FXAA + zero-fetch FidelityFX CAS (covers entire island + porcelain plate rim; skips empty studio backdrop!)
      if (rXZ < 12.2 && viewZ < uCamFar * 0.95) {
        vec3 rgbNW = texture2D(tDiffuse, vUv + vec2(-uTexelSize.x, -uTexelSize.y)).rgb;
        vec3 rgbNE = texture2D(tDiffuse, vUv + vec2( uTexelSize.x, -uTexelSize.y)).rgb;
        vec3 rgbSW = texture2D(tDiffuse, vUv + vec2(-uTexelSize.x,  uTexelSize.y)).rgb;
        vec3 rgbSE = texture2D(tDiffuse, vUv + vec2( uTexelSize.x,  uTexelSize.y)).rgb;
        float lumaM  = dot(rgbM,  lumaW);
        float lumaNW = dot(rgbNW, lumaW);
        float lumaNE = dot(rgbNE, lumaW);
        float lumaSW = dot(rgbSW, lumaW);
        float lumaSE = dot(rgbSE, lumaW);
        float lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
        float lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
        float lumaRange = lumaMax - lumaMin;

        if (lumaRange > max(0.06, lumaMax * 0.125)) {
          vec2 dir;
          dir.x = -((lumaNW + lumaNE) - (lumaSW + lumaSE));
          dir.y =  ((lumaNW + lumaSW) - (lumaNE + lumaSE));
          float dirReduce = max((lumaNW + lumaNE + lumaSW + lumaSE) * 0.03125, 0.0078125);
          float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
          dir = clamp(dir * rcpDirMin, vec2(-4.0), vec2(4.0)) * uTexelSize;

          vec3 rgbA = 0.5 * (
            texture2D(tDiffuse, vUv + dir * (1.0 / 3.0 - 0.5)).rgb +
            texture2D(tDiffuse, vUv + dir * (2.0 / 3.0 - 0.5)).rgb
          );
          vec3 rgbB = rgbA * 0.5 + 0.25 * (
            texture2D(tDiffuse, vUv + dir * -0.5).rgb +
            texture2D(tDiffuse, vUv + dir *  0.5).rgb
          );
          float lumaB = dot(rgbB, lumaW);
          vec3 fxaaCol = (lumaB < lumaMin || lumaB > lumaMax) ? rgbA : rgbB;

          vec3 rgbAvg = 0.25 * (rgbNW + rgbNE + rgbSW + rgbSE);
          float lumaAvg = 0.25 * (lumaNW + lumaNE + lumaSW + lumaSE);
          float subpix = clamp(abs(lumaM - lumaAvg) / max(lumaRange, 1e-4), 0.0, 1.0);
          subpix = smoothstep(0.35, 1.0, subpix);
          col = mix(fxaaCol, mix(fxaaCol, rgbAvg, 0.42), subpix * 0.65);
        }

        // 0. Zero-Fetch Focus-Gated FidelityFX CAS Micro-Sharpening (reuses FXAA's 4 pre-fetched neighbors -> 0 extra taps!)
        float focusSharpMask = (1.0 - smoothstep(uTexelSize.y * 0.35, uTexelSize.y * 2.0, abs(pixelCoc))) * dioramaMask * max(uLiveOptics, uModernLook * 0.85);
        if (focusSharpMask > 0.02) {
          vec3 mn = min(col, min(min(rgbNW, rgbNE), min(rgbSW, rgbSE)));
          vec3 mx = max(col, max(max(rgbNW, rgbNE), max(rgbSW, rgbSE)));
          vec3 amp = sqrt(clamp(min(mn, max(vec3(0.0), 2.0 - mx)) / max(mx, vec3(1e-4)), 0.0, 1.0));
          vec3 wCas = amp * mix(-0.135, -0.175, uModernLook);
          vec3 casCol = clamp((col + (rgbNW + rgbNE + rgbSW + rgbSE) * wCas) / max(vec3(1.0) + 4.0 * wCas, vec3(0.25)), mn * 0.84, mx * 1.16);
          col = mix(col, casCol, focusSharpMask * mix(0.62, 0.70, uModernLook));
        }
      }

