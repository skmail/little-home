    // The sky sphere round the plate (src/scene/sky.ts). Linear HDR out, like every scene surface: the grade tonemaps it.
    uniform vec3 uZenith;
    uniform vec3 uHorizon;
    uniform vec3 uNadir;
    uniform float uGradient;
    uniform vec3 uLightDir;
    uniform vec3 uSunColor;
    uniform vec4 uSun;
    uniform vec4 uCloudShape;
    uniform vec2 uCloudDrift;
    uniform vec3 uCloudLit;
    uniform vec3 uCloudShade;
    uniform float uCloudOpacity;
    uniform vec4 uSea;
    // The loose clouds: xyz centre, w horizontal radius (0 = none). NEAR_MAX matches src/scene/sky.ts.
    #define NEAR_MAX 12
    uniform vec4 uNearClouds[NEAR_MAX];
    uniform vec4 uNear;
    uniform float uTime;
    uniform vec4 uStars;
    uniform float uStarSize;
    uniform vec3 uStarColor;
    uniform vec4 uMoon;
    uniform vec3 uMoonColor;
    varying vec3 vRay;

    #include "glsl.sky.lib"

    void main() {
      vec3 dir = normalize(vRay);
      // One pixel's angular size: sets the softest edge an edge may have, so nothing shimmers.
      float pixelAngle = length(fwidth(dir));
      vec3 col;
      // How much cloud covers this pixel (any layer): the sun, moon and stars go behind it.
      float hide = 0.0;
      #include "glsl.sky.gradient"
      #include "glsl.sky.sun"
      #include "glsl.sky.clouds"
      #include "glsl.sky.sea"
      #include "glsl.sky.near"
      #include "glsl.sky.night"
      gl_FragColor = vec4(col, 1.0);
    }
