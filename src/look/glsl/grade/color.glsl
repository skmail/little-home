      // 4b & 5. Golden Hero Spotlight Pool, Physical Bloom/Halation & Vivid Print Color Grade (ALL 3 SCENES!)
      if (dioramaMask > 0.001) {
        // A) Cloud-Break Golden Hero Sunlight Pool (creates an instant cinematic Point of Attention!)
        //    Warm sunlit brilliance on the hero centerpiece; richer cool-emerald cloud shade framing the outer edges.
        //    In First-Person mode (uDofScale < 0.5), shifts smoothly to a subtle center-weighted optical focus pool!
        float heroDist = length((worldPos.xz - uHeroFocus.xy) / max(uHeroFocus.z, 1.0));
        float worldPool = 1.0 - smoothstep(0.58, 1.48, heroDist);
        float fpCenterPool = 1.0 - smoothstep(0.22, 0.88, radDist);
        float poolWeight = mix(0.28, 1.0, uDofScale) * uHeroFocus.w * (1.0 - uNight * 0.65);
        float poolFactor = mix(fpCenterPool, worldPool, uDofScale);
        // Subtle physically believable studio/cloud-break light falloff (natural focal hierarchy, zero fake spotlight!)
        vec3 poolGain = mix(vec3(0.83, 0.85, 0.90), vec3(1.09, 1.07, 1.04), poolFactor);
        col *= mix(vec3(1.0), poolGain, poolWeight * gradeMask);

        // B) Subtle Physical Optical Bloom & Film Halation (strictly on true HDR speculars & glowing windows!)
        vec3 dofWide = 0.5 * (
          texture2D(tDof, clamp(vUv + vec2(uTexelSize.x * 5.5, uTexelSize.y * 3.5), vec2(0.001), vec2(0.999))).rgb +
          texture2D(tDof, clamp(vUv - vec2(uTexelSize.x * 5.5, uTexelSize.y * 3.5), vec2(0.001), vec2(0.999))).rgb
        );
        vec3 tightHi = max(dofC.rgb - vec3(mix(0.92, 0.50, uNight)), vec3(0.0));
        vec3 wideHi  = max(dofWide  - vec3(mix(0.88, 0.46, uNight)), vec3(0.0));
        vec3 giHi    = max(gi       - vec3(mix(0.82, 0.38, uNight)), vec3(0.0));
        vec3 veil = (tightHi * 0.056 + wideHi * 0.046 + giHi * 0.036) * mix(0.75, 1.45, uNight);
        float hiPeak = max(wideHi.r, max(wideHi.g, wideHi.b));
        vec3 halation = vec3(1.0, 0.52, 0.24) * (hiPeak * 0.044) * mix(0.65, 1.35, uNight);
        col += (veil + halation) * dioramaMask;

        // C) Natural Photographic Film Split-Tone + Clean Shadow Anchor (Kodak 2383 / Portra realism!)
        float lum = dot(col, lumaW);
        float shadowW = 1.0 - smoothstep(0.02, 0.24, lum);
        float highW = smoothstep(0.30, 1.12, lum);
        vec3 splitTone = mix(vec3(1.0), vec3(0.89, 0.94, 1.07), shadowW * 0.62);
        splitTone *= mix(vec3(1.0), vec3(1.03, 1.01, 0.97), highW * 0.45);
        vec3 graded = col * splitTone;
        float toe = mix(0.84, 1.07, smoothstep(0.025, 0.44, lum));
        graded *= toe;

        // D) Crisp Natural Micro-Contrast Clarity (tactile stonework, foliage & miniature depth)
        float localAvgLum = max(dot(gi, lumaW), 0.02);
        float microRel = clamp((lum - localAvgLum) / (localAvgLum + 0.16), -0.32, 0.32);
        graded *= 1.0 + microRel * 0.11 * (1.0 - dofMix * 0.75);

        // E) Restrained Photographic Print Color Separation (true-to-life natural hues, ZERO cartoon neon!)
        float greenDom = clamp((graded.g - max(graded.r * 0.94, graded.b)) * 2.2, 0.0, 1.0);
        float leafSun = smoothstep(0.08, 0.44, lum);
        vec3 folGrade = mix(vec3(0.92, 1.01, 1.03), vec3(0.98, 1.01, 0.95), leafSun);
        graded *= mix(vec3(1.0), folGrade, greenDom * 0.26);

        float warmDom = clamp((graded.r - graded.b) * 1.8, 0.0, 1.0) * (1.0 - greenDom * 0.75);
        graded *= mix(vec3(1.0), vec3(1.035, 0.995, 0.96), warmDom * 0.26);

        float cyanDom = clamp((min(graded.g, graded.b) - graded.r) * 2.0, 0.0, 1.0);
        graded *= mix(vec3(1.0), vec3(0.94, 1.02, 1.05), cyanDom * 0.24);

        // Single restrained photographic film vibrance (lifts muted midtones naturally while protecting realistic hues)
        float gLum = dot(graded, lumaW);
        float cMax = max(graded.r, max(graded.g, graded.b));
        float cMin = min(graded.r, min(graded.g, graded.b));
        float sat = (cMax - cMin) / max(cMax, 1e-4);
        float vibBoost = (1.0 - smoothstep(0.16, 0.74, sat)) * smoothstep(0.03, 0.22, gLum) * 0.15;
        graded = max(mix(vec3(gLum), graded, 1.0 + vibBoost), vec3(0.0));

        col = mix(col, graded, gradeMask * (1.0 - uNight * 0.72));
      }

