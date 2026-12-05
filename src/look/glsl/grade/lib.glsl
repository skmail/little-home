    vec3 unrealMultiBounceAO(float ao, vec3 albedo) {
      vec3 a =  2.0404 * albedo - 0.3324;
      vec3 b = -4.7951 * albedo + 0.6417;
      vec3 c =  2.7552 * albedo + 0.6903;
      return max(vec3(ao), ((ao * a + b) * ao + c) * ao);
    }

    float filmGrainHash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    // Depth-aware 4-tap bilateral upsample of quarter-res volumetric pass -> razor-clean foreground silhouettes!
    vec4 sampleVolBilateral(vec2 uv, float normZ) {
      vec2 h = uVolTexel * 0.5;
      vec4 s0 = texture2D(tVolumetric, clamp(uv + vec2(-h.x, -h.y), vec2(0.001), vec2(0.999)));
      vec4 s1 = texture2D(tVolumetric, clamp(uv + vec2( h.x, -h.y), vec2(0.001), vec2(0.999)));
      vec4 s2 = texture2D(tVolumetric, clamp(uv + vec2(-h.x,  h.y), vec2(0.001), vec2(0.999)));
      vec4 s3 = texture2D(tVolumetric, clamp(uv + vec2( h.x,  h.y), vec2(0.001), vec2(0.999)));
      float w0 = exp(-abs(s0.g - normZ) * 320.0) + 1e-4;
      float w1 = exp(-abs(s1.g - normZ) * 320.0) + 1e-4;
      float w2 = exp(-abs(s2.g - normZ) * 320.0) + 1e-4;
      float w3 = exp(-abs(s3.g - normZ) * 320.0) + 1e-4;
      return (s0 * w0 + s1 * w1 + s2 * w2 + s3 * w3) / (w0 + w1 + w2 + w3);
    }

    // Procedural sliding clear water droplet beads on the camera lens (sparse, edge-biased, never clutters center!)
    vec3 wetLensDroplets(vec2 uv, float aspect, float t, float wetAmt) {
      vec2 accOff = vec2(0.0);
      float accSpec = 0.0;
      float edgeBias = smoothstep(0.12, 0.56, length(uv - 0.5)) * 0.78 + 0.22;
      for (int layer = 0; layer < 2; layer++) {
        float fl = float(layer);
        vec2 scale = (layer == 0) ? vec2(5.4 * aspect, 3.2) : vec2(9.2 * aspect, 5.4);
        vec2 gv = uv * scale;
        float colId = floor(gv.x);
        float hCol = filmGrainHash(vec2(colId + fl * 37.1, 13.7 + fl * 19.3));
        // Slow organic gravity slide down the lens glass
        float slide = t * (0.09 + 0.12 * hCol) + hCol * 17.0;
        gv.y += slide;
        vec2 cellId = floor(gv);
        vec2 cellUv = fract(gv) - 0.5;
        float h = filmGrainHash(cellId + vec2(fl * 71.3, 19.1));
        float h2 = filmGrainHash(cellId * 1.37 + vec2(5.9, fl * 41.7));
        // Sparse organic beads (~24% occupancy, denser toward lens edges)
        float present = smoothstep(0.72 - wetAmt * 0.16 * edgeBias, 0.88, h);
        if (present > 0.01) {
          vec2 center = vec2((h2 - 0.5) * 0.46, (fract(h * 11.3) - 0.5) * 0.40);
          vec2 delta = (cellUv - center) * vec2(1.0, 1.32); // gentle teardrop stretch
          float r = length(delta);
          float rad = (0.09 + 0.11 * fract(h2 * 7.3)) * (0.65 + 0.35 * wetAmt);
          float bead = smoothstep(rad, rad * 0.28, r) * present * edgeBias;
          if (bead > 0.005) {
            // Spherical lens refraction toward droplet center + subtle glossy catchlight
            accOff -= delta * bead * (layer == 0 ? 0.026 : 0.015);
            float rim = smoothstep(rad * 0.96, rad * 0.58, r) * smoothstep(rad * 0.22, rad * 0.68, r);
            float glint = exp(-dot(delta - vec2(-rad * 0.26, rad * 0.28), delta - vec2(-rad * 0.26, rad * 0.28)) / max(rad * rad * 0.16, 1e-4));
            accSpec = max(accSpec, (rim * 0.22 + glint * 0.62) * bead);
          }
        }
      }
      return vec3(accOff * wetAmt, accSpec * wetAmt);
    }
