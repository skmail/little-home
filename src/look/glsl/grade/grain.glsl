      // 8. Post-Tonemap Silver-Halide Film Grain + Sub-LSB Triangular Anti-Banding Dither
      float g1 = filmGrainHash(gl_FragCoord.xy + vec2(fract(uTime * 1.37) * 97.3, fract(uTime * 0.83) * 61.7));
      float g2 = filmGrainHash(gl_FragCoord.xy * 0.73 - vec2(fract(uTime * 1.11) * 43.1, fract(uTime * 1.63) * 89.2));
      float triNoise = g1 + g2 - 1.0;
      if (uLiveOptics > 0.5) {
        float sLum = dot(srgb, lumaW);
        float grainEnv = (1.0 - smoothstep(0.55, 0.96, sLum)) * smoothstep(0.02, 0.16, sLum);
        float grainAmt = mix(0.008, 0.015, uNight) * (0.65 + 0.35 * dioramaMask);
        srgb += triNoise * grainAmt * grainEnv;
      }
      srgb = clamp(srgb + triNoise * (0.55 / 255.0), 0.0, 1.0);

      gl_FragColor = vec4(srgb, 1.0);
