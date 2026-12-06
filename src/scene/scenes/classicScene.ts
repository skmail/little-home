// Classic countryside village scene definition (?scene=classic or default).
import { wants } from '../../solo';
import { buildFarmyardAnimals, type FarmyardSystem } from '../farmyard';
import { buildGoldJar } from '../goldJar';
import type { SceneDefinition } from './types';

export const classicScene: SceneDefinition = {
  variant: 'classic',
  hasWarmBounce: true,
  hasVillageLamps: true,
  progressLabels: {
    structures: 'Carving river, bridge & village…',
    life: 'Sculpting sheep, birds & cottage life…',
  },
  *buildKeptStructures() {
    return {
      smokePlumes: undefined,
      villagerSeat: undefined,
      setNight: () => {},
      update: () => {},
    };
  },
  buildExtras(scene, track): FarmyardSystem {
    if (wants('architecture')) {
      buildGoldJar(scene, track);
    }
    return wants('farmyard')
      ? buildFarmyardAnimals(scene, track)
      : { update: () => {}, setNight: () => {}, attachWalkGrid: () => {} };
  },
};
