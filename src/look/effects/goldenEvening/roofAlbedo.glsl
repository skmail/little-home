// The default roof tint (vertex colour at part strength, so the thatch browns stay), then the
// emerald eaves pulled toward olive: green loses its blue and some of its lead over red.
float roofVColLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
vec3 roofTint = mix(vec3(roofVColLuma), diffuseColor.rgb, 0.42) * 1.48;
float roofGreen = clamp((roofTint.g - max(roofTint.r, roofTint.b)) * 3.0, 0.0, 1.0);
roofTint *= mix(vec3(1.0), vec3(1.08, 0.9, 0.7), roofGreen);
diffuseColor.rgb = roofTint * pbrAlb;
