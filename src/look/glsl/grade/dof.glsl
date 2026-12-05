      // 4. Silky Cinema Hexagonal DoF Composite + CoC-Coupled Radial Lateral Chromatic Aberration (outer bokeh only!)
      vec2 d = vUv - 0.5;
      float radDist = length(d);
      float caShift = smoothstep(0.18, 0.72, radDist) * smoothstep(0.0, 0.018, abs(pixelCoc)) * 0.0042 * max(uLiveOptics, uModernLook * 0.65);
      vec2 caOff = d * caShift;
      vec4 dofC = texture2D(tDof, vUv);
      vec3 dofRgb = dofC.rgb;
      if (caShift > 1e-5) {
        dofRgb.r = texture2D(tDof, clamp(vUv + caOff, vec2(0.001), vec2(0.999))).r;
        dofRgb.b = texture2D(tDof, clamp(vUv - caOff, vec2(0.001), vec2(0.999))).b;
      }
      float farRamp = smoothstep(uTexelSize.y * 0.40, uTexelSize.y * 5.80, max(0.0, pixelCoc));
      float farMix = farRamp * farRamp * (3.0 - 2.0 * farRamp);
      // dofC.a = how much the blurred foreground covers this pixel
      float dofMix = clamp(farMix + dofC.a - farMix * dofC.a, 0.0, 1.0) * uDofScale;
      col = mix(col, dofRgb, dofMix);
      // Soften post-DoF grade weight gently on heavily far-blurred silhouettes so zero tonal step appears against sky!
      float gradeMask = dioramaMask * (1.0 - farMix * 0.48 * uDofScale);

