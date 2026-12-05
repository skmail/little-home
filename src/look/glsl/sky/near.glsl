      // A few loose sculpted cumulus round and below the plate (uNearClouds, packed from index 0).
      // Per-cloud trig & sun-vector rotation are hoisted outside the raymarch loop, light taps use
      // only the pure analytical 5-dome SDF (zero 3D noise), and 3D noise is skipped outside the hull.
      {
        const float squash = 0.58;
        const float bound = 1.35;
        vec3 nearAcc = vec3(0.0);
        float nearT = 1.0;
        float hitIn[NEAR_MAX];
        int order[NEAR_MAX];
        int hits = 0;
        for (int i = 0; i < NEAR_MAX; i++) {
          vec4 cl = uNearClouds[i];
          if (cl.w <= 0.0) break;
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
        if (hits > 0) {
          vec3 toSun = normalize(uLightDir);
          float sunForward = pow(max(dot(dir, toSun), 0.0), 5.0);
          vec3 baseShade = mix(uCloudShade, uHorizon, 0.22);
          for (int h = 0; h < NEAR_MAX; h++) {
            if (h >= hits || nearT < 0.03) break;
            int idx = order[h];
            vec4 cl = uNearClouds[idx];
            float R = cl.w;
            vec3 sc = vec3(R, R * squash, R) * bound;
            vec3 o = (cameraPosition - cl.xyz) / sc;
            vec3 d = dir / sc;
            float a = dot(d, d);
            float b = dot(o, d);
            float disc = sqrt(max(b * b - a * (dot(o, o) - 1.0), 0.0));
            float t0 = max((-b - disc) / a, 0.0);
            float t1 = (-b + disc) / a;
            // Hoist per-cloud rotation & sun vector out of the march loop.
            vec3 seed = vec3(float(idx) * 7.31, uTime * uNear.w, float(idx) * 3.17);
            float a0 = fract(seed.x * 0.137) * 6.28318;
            float ca = cos(a0), sa = sin(a0);
            vec2 rx = vec2(ca, sa);
            vec2 rz = vec2(-sa, ca);
            vec3 qSun = vec3(dot(toSun.xz, rx), toSun.y / squash, dot(toSun.xz, rz));
            float haze = smoothstep(uNear.y * 0.30, uNear.y, t0);
            const int STEPS = 10;
            float dt = (t1 - t0) / float(STEPS);
            vec3 acc = vec3(0.0);
            float T = 1.0;
            for (int s = 0; s < STEPS; s++) {
              float t = t0 + (float(s) + 0.5) * dt;
              vec3 wp = cameraPosition + dir * t;
              vec3 u = (wp - cl.xyz) / R;
              vec3 q = vec3(dot(u.xz, rx), u.y / squash, dot(u.xz, rz));
              float fp = pixelAngle * t / R * uNear.x;
              float dens = nearCloud(u, q, uNear.x, seed, fp);
              if (dens <= 0.001) continue;
              // Pure analytical SDF light taps (zero 3D noise) + plate shadow overhead.
              float l1 = smoothstep(0.0, 0.22, nearBase(q + qSun * 0.22));
              float l2 = smoothstep(0.0, 0.26, nearBase(q + qSun * 0.52));
              float pShad = plateShadow(wp, toSun);
              float sunlit = exp(-(l1 * 0.70 + l2 * 0.60) * 2.5) * (1.0 - pShad * 0.75);
              float up = clamp(q.y * 0.65 + 0.48, 0.0, 1.0);
              vec3 amb = mix(baseShade * 0.84, mix(baseShade, uCloudLit, 0.35), up) * (1.0 - pShad * 0.22);
              vec3 c = mix(amb, uCloudLit, sunlit);
              c += uSunColor * (sunForward * sunlit * 0.12);
              float k = 1.0 - exp(-dens * uNear.z * dt / R);
              acc += T * k * c;
              T *= 1.0 - k;
              if (T < 0.03) break;
            }
            float alpha = 1.0 - T;
            float cover = alpha * (1.0 - haze * 0.85);
            vec3 cloudCol = acc / max(alpha, 1e-4);
            cloudCol = mix(cloudCol, mix(col, uHorizon, 0.4), haze * 0.65);
            nearAcc += nearT * cover * cloudCol;
            nearT *= 1.0 - cover;
          }
          col = nearAcc + nearT * col;
          hide = max(hide, 1.0 - nearT);
        }
      }
