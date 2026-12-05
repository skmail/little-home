/**
 * The scenes, in picker order; the first is the default. A new scene starts here: the picker, the
 * ?scene= parameter and the probe cases (scratch/perf/lib.mjs) all read this list.
 */
export const SCENE_VARIANTS = ['classic', 'modern', 'train'] as const;
export type SceneVariant = (typeof SCENE_VARIANTS)[number];
export type ControlMode = 'orbit' | 'first';

export function getSceneVariant(): SceneVariant {
  if (typeof window === 'undefined') return SCENE_VARIANTS[0];
  const v = new URLSearchParams(window.location.search).get('scene');
  return SCENE_VARIANTS.find((s) => s === v) ?? SCENE_VARIANTS[0];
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
  },
};
