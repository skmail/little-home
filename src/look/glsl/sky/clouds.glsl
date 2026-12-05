      // Cumulus on a curved layer above the table: the projection divides by (elevation + bend), so
      // clouds near the horizon flatten a little, not into streaks. Soft edges; lit where the cloud
      // thins toward the sun and toward its top (up the screen), grey where it is thick; the thin rim
      // takes the sky's colour. They fade out low down, where the layer would squeeze finer than a
      // pixel. The big shapes drift slower than the detail, so they change slowly as they go.
      // uCloudShape: cover, softness, scale, fade-in elevation.
      // Derivatives outside the branch: inside it a 2x2 pixel quad may split.
      vec2 plane = dir.xz / (max(dir.y, 0.0) + 0.25) * uCloudShape.z;
      float fp = length(fwidth(plane));
      float cloudFade = smoothstep(0.0, uCloudShape.w, dir.y);
      vec3 sky = col;
      float hide = 0.0;
      if (cloudFade > 0.0) {
        vec2 flow = uCloudDrift * uTime * uCloudShape.z;
        vec2 p = plane + flow;
        float shape = skyFbm(p, fp);
        float puffs = skyPuffs(p, fp);
        float d = skyCloud(shape, puffs, uCloudShape.x);
        // The light comes from the large shape only (smooth, so no grey spots inside a cloud): lit
        // where it thins one step toward the sun and the zenith (the layer's origin), grey where it
        // is deep; thin parts and the puffs' tops a little brighter.
        vec2 toLight = normalize(uLightDir.xz + vec2(1e-4)) * 0.14 - normalize(plane + vec2(1e-4)) * 0.1;
        float shapeLight = skyFbm(p + toLight, fp);
        float edgeSoft = uCloudShape.y + fp * 0.5;
        float cover = smoothstep(0.0, edgeSoft, d);
        float thick = smoothstep(0.0, 0.1, shape - uCloudShape.x);
        float lit = clamp(0.5 + (shape - shapeLight) * 6.0 - thick * 0.38 + (1.0 - d) * 0.15 + (puffs - 0.45) * 0.6, 0.1, 1.0);
        vec3 cloud = mix(uCloudShade, uCloudLit, lit);
        cloud = mix(sky, cloud, 0.5 + 0.5 * thick);
        hide = cover * cloudFade * uCloudOpacity;
        col = mix(col, cloud, hide);
      }
      // The disc goes behind the clouds.
      col += uSunColor * uSun.w * disc * (1.0 - hide);
