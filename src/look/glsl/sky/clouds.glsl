      // Cumulus above, on a curved layer: the projection divides by (elevation + bend), so clouds
      // near the horizon flatten a little, not into streaks. Seen from below: lit where the large
      // shape thins toward the sun and the zenith, a grey base where it is deep; the thin rim takes
      // the sky's colour. They thin out into the horizon haze, where the layer would squeeze finer
      // than a pixel. uCloudShape: cover, softness, scale, fade-in elevation.
      // Derivatives outside the branch: inside it a 2x2 pixel quad may split.
      vec2 plane = dir.xz / (max(dir.y, 0.0) + 0.25) * uCloudShape.z;
      float fp = length(fwidth(plane));
      float cloudFade = smoothstep(0.0, uCloudShape.w, dir.y);
      vec2 sunWay = normalize(uLightDir.xz + vec2(1e-4));
      vec3 sky = col;
      if (cloudFade > 0.0) {
        vec2 p = plane + uCloudDrift * uTime * uCloudShape.z;
        vec4 c = skyLayer(p, fp, uCloudShape.x, sunWay * 0.14 - normalize(plane + vec2(1e-4)) * 0.1);
        float cover = smoothstep(0.0, uCloudShape.y + fp * 0.5, c.x);
        float lit = smoothstep(0.0, 0.95, 0.55 + c.y * 12.0 - c.z * 0.45 + (1.0 - c.x) * 0.15 + c.w * 1.2);
        vec3 cloud = mix(uCloudShade, uCloudLit, lit);
        cloud = mix(sky, cloud, 0.5 + 0.5 * c.z);
        hide = cover * cloudFade * uCloudOpacity;
        col = mix(col, cloud, hide);
      }
      // The disc goes behind the clouds.
      col += uSunColor * uSun.w * disc * (1.0 - hide);
