export const SCENE_PARAMS = {
  // Exact 4-edge + leftV mathematical fit: u=[0.064,0.936], v=[0.281,0.931], leftV=0.599
  camera: {
    fov: 23.0,
    position: [0, 13.65, 30.2] as [number, number, number],
    target: [0, 0.80, 0.0] as [number, number, number],
  },

  // Studio background & table (exact reference #bfb4a3)
  table: {
    color: 0xc1b4a4, // sRGB (193,180,164), sampled from the reference backdrop
  },

  // Ceramic plate
  plate: {
    outerRadius: 10.0,
    innerWellRadius: 8.58,
    rimHeight: 0.64,
    baseHeight: 0.0,
    wellHeight: 0.13,
    baseColor: 0xe8e5e0,
  },

  // Diorama island (expanded slightly to match exact cyan island boundary in edge_overlay!)
  island: {
    radius: 8.62,
    edgeBaseY: 0.12,
    soilHeight: 0.74,
  },

  // Lighting. Key direction: azimuth from (+0.85, -0.53), elevation 42 deg (fit from the table shadow
  // and from which house walls are lit in the reference).
  lights: {
    keyColor: 0xffe2b4,
    keyIntensity: 4.6,
    keyPosition: [15.2, 16.1, -9.5] as [number, number, number],
    hemiSky: 0xa9bdd6,
    hemiGround: 0x3a3524,
    hemiIntensity: 0.55,
    fillColor: 0xffe9cc,
    fillIntensity: 1.0,
    fillPosition: [2.0, 9.0, 16.0] as [number, number, number],
    envIntensity: 0.22,
  },
  // Tone: exposure is applied before ACES; grade values are applied after it.
  tone: {
    exposure: 1.0,
  },
  // Analytic soft shadow of the plate and diorama on the table (circle fit to the reference shadow edge).
  tableShadow: {
    center: [-2.15, 2.05] as [number, number],
    radius: 10.1,
    softness: 1.15,
    tint: [0.56, 0.6, 0.655] as [number, number, number],
  },
};
