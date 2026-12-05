      // 7. Subtle Natural 35mm Optical Vignette (clean studio backdrop, natural lens edge falloff)
      float vigStrength = max(uVignette, 0.13);
      col *= clamp(1.0 - dot(d, d) * vigStrength * 2.1, 0.74, 1.0);

      // 7. Custom Dual-Stock Cinema Tonemapper (Deep-Toe Filmic Day <-> AgX Vision3 Night) + Exact sRGB OETF!
      vec3 srgb = customFilmicCinemaToSRGB(col, uNight, dioramaMask);

