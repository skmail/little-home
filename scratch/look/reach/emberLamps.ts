// Reach probe (step 11f, scratch): warmer cottage windows, a dimmer and redder train headlamp.
import type { Layer } from '../layer';

export default {
  'glow.cottageWindow': {
    room: { lit: [1.0, 0.32, 0.03] },
    flame: [1.8, 0.5, 0.05],
    flameCore: [1.4, 0.7, 0.2],
    curtain: [0.6, 0.16, 0.03],
    curtainRim: [1.2, 0.4, 0.05],
    frost: [0.4, 0.2, 0.08],
    glow: { night: 2.0 },
  },
  'light.trainHeadlamp': { color: 0xff5a24, night: 0.9, tunnel: 0.7 },
  'glow.trainHeadlamp': { emissive: 0xff4a1a, night: 1.2 },
} satisfies Layer;
