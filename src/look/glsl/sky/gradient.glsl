      // A whole sphere, no horizon line: horizon colour at the plate's level, the zenith colour
      // straight up, the nadir colour (the deep air under the sea of clouds) straight down.
      col = dir.y >= 0.0
        ? mix(uHorizon, uZenith, pow(dir.y, uGradient))
        : mix(uHorizon, uNadir, pow(-dir.y, uGradient));
