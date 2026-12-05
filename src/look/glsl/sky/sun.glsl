      // The sun: a broad warming of the gradient toward it in its own colour (no ring, no halo), and a
      // small disc whose edge fades over half its radius (never narrower than a pixel).
      // uSun: warmth, spread, disc radius (radians), disc brightness.
      float toSun = dot(dir, uLightDir);
      col += uSunColor * uSun.x * pow(max(toSun, 0.0), uSun.y) * col;
      float sunAngle = sqrt(max(2.0 * (1.0 - toSun), 0.0));
      float discEdge = max(uSun.z * 0.5, pixelAngle);
      float disc = 1.0 - smoothstep(uSun.z - discEdge, uSun.z + discEdge * 0.5, sunAngle);
