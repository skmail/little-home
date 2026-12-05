      // 5b. Custom UE5 Multi-Scale Local Exposure + First-Person Eye Adaptation + 3D Shadow-Map Volumetric Light Shafts!
      {
        vec3 volTex = volSample.rgb;

        // A) Zero-Pass Center-Weighted First-Person Eye Adaptation (Virtual Iris in Tunnels & Deep Pine Canopy!)
        //    Samples 5 L1-cached points of the already-blurred quarter-res log-luminance map (0 extra passes!).
        if (uDofScale < 0.5 && dioramaMask > 0.001) {
          float avgLog = (
            texture2D(tVolumetric, vec2(0.50, 0.50)).b * 0.32 +
            texture2D(tVolumetric, vec2(0.34, 0.40)).b * 0.17 +
            texture2D(tVolumetric, vec2(0.66, 0.40)).b * 0.17 +
            texture2D(tVolumetric, vec2(0.36, 0.62)).b * 0.17 +
            texture2D(tVolumetric, vec2(0.64, 0.62)).b * 0.17
          );
          float targetLog = mix(-1.40, -2.65, uNight);
          float irisEv = clamp((targetLog - avgLog) * 0.24, -0.14, 0.34);
          col *= mix(1.0, exp2(irisEv), dioramaMask);
        }

        // B) UE5 Local Exposure (Durand-Dorsey bilateral log-luminance base compression):
        //    Recovers deep pine/tunnel shadow detail AND sunlit brass/foam highlight richness while preserving 100% local micro-contrast!
        if (gradeMask > 0.001) {
          float logBase = volTex.b;
          float logPivot = mix(-1.45, -2.55, uNight);
          float baseScale = logBase < logPivot ? 0.78 : 0.86;
          float targetBase = logPivot + (logBase - logPivot) * baseScale;
          float localGain = clamp(exp2((targetBase - logBase) * mix(0.64, 0.50, uNight)), 0.82, 1.28);
          col *= mix(1.0, localGain, gradeMask);
        }

        // B) True 3D Shadow-Map Volumetric God Rays (Henyey-Greenstein scattering occluded by trees, trestles & moving train!)
        float shaftScatter = volTex.r;
        if (shaftScatter > 0.002) {
          float cosSun = dot(viewRay, uSunDir);
          // Dual-lobe Henyey-Greenstein: distinct forward golden crepuscular shafts + gentle valley air scatter
          float g1 = 0.72;
          float hgFwd = (1.0 - g1 * g1) / pow(max(1.0 + g1 * g1 - 2.0 * g1 * cosSun, 0.06), 1.5) * 0.22;
          float g2 = 0.14;
          float hgSoft = (1.0 - g2 * g2) / pow(max(1.0 + g2 * g2 - 2.0 * g2 * cosSun, 0.25), 1.5) * 0.22;
          float phase = mix(hgSoft * 0.72, hgFwd * 0.85 + hgSoft * 0.38, smoothstep(-0.20, 0.94, cosSun));
          float twilightVol = smoothstep(0.03, 0.16, abs(uNight - 0.5));
          vec3 shaftCol = mix(vec3(0.96, 0.74, 0.38), vec3(0.22, 0.42, 0.78), uNight);
          // Dramatic crepuscular shafts inside first-person valley; tasteful cinematic depth in wide orbit diorama!
          float fpBoost = mix(1.42, 1.0, uDofScale);
          float shaftAmt = shaftScatter * phase * mix(0.24, 0.15, uNight) * fpBoost * twilightVol * (1.0 - farMix * 0.55 * uDofScale);
          col += shaftCol * shaftAmt;
        }
      }

