// A graduated amber filter falling from the top right of the frame, over the graded image.
uniform sampler2D tDiffuse;
uniform float uAmberFilter;
varying vec2 vUv;

void main() {
  vec3 c = texture2D( tDiffuse, vUv ).rgb;
  float g = smoothstep( 0.35, 1.25, vUv.x * 0.45 + vUv.y * 0.85 );
  gl_FragColor = vec4( mix( c, c * vec3( 1.0, 0.88, 0.7 ), g * uAmberFilter ), 1.0 );
}
