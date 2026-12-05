        // Sun-view backlit chlorophyll subsurface translucency + soft wrap scatter through thin leaves, ferns & petals!
        if (uFoliageSSS > 0.001) {
          float sunLum = dot(reflectedLight.directDiffuse, vec3(0.30, 0.58, 0.12));
          vec3 sssTint = diffuseColor.rgb * vec3(1.22, 1.38, 0.44);
          float sssTerm = 0.22 + 0.58 * smoothstep(0.02, 0.45, sunLum);
          #if NUM_DIR_LIGHTS > 0
            vec3 sunDirV = directionalLights[0].direction;
            float backView = pow(clamp(dot(geometryViewDir, -sunDirV), 0.0, 1.0), 2.8);
            float wrapBack = clamp((-dot(geometryNormal, sunDirV) + 0.45) / 1.45, 0.0, 1.0);
            float rimScatter = pow(1.0 - abs(dot(geometryNormal, geometryViewDir)), 2.2) * 0.32;
            vec3 sunLightTint = directionalLights[0].color * 0.28;
            reflectedLight.directDiffuse += sssTint * (sssTerm + (backView * 0.95 + wrapBack * 0.35 + rimScatter) * sunLightTint) * uFoliageSSS;
            // Subtle tactile waxy botanical cuticle highlight + soft grazing leaf sheen so 3D curved blades feel alive!
            vec3 halfV = normalize(sunDirV + geometryViewDir);
            float cuticleGlint = pow(clamp(dot(geometryNormal, halfV), 0.0, 1.0), 18.0) * 0.16;
            float fresnelSheen = pow(1.0 - clamp(abs(dot(geometryNormal, geometryViewDir)), 0.0, 1.0), 3.2) * 0.11;
            reflectedLight.directSpecular += directionalLights[0].color * (cuticleGlint + fresnelSheen) * uFoliageSSS * 0.85;
          #else
            reflectedLight.directDiffuse += sssTint * sssTerm * uFoliageSSS;
          #endif
        }
