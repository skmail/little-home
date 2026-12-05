// Autumn turns the leaves: green foliage moves to gold, amber and russet, a little lighter (dry
// leaves reflect more than green ones).
// The plant's own hue picks the colour (its instance tint is already in diffuseColor): yellow
// greens go gold, darker blue greens russet, so plants differ and each stays one colour.
// Bark (no translucency) and petals (not green) keep their colour. The pines stay evergreen: the
// slot has no plant kind, so they are told apart by their translucency (0.28, the only one).
float autumnLeaf = smoothstep( 0.08, 0.16, uFoliageSSS ) * ( 1.0 - step( 0.265, uFoliageSSS ) );
float autumnGreen = clamp( ( diffuseColor.g - max( diffuseColor.r, diffuseColor.b ) ) / max( diffuseColor.g, 1e-3 ) * 2.2, 0.0, 1.0 );
float autumnLum = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
float autumnPick = smoothstep( 0.25, 0.70, diffuseColor.r / max( diffuseColor.g, 1e-3 ) );
vec3 autumnHue = mix( vec3( 1.0, 0.36, 0.11 ), vec3( 1.0, 0.64, 0.16 ), autumnPick );
vec3 autumnCol = min( autumnHue * ( autumnLum * 1.2 / dot( autumnHue, vec3( 0.2126, 0.7152, 0.0722 ) ) ), vec3( 0.72 ) );
diffuseColor.rgb = mix( diffuseColor.rgb, autumnCol, autumnGreen * autumnLeaf * 0.9 );
