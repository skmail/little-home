      // Night: soft stars and the moon, over the dimmed gradient and behind the clouds (`hide`).
      // Stars sit one per cell of a grid on the view ray, at most a quarter cell off centre, so no star
      // crosses a cell wall. A star is never drawn smaller than a pixel: when the pixel is wider, the
      // star widens and dims by the same area, so a faint one fades out instead of flickering as the
      // camera turns. No twinkle. uStars: cells per radian, share of cells with a star, brightness,
      // visibility (0 by day).
      if (uStars.w > 0.0) {
        vec3 g = dir * uStars.x;
        vec3 cell = floor(g);
        vec3 h = skyHash3(cell);
        vec3 place = skyHash3(cell + 71.3);
        if (h.x < uStars.y) {
          vec3 star = cell + 0.5 + (place - 0.5) * 0.5;
          float dist = length(g - star) / uStars.x;
          float size = uStarSize * mix(0.6, 1.4, h.y);
          float r = max(size, pixelAngle * 0.7);
          float energy = (size * size) / (r * r);
          float bright = uStars.z * (0.12 + pow(h.z, 5.0) * 0.88);
          float starsUp = smoothstep(0.03, 0.3, dir.y);
          col += uStarColor * bright * energy * exp(-(dist * dist) / (r * r)) * starsUp * uStars.w * (1.0 - hide);
        }
      }
      // The moon (the key light's direction at night): a soft-limbed disc with darker seas, and a
      // broad lift of the sky around it (no ring). uMoon: radius (radians), brightness, sky lift, visibility.
      if (uMoon.w > 0.0) {
        float toMoon = dot(dir, uLightDir);
        col += uMoonColor * uMoon.z * pow(max(toMoon, 0.0), 6.0) * uMoon.w;
        float moonAngle = sqrt(max(2.0 * (1.0 - toMoon), 0.0));
        float limb = max(uMoon.x * 0.12, pixelAngle);
        float moonDisc = 1.0 - smoothstep(uMoon.x - limb, uMoon.x + limb, moonAngle);
        if (moonDisc > 0.0) {
          vec3 side = normalize(cross(uLightDir, vec3(0.0, 1.0, 0.0)) + vec3(1e-4));
          vec3 rise = cross(side, uLightDir);
          vec2 face = vec2(dot(dir, side), dot(dir, rise)) / uMoon.x;
          float seas = smoothstep(0.45, 0.7, skyNoise(face * 1.6 + 4.2) * 0.65 + skyNoise(face * 3.4 + 1.7) * 0.35);
          col = mix(col, uMoonColor * uMoon.y * (1.0 - seas * 0.28), moonDisc * uMoon.w * (1.0 - hide));
        }
      }
