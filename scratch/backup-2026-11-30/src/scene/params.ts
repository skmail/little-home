export const SCENE_PARAMS = {
  // Exact 4-edge + leftV mathematical fit: u=[0.064,0.936], v=[0.281,0.931], leftV=0.599
  camera: {
    fov: 23.0,
    position: [0, 13.65, 30.2] as [number, number, number],
    target: [0, 0.80, 0.0] as [number, number, number],
  },

  // Studio background & table (exact reference #bfb4a3)
  table: {
    color: 0xbfb4a3,
    shadowOpacity: 0.94,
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

  // Lighting: calibrated from iter11 error_decomp (dL=-12.87 -> raised key & hemi to bring dL~0 while preserving P10~18!)
  lights: {
    keyColor: 0xfff2d6,
    keyIntensity: 3.95,
    keyPosition: [16.5, 18.5, 6.5] as [number, number, number],
    hemiSky: 0xb0c8e0,
    hemiGround: 0x524632,
    hemiIntensity: 1.02,
    fillColor: 0xbad0e6,
    fillIntensity: 0.44,
    fillPosition: [-15.0, 9.5, 11.0] as [number, number, number],
    rimColor: 0xffe4b6,
    rimIntensity: 0.42,
    rimPosition: [6.0, 11.0, -15.0] as [number, number, number],
  },
};
