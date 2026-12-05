      // 7. Granite: a firmer vignette and a cool shift in the shadows before the tonemap.
      col *= clamp(1.0 - dot(d, d) * 0.42, 0.68, 1.0);
      float graniteLum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(col, col * vec3(0.94, 0.99, 1.07), uGraniteCool * (1.0 - smoothstep(0.05, 0.6, graniteLum)));

      // 7. Custom Dual-Stock Cinema Tonemapper (unchanged)
      vec3 srgb = customFilmicCinemaToSRGB(col, uNight, dioramaMask);
