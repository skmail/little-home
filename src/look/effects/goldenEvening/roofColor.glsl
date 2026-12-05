// After the default roof albedo (surface.roof `color` slot): the emerald eaves pulled toward olive,
// green loses its blue and some of its lead over red.
float roofGreen = clamp((roofTint.g - max(roofTint.r, roofTint.b)) * 3.0, 0.0, 1.0);
diffuseColor.rgb *= mix(vec3(1.0), vec3(1.08, 0.9, 0.7), roofGreen);
