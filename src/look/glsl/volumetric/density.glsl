float wisp = fogWisp3D(wp, uTime);
float patchBank = smoothstep(0.36, 0.86, wisp);

// Zone 1 (Highest density): Tight sculpted spray plumes hugging upper & lower waterfall plunge pools
vec3 dUpFall = (wp - vec3(2.75, 0.88, -4.55)) * vec3(0.86, 1.38, 0.86);
vec3 dLoFall = (wp - vec3(0.45, 0.72,  4.65)) * vec3(0.88, 1.42, 0.88);
float fallSpray = (exp(-dot(dUpFall, dUpFall)) + exp(-dot(dLoFall, dLoFall))) * (0.55 + 0.65 * wisp);

// Zone 2 (Medium-high density): Cool low-lying river gorge mist pooling beneath stone bridge & low trestle
float riverX = 1.65 - wp.z * 0.24;
float riverBand = exp(-pow((wp.x - riverX) * 0.64, 2.0)) * exp(-max(wp.y - 0.45, 0.0) * 1.95);
float riverFog = riverBand * (0.35 + 0.65 * patchBank);

// Zone 3 (Patchy medium density): Distinct drifting morning fog ribbons in shaded spruce pine hollow
float pineZone = smoothstep(0.3, -2.5, wp.x) * smoothstep(2.9, -0.8, wp.z);
float pineFloor = exp(-max(wp.y - 0.80, 0.0) * 1.75);
float pineMist = pineZone * pineFloor * patchBank * (0.85 + 0.55 * (1.0 - lit));

// Zone 4 (Ultra-thin clear air): Rapid altitude clearing keeps elevated train, viaduct & crag razor-clear!
float baseAir = exp(-max(wp.y - 0.65, 0.0) * 1.55) * (0.014 + 0.026 * patchBank);

// Combined heterogeneous fog density (denser in cool shade hollows, clean & crisp in sunlit high air!)
float shadeCool = 1.0 + (1.0 - lit) * 0.42;
float fogDens = islandMask * (
  fallSpray * 0.140 +
  riverFog  * 0.085 +
  pineMist  * 0.095 +
  baseAir   * 0.055
) * shadeCool;

// Sunbeam shaft density reaches through tall pines & viaduct arches without washing out the mountain
float shaftDens = islandMask * exp(-max(wp.y - 1.15, 0.0) * 0.42)
                * (0.48 + 0.52 * patchBank + fallSpray * 0.55 + riverBand * 0.45);
