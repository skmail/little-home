      // Horizon to zenith. Below the horizon (under the table's far edge) the horizon colour holds.
      float up = clamp(dir.y, 0.0, 1.0);
      col = mix(uHorizon, uZenith, pow(up, uGradient));
