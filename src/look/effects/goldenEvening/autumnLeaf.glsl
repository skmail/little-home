// Autumn turn for each plant kind: the leaf keeps its own light and dark (the map and the
// per-plant vertex colours), and takes the hue of its kind's tint, by the tint's amount.
// Leaves that were darker turn deeper (rust), lighter ones brighter (gold), so a crown is not one flat colour.
float leafLuma = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
float tintLuma = max( dot( uFoliageTint.rgb, vec3( 0.2126, 0.7152, 0.0722 ) ), 1e-3 );
vec3 turned = uFoliageTint.rgb * ( leafLuma / tintLuma );
turned *= mix( vec3( 0.86, 0.78, 0.8 ), vec3( 1.04, 1.04, 0.9 ), smoothstep( 0.04, 0.3, leafLuma ) );
diffuseColor.rgb = mix( diffuseColor.rgb, min( turned, vec3( 1.0 ) ), uFoliageTint.a );
