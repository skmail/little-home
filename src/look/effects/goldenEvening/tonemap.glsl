      // Evening balance before the tonemap: highlights take the low sun's amber, shadows the cool
      // violet of the open sky. By day only (uNight fades it), on the diorama only.
      float eveLum = dot( col, vec3( 0.2126, 0.7152, 0.0722 ) );
      float eveShadow = 1.0 - smoothstep( 0.02, 0.30, eveLum );
      float eveHigh = smoothstep( 0.25, 1.20, eveLum );
      vec3 eveBalance = mix( vec3( 1.0 ), vec3( 0.90, 0.92, 1.08 ), eveShadow * uGoldenShadow )
        * mix( vec3( 1.0 ), vec3( 1.06, 0.97, 0.84 ), eveHigh * uGoldenHigh );
      col *= mix( vec3( 1.0 ), eveBalance, dioramaMask * ( 1.0 - uNight ) );

      // 7. Subtle Natural 35mm Optical Vignette (clean studio backdrop, natural lens edge falloff)
      float vigStrength = max(uVignette, 0.13);
      col *= clamp(1.0 - dot(d, d) * vigStrength * 2.1, 0.74, 1.0);

      // 7. Custom Dual-Stock Cinema Tonemapper (Deep-Toe Filmic Day <-> AgX Vision3 Night) + Exact sRGB OETF!
      vec3 srgb = customFilmicCinemaToSRGB(col, uNight, dioramaMask);
