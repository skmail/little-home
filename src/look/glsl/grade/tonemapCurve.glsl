
    // =========================================================================
    // CUSTOM AGX-SPECTRAL + KODAK 2383 DUAL-STOCK CINEMA TONEMAPPER (Zero OutputPass -> Locked 60 FPS!)
    //   - AgX Spectral Inset/Outset: rotates bright primaries along real photochemical film dye paths
    //     (warm lanterns/brass -> creamy apricot-ivory instead of neon yellow; foliage -> lush sunlit olive-gold!)
    //   - Human Rod-Vision Purkinje Shift at Night: dim moonlit shadows drift naturally toward cool silver-blue
    //     while warm tungsten cab windows & signal lanterns pop with intimate contrast!
    // =========================================================================
    const mat3 AGX_INSET = mat3(
      vec3(0.842479, 0.078434, 0.079224),
      vec3(0.042328, 0.878469, 0.079166),
      vec3(0.042376, 0.078434, 0.879143)
    );
    const mat3 AGX_OUTSET = mat3(
      vec3( 1.196879, -0.098021, -0.099029),
      vec3(-0.052897,  1.151903, -0.098961),
      vec3(-0.052972, -0.098043,  1.151074)
    );
    const mat3 CINEMA_IN = mat3(
      vec3(0.59719, 0.07600, 0.02840),
      vec3(0.35458, 0.90834, 0.13383),
      vec3(0.04823, 0.01566, 0.83777)
    );
    const mat3 CINEMA_OUT = mat3(
      vec3( 1.60475, -0.10208, -0.00327),
      vec3(-0.53108,  1.10813, -0.07276),
      vec3(-0.07367, -0.00605,  1.07602)
    );

    vec3 customFilmicCinemaToSRGB(vec3 linearCol, float nightAmt, float dioramaMask) {
      float expScale = mix(1.0, 1.08, nightAmt);
      vec3 c = max(linearCol, vec3(0.0)) * (uExposure * expScale / 0.6);

      // Mesopic Purkinje Rod-Vision Shift (strictly in dim night shadows -> luminous silver-blue moonlight vs warm tungsten!)
      if (nightAmt > 0.02 && dioramaMask > 0.01) {
        float nLum = dot(c, vec3(0.2126, 0.7152, 0.0722));
        // Protect warm glowing lanterns/cab windows (high R/B ratio & brighter luminance) from Purkinje cooling
        float warmEmit = smoothstep(0.18, 0.55, c.r - c.b * 0.85) * smoothstep(0.12, 0.45, nLum);
        float rodMask = (1.0 - smoothstep(0.03, 0.36, nLum)) * (1.0 - warmEmit) * nightAmt * dioramaMask;
        float rodLum = dot(c, vec3(0.08, 0.54, 0.38)); // human scotopic rod sensitivity peaks in blue-green!
        vec3 purkinjeCol = mix(c, vec3(rodLum) * vec3(0.76, 0.92, 1.22), 0.44);
        c = mix(c, purkinjeCol, rodMask);
      }

      // True photochemical AgX Spectral Inset/Outset (realistic film dye rolloff, ZERO cartoon neon!)
      float peak = max(c.r, max(c.g, c.b));
      float insetMix = mix(0.24, 0.66, smoothstep(0.50, 2.2, peak)) * dioramaMask;
      vec3 cInset = AGX_INSET * c;
      c = mix(c, cInset, insetMix);

      // Deep-toe cinema RRT+ODT S-curve (photographic shadow anchor in Day, luminous midnight latitude at Night!)
      c = CINEMA_IN * c;
      vec3 a = c * (c + 0.0245786) - 0.000090537;
      vec3 b = c * (0.983729 * c + 0.4329510) + 0.238081;
      vec3 lin = clamp(CINEMA_OUT * (a / b), 0.0, 1.0);

      // Clean AgX Outset restores authentic film print chroma in midtones while keeping highlights silky & natural
      float outsetMix = insetMix * (1.0 - smoothstep(0.60, 0.98, max(lin.r, max(lin.g, lin.b))) * 0.58);
      lin = clamp(mix(lin, AGX_OUTSET * lin, outsetMix * 0.90), 0.0, 1.0);

      // Subtle Kodak Portra photographic chroma & clean shadow contrast (strictly realistic, zero artificial tint!)
      if (dioramaMask > 0.005) {
        float linLum = dot(lin, vec3(0.2126, 0.7152, 0.0722));
        float satGain = mix(1.06, 1.08, nightAmt);
        vec3 satLin = max(mix(vec3(linLum), lin, satGain), vec3(0.0));
        vec3 punchLin = mix(satLin, satLin * satLin * (3.0 - 2.0 * satLin), mix(0.06, 0.04, nightAmt));
        lin = clamp(mix(lin, punchLin, dioramaMask), 0.0, 1.0);
      }

      // Subtle Vision3 500T shadow/midtone latitude lift ONLY at Night (keeps Day 100% rich deep-toe!)
      if (nightAmt > 0.01) {
        vec3 nightLin = pow(max(lin, vec3(1e-5)), mix(vec3(0.95), vec3(0.94, 0.93, 0.89), dioramaMask));
        lin = mix(lin, nightLin, nightAmt);
      }

      // Exact IEC 61966-2-1 Linear-to-sRGB OETF
      vec3 lo = lin * 12.92;
      vec3 hi = 1.055 * pow(lin, vec3(1.0 / 2.4)) - 0.055;
      return mix(lo, hi, step(vec3(0.0031308), lin));
    }
