      // A few loose cumulus round the plate, each a real volume (src/scene/sky.ts places them in
      // uNearClouds: centre, horizontal radius; they orbit the plate slowly). The ray marches only
      // through each cloud's bounds, so from any side a cloud has a silhouette, a sunlit top and
      // a shaded flat base, and it moves against the sea as the camera moves. The clouds are
      // composited front to back. uNear: lobe frequency (per radius), reach (distance where they
      // are lost in the haze), density, lobe boil speed.
      {
        // Squash: the height of a cloud as a share of its radius. Bound: how far lobes reach past the core.
        const float squash = 0.6;
        const float bound = 1.4;
        vec3 nearAcc = vec3(0.0);
        float nearT = 1.0;
        // Hits, sorted by entry distance (insertion sort; one or two per pixel at most).
        float hitIn[NEAR_MAX];
        int order[NEAR_MAX];
        int hits = 0;
        for (int i = 0; i < NEAR_MAX; i++) {
          vec4 cl = uNearClouds[i];
          if (cl.w <= 0.0) continue;
          vec3 sc = vec3(cl.w, cl.w * squash, cl.w) * bound;
          vec3 o = (cameraPosition - cl.xyz) / sc;
          vec3 d = dir / sc;
          float a = dot(d, d);
          float b = dot(o, d);
          float c = dot(o, o) - 1.0;
          float disc = b * b - a * c;
          if (disc <= 0.0) continue;
          float tIn = (-b - sqrt(disc)) / a;
          float tOut = (-b + sqrt(disc)) / a;
          if (tOut <= 0.0) continue;
          int j = hits;
          while (j > 0 && hitIn[j - 1] > tIn) {
            hitIn[j] = hitIn[j - 1];
            order[j] = order[j - 1];
            j--;
          }
          hitIn[j] = tIn;
          order[j] = i;
          hits++;
        }
        vec3 toSun = normalize(uLightDir);
        vec3 shadeCol = mix(uCloudShade, uHorizon, 0.25);
        for (int h = 0; h < NEAR_MAX; h++) {
          if (h >= hits || nearT < 0.02) break;
          vec4 cl = uNearClouds[order[h]];
          float R = cl.w;
          vec3 sc = vec3(R, R * squash, R) * bound;
          vec3 o = (cameraPosition - cl.xyz) / sc;
          vec3 d = dir / sc;
          float a = dot(d, d);
          float b = dot(o, d);
          float disc = sqrt(max(b * b - a * (dot(o, o) - 1.0), 0.0));
          float t0 = max((-b - disc) / a, 0.0);
          float t1 = (-b + disc) / a;
          // Seed: each cloud its own lobes; the lobes boil slowly (calm, a period of many seconds).
          vec3 seed = vec3(float(order[h]) * 7.31, uTime * uNear.w, float(order[h]) * 3.17);
          // The lost-in-haze share at this cloud's distance: it fades into the sky behind it.
          float haze = smoothstep(uNear.y * 0.35, uNear.y, t0);
          const int STEPS = 18;
          float dt = (t1 - t0) / float(STEPS);
          vec3 acc = vec3(0.0);
          float T = 1.0;
          for (int s = 0; s < STEPS; s++) {
            float t = t0 + (float(s) + 0.5) * dt;
            vec3 u = (cameraPosition + dir * t - cl.xyz) / R;
            // One pixel at this distance, in lobe units: finer octaves are dropped, never aliased.
            float fp = pixelAngle * t / R * uNear.x;
            float dens = nearCloud(u, squash, uNear.x, seed, fp);
            if (dens <= 0.0) continue;
            // Light: two taps toward the sun (the large form and its biggest lobes), so the lobes
            // shade each other and the far side falls into shade.
            float toward = nearCloud(u + toSun * 0.2, squash, uNear.x, seed, 0.3)
                         + nearCloud(u + toSun * 0.55, squash, uNear.x, seed, 0.3);
            float sunlit = exp(-toward * 2.2);
            // Height in the cloud: the flat base is cool and dark, the crown takes the sky's light.
            float up = clamp(u.y / squash * 0.7 + 0.5, 0.0, 1.0);
            vec3 c = mix(shadeCol * 0.82, mix(shadeCol, uCloudLit, 0.3), up);
            c = mix(c, uCloudLit * 1.05, sunlit);
            float k = 1.0 - exp(-dens * uNear.z * dt / R);
            acc += T * k * c;
            T *= 1.0 - k;
          }
          // Into the haze with distance: the colour goes to the sky behind it, and so does the cover.
          float cover = (1.0 - T) * (1.0 - haze);
          vec3 cloudCol = acc / max(1.0 - T, 1e-4);
          cloudCol = mix(cloudCol, col, haze * 0.6);
          nearAcc += nearT * cover * cloudCol;
          nearT *= 1.0 - cover;
        }
        col = nearAcc + nearT * col;
        hide = max(hide, 1.0 - nearT);
      }
