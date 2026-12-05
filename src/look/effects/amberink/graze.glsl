// Grazing light turns amber: the lower the light runs across a surface, the warmer it gets, as a
// low sun does. Lit areas only (the shadow is already in directLight.color).
float amberGraze = 1.0 - saturate( dot( geometryNormal, directLight.direction ) );
directLight.color *= mix( vec3( 1.0 ), vec3( 1.16, 0.93, 0.72 ), amberGraze * amberGraze );
