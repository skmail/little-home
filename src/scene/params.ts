export type SceneVariant = 'classic' | 'modern' | 'train';
export type ControlMode = 'orbit' | 'first';

export function getSceneVariant(): SceneVariant {
  if (typeof window === 'undefined') return 'classic';
  const v = new URLSearchParams(window.location.search).get('scene');
  if (v === 'modern') return 'modern';
  if (v === 'train') return 'train';
  return 'classic';
}

export function getControlMode(): ControlMode {
  if (typeof window === 'undefined') return 'orbit';
  return new URLSearchParams(window.location.search).get('control') === 'first'
    ? 'first'
    : 'orbit';
}

export const SCENE_PARAMS = {
  // Default hero framing. Classic: intimate storybook village, bridge & cove.
  // Modern: from the front right and higher, the house on the left, the rocket on the right, the river between.
  camera:
    getSceneVariant() === 'modern'
      ? {
          fov: 23.0,
          position: [10.462, 11.237, 18.053] as [number, number, number],
          target: [-0.929, 1.594, -0.597] as [number, number, number],
        }
      : getSceneVariant() === 'train'
        ? {
            fov: 24.5,
            position: [0.35, 12.65, 26.25] as [number, number, number],
            target: [0.05, 1.04, -0.72] as [number, number, number],
          }
        : {
            fov: 23.0,
            position: [5.6, 5.4, 15.8] as [number, number, number],
            target: [0.45, 0.90, 0.20] as [number, number, number],
          },

  // Ceramic plate
  plate: {
    outerRadius: 10.0,
    innerWellRadius: 8.58,
    rimHeight: 0.64,
    baseHeight: 0.0,
    wellHeight: 0.13,
    baseColor: 0xe6eaf0,
  },

  // Diorama island (expanded slightly to match exact cyan island boundary in edge_overlay!)
  island: {
    radius: 8.62,
    edgeBaseY: 0.12,
    soilHeight: 0.74,
  },

  // Analytic soft shadow of the plate and diorama on the table (circle fit to the reference shadow edge).
  tableShadow: {
    center: [-2.15, 2.05] as [number, number],
    radius: 10.1,
    softness: 1.15,
    tint: [0.56, 0.6, 0.655] as [number, number, number],
  },
};
