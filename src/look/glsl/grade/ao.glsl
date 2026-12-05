      // 1. Colored Multi-Bounce GTAO + Contact Shadows + 1-Bounce SSGI (strictly gated to diorama/plate pixels -> skips ~35% studio backdrop!)
      vec3 gi = vec3(0.0);
      if (contactMask > 0.001) {
        vec3 aoSample = texture2D(tUnrealAO, vUv).rgb;
        float rawAO = aoSample.r;
        float rawCS = aoSample.b;
        // Modern ultra-real mode deepens structural overhangs, cantilevers, foliage cavities & footing contacts!
        float aoBase = mix(rawAO, pow(clamp(rawAO, 0.0, 1.0), 1.18), uModernLook);
        float aoStrength = mix(0.50, mix(0.92, 0.98, uModernLook), dioramaMask) * contactMask;
        float ao = mix(1.0, aoBase, aoStrength);
        vec3 albedoProxy = clamp(col / (col + 0.48), 0.04, 0.92);
        vec3 mbAO = unrealMultiBounceAO(ao, albedoProxy);
        vec3 cavityTint = mix(mix(vec3(0.84, 0.91, 1.08), vec3(0.76, 0.86, 1.10), uModernLook), vec3(1.0), smoothstep(0.26, 0.92, ao));

        // Strong crisp micro-shadows deepen grass tufts, ferns, stones, architectural reveals & overhangs!
        float twilightFade = smoothstep(0.03, 0.16, abs(uNight - 0.5));
        float csStrength = mix(0.62, 0.74, uModernLook) * contactMask * (1.0 - uNight * 0.25) * twilightFade;
        float contactShad = mix(1.0, rawCS, csStrength);
        vec3 contactTint = mix(mix(vec3(0.84, 0.91, 1.07), vec3(0.78, 0.88, 1.09), uModernLook), vec3(1.0), contactShad);

        // Jimenez Cavity Specular Occlusion + Chromatic Crevice Richness (kills CG ambient plastic sheen in tight crevices!)
        float cavityDepth = clamp((1.0 - ao) * 0.75 + (1.0 - contactShad) * 0.45, 0.0, 1.0) * dioramaMask;
        float specOcc = clamp(pow(0.55 + ao * 0.55, 1.8) - 0.08 + ao * 0.15, 0.42, 1.0);
        col *= mbAO * cavityTint * contactShad * contactTint * mix(1.0, specOcc, cavityDepth * 0.52);
        // Multi-bounce porous material chroma enrichment inside deep crevices (velvet moss, cedar timber, weathered stone)
        float cavLum = dot(col, lumaW);
        col = mix(vec3(cavLum), col, 1.0 + cavityDepth * 0.16 * (1.0 - uNight * 0.65));

        // 2. Shadow-Safe 1-Bounce SSGI Color Bleed
        if (dioramaMask > 0.001 || uNight > 0.01) {
          gi = texture2D(tUnrealGI, vUv).rgb;
          float shadowGuard = smoothstep(0.45, 0.92, ao) * smoothstep(0.55, 0.95, contactShad);
          float giGain = mix(mix(0.055, 0.085, uModernLook) * shadowGuard, 0.36, uNight);
          col += gi * albedoProxy * (giGain * dioramaMask + 0.04 * uNight * (contactMask - dioramaMask));
        }
      }

