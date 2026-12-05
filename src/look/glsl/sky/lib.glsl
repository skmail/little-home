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
      vec3 p3 = fract(p * vec3(0.1031, 0.1030, 0.0973));
      p3 += dot(p3, p3.yxz + 33.33);
      return fract((p3.xxy + p3.yxx) * p3.zyx);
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
    // Large soft shapes: where the clouds are.
    float skyFbm(vec2 p, float fp) {
      const mat2 turn = mat2(0.8, 0.6, -0.6, 0.8);
      float sum = 0.0;
      float amp = 0.5;
      float norm = 0.0;
      for (int i = 0; i < 4; i++) {
        sum += amp * mix(0.5, skyNoise(p), skyKeep(fp));
        norm += amp;
        p = turn * p * 2.03 + vec2(17.1, 9.3);
        fp *= 2.03;
        amp *= 0.5;
      }
      return sum / norm;
    }
    // Round puffs: one minus a smoothed cellular distance (Inigo Quilez's smooth Voronoi), so the
    // lobes meet in soft valleys, not the creases (facets) of the plain nearest-cell distance.
    float skyPuff(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      float sum = 0.0;
      for (int y = -1; y <= 1; y++) {
        for (int x = -1; x <= 1; x++) {
          vec2 cell = vec2(float(x), float(y));
          vec2 o = cell + skyHash2(i + cell) * 0.8 + 0.1 - f;
          sum += exp(-6.0 * length(o));
        }
      }
      return 1.0 + log(sum) / 6.0;
    }
    float skyPuffs(vec2 p, float fp) {
      float a = mix(0.45, skyPuff(p * 2.0), skyKeep(fp * 2.0));
      float b = mix(0.45, skyPuff(p * 4.3 + 3.1), skyKeep(fp * 4.3));
      return a * 0.65 + b * 0.35;
    }
    // Cloud density 0..1 from the large shape and the puffs: the puffs carve the shape's edge, so a
    // cloud is a heap of round lobes.
    float skyCloud(float shape, float puffs, float cover) {
      return clamp((shape - cover + (puffs - 0.45) * 0.3) * 3.0, 0.0, 1.0);
    }
    // One cloud layer at p: x = density 0..1, y = how much the large shape thins one step toward the
    // light (lit side > 0), z = depth into the large shape 0..1, w = the puffs' relief.
    vec4 skyLayer(vec2 p, float fp, float cover, vec2 toLight) {
      float shape = skyFbm(p, fp);
      float puffs = skyPuffs(p, fp);
      float lightShape = skyFbm(p + toLight, fp);
      return vec4(skyCloud(shape, puffs, cover), shape - lightShape, smoothstep(0.0, 0.1, shape - cover), puffs - 0.45);
    }

    // Density only (no light taps), for marching through a slab of loose clouds.
    float skyDensity(vec2 p, float fp, float cover) {
      return skyCloud(skyFbm(p, fp), skyPuffs(p, fp), cover);
    }
