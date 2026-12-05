    uniform sampler2D tDiffuse;
    uniform sampler2D tDof;
    uniform sampler2D tUnrealAO;
    uniform sampler2D tUnrealGI;
    uniform sampler2D tVolumetric;
    uniform vec2 uVolTexel;
    uniform vec3 uCamPos;
    uniform vec3 uCamFwd;
    uniform vec3 uCamRight;
    uniform vec3 uCamUp;
    uniform float uTanHalfFov;
    uniform float uAspect;
    uniform vec3 uSunDir;
    uniform float uExposure;
    uniform float uVignette;
    uniform float uLiveOptics;
    uniform float uModernLook;
    uniform vec4 uHeroFocus;
    uniform float uDofScale;
    uniform float uTime;
    uniform float uNight;
    uniform vec4 uWaterOptics;
    uniform vec2 uTexelSize;
    varying vec2 vUv;
    #include "glsl.lensCoc"
    #include "glsl.grade.globals"

    // Unreal Engine Jimenez/Lumen colored multi-bounce AO (keeps deep shadows rich & saturated, never muddy grey!)
    #include "glsl.grade.lib"
    #include "glsl.grade.tonemapCurve"

    void main() {
      #include "glsl.grade.setup"
      #include "glsl.grade.ao"
      #include "glsl.grade.atmosphere"
      #include "glsl.grade.dof"
      #include "glsl.grade.color"
      #include "glsl.grade.exposure"
      #include "glsl.grade.water"
      #include "glsl.grade.tonemap"
      #include "glsl.grade.grain"
    }
