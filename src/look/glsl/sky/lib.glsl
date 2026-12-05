    // Noise for the clouds (hash: Dave Hoskins' "hash without sine", no diagonal bias). Every octave
    // fades to its mean once it is finer than a pixel (fp: the pixel's footprint in p's units), so a
    // pattern that would alias is never drawn.
    float skyHash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }
    vec2 skyHash2(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.xx + p3.yz) * p3.zy);
    }
    vec3 skyHash3(vec3 p) {
      p = fract(p * vec3(0.1031, 0.1030, 0.0973));
      p += dot(p, p.yxz + 33.33);
      return fract((p.xxy + p.yxx) * p.zyx);
    }
    float skyNoise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      return mix(mix(skyHash(i), skyHash(i + vec2(1.0, 0.0)), u.x),
                 mix(skyHash(i + vec2(0.0, 1.0)), skyHash(i + vec2(1.0, 1.0)), u.x), u.y);
    }
    float skyKeep(float fp) {
      return 1.0 - smoothstep(0.25, 0.6, fp);
    }
    // Large soft shapes: where the clouds are (early-outs once finer than a pixel).
    float skyFbm(vec2 p, float fp) {
      const mat2 turn = mat2(0.8, 0.6, -0.6, 0.8);
      float sum = 0.0;
      float amp = 0.5;
      for (int i = 0; i < 4; i++) {
        float keep = skyKeep(fp);
        if (keep <= 0.0) {
          sum += amp * 0.5 * (2.0 - pow(0.5, float(3 - i)));
          break;
        }
        sum += amp * mix(0.5, skyNoise(p), keep);
        p = turn * p * 2.03 + vec2(17.1, 9.3);
        fp *= 2.03;
        amp *= 0.5;
      }
      return sum / 0.9375;
    }
    // Fast 2-octave fbm for broad directional shadows (half the ALU of skyFbm).
    float skyFbm2(vec2 p, float fp) {
      const mat2 turn = mat2(0.8, 0.6, -0.6, 0.8);
      float k0 = skyKeep(fp);
      float a = k0 > 0.0 ? mix(0.5, skyNoise(p), k0) : 0.5;
      float k1 = skyKeep(fp * 2.03);
      float b = k1 > 0.0 ? mix(0.5, skyNoise(turn * p * 2.03 + vec2(17.1, 9.3)), k1) : 0.5;
      return (a * 0.5 + b * 0.25) / 0.75;
    }
    // Fast smooth cumulus billow: 4 hashes, zero exp/sqrt/log/abs (smooth Hermite, no creases).
    float skyBillow(vec2 p) {
      float n = skyNoise(p);
      return n * n * (3.0 - 2.0 * n);
    }
    float skyPuffs(vec2 p, float fp) {
      float ka = skyKeep(fp * 2.0);
      float a = ka > 0.0 ? mix(0.5, skyBillow(p * 2.0), ka) : 0.5;
      float kb = skyKeep(fp * 4.3);
      float b = kb > 0.0 ? mix(0.5, skyBillow(p * 4.3 + 3.1), kb) : 0.5;
      return a * 0.65 + b * 0.35;
    }
    // The sea's cloud tops as a smooth, broad height field: rolling banks with soft billow domes.
    float seaHeight(vec2 p, float fp) {
      float base = skyFbm(p, fp);
      float kp = skyKeep(fp * 1.65);
      float puff = kp > 0.0 ? mix(0.5, skyBillow(p * 1.65), kp) : 0.5;
      return base * 0.78 + puff * 0.22;
    }

    // Smooth union for combining cumulus puff domes without harsh creases.
    float skySmin(float a, float b, float k) {
      float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
      return mix(b, a, h) - k * h * (1.0 - h);
    }

    // 3D value noise for the loose clouds (hash13: Dave Hoskins' "hash without sine").
    float skyHash13(vec3 p) {
      p = fract(p * 0.1031);
      p += dot(p, p.zyx + 31.32);
      return fract((p.x + p.y) * p.z);
    }
    float skyNoise3(vec3 p) {
      vec3 i = floor(p);
      vec3 f = fract(p);
      vec3 u = f * f * (3.0 - 2.0 * f);
      float a = mix(mix(skyHash13(i), skyHash13(i + vec3(1, 0, 0)), u.x),
                    mix(skyHash13(i + vec3(0, 1, 0)), skyHash13(i + vec3(1, 1, 0)), u.x), u.y);
      float b = mix(mix(skyHash13(i + vec3(0, 0, 1)), skyHash13(i + vec3(1, 0, 1)), u.x),
                    mix(skyHash13(i + vec3(0, 1, 1)), skyHash13(i + vec3(1, 1, 1)), u.x), u.y);
      return mix(a, b, u.z);
    }
    // Tight contact + soft outer drop-shadow directly touching the bottom of the floating plate
    // (radius 10 at y = 0). Darkest right at the plate rim, feathering smoothly outward.
    float plateShadow(vec3 wp, vec3 toSun) {
      if (wp.y >= 0.2) return 0.0;
      float depth = 0.2 - wp.y;
      float r = length(wp.xz + toSun.xz * (depth * 0.12));
      float contact = 1.0 - smoothstep(9.6, 11.5 + depth * 0.25, r);
      float halo = (1.0 - smoothstep(9.0, 14.0 + depth * 0.4, r)) * 0.52;
      return clamp(max(contact, halo) * exp(-depth * 0.04), 0.0, 1.0);
    }

    // Pure analytical 5-dome cumulus SDF in pre-rotated cloud space q (zero noise, zero trig).
    // Used directly for directional light taps and as the hull for early-rejecting 3D noise.
    float nearBase(vec3 q) {
      float d = length(q - vec3(0.0, 0.18, 0.0)) - 0.56;
      d = skySmin(d, length(q - vec3(0.46, -0.04, 0.14)) - 0.44, 0.24);
      d = skySmin(d, length(q - vec3(-0.44, -0.02, -0.10)) - 0.46, 0.24);
      d = skySmin(d, length(q - vec3(0.12, -0.06, -0.42)) - 0.40, 0.24);
      d = skySmin(d, length(q - vec3(-0.14, -0.08, 0.40)) - 0.38, 0.24);
      return min(-d, (q.y + 0.38) * 1.65);
    }
    // Full density at u (and pre-rotated q): analytical hull + 2-octave band-limited 3D billow.
    float nearCloud(vec3 u, vec3 q, float freq, vec3 seed, float fp) {
      float shape = nearBase(q);
      if (shape <= -0.22) return 0.0;
      vec3 p = u * freq + seed;
      float k0 = skyKeep(fp);
      if (k0 > 0.0) {
        shape += 0.19 * k0 * (skyNoise3(p) - 0.5) * 2.0;
        float k1 = skyKeep(fp * 2.05);
        if (k1 > 0.0) shape += 0.09 * k1 * (skyNoise3(p * 2.05 + vec3(5.2, 1.3, 7.7)) - 0.5) * 2.0;
      }
      float edge = 0.17 + clamp(fp * 0.18, 0.0, 0.18);
      return smoothstep(0.0, edge, shape);
    }
