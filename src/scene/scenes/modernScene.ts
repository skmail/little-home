// Modern architecture + rocket tower scene definition (?scene=modern) with in-place HMR.
import * as THREE from 'three';
import type { SmokePlumeConfig } from '../architecture';
import { wants } from '../../solo';
import { splitTwoPassTransparent } from '../transparentTwoPass';
import { hotSection, sliced } from '../../dev/hotSection';
import { buildModernBuilding } from '../modernBuilding';
import { buildRocketTower } from '../rocketTower';
import type { SceneDefinition } from './types';

export const modernScene: SceneDefinition = {
  variant: 'modern',
  hasWarmBounce: true,
  hasVillageLamps: false,
  progressLabels: {
    structures: 'Carving river, bridge & modern structures…',
    life: 'Sculpting sheep, birds & atmosphere…',
  },
  *buildKeptStructures(scene, textures, track, water, particles) {
    const smokePlumes: SmokePlumeConfig[] = [];
    let modernBldg: { update: (time: number, dt: number) => void; setNight: (nightE: number) => void } | null = null;
    let rocket: {
      chimneyTopWorld: THREE.Vector3;
      balconySeat: THREE.Object3D;
      update: (time: number, dt: number) => void;
      setNight: (nightE: number) => void;
    } | null = null;
    let villagerSeat: THREE.Object3D | undefined;
    let nightAmt = 0;

    yield;
    if (wants('modernBuilding')) {
      const mbSection = import.meta.hot
        ? hotSection<typeof import('../modernBuilding')>('modernBuilding', track, true)
        : undefined;
      const mbRoot = new THREE.Group();
      mbRoot.name = 'modernBuildingSection';
      modernBldg = yield* buildModernBuilding(mbRoot, textures, mbSection ? mbSection.track : track, water, particles);
      scene.add(mbRoot);
      if (import.meta.hot && mbSection) {
        mbSection.built(mbRoot, async (mod, own) => {
          const nextRoot = new THREE.Group();
          nextRoot.name = 'modernBuildingSection';
          const next = await sliced(mod.buildModernBuilding(nextRoot, textures, own, water, particles));
          splitTwoPassTransparent(nextRoot, own);
          return {
            root: nextRoot,
            apply() {
              next.setNight(nightAmt);
              modernBldg = next;
            },
          };
        });
      }
      yield;
    }

    if (wants('rocketTower')) {
      const rtSection = import.meta.hot
        ? hotSection<typeof import('../rocketTower')>('rocketTower', track, true)
        : undefined;
      const rtRoot = new THREE.Group();
      rtRoot.name = 'rocketTowerSection';
      rocket = yield* buildRocketTower(rtRoot, textures, rtSection ? rtSection.track : track);
      scene.add(rtRoot);
      villagerSeat = rocket.balconySeat;
      smokePlumes.push({
        origin: rocket.chimneyTopWorld,
        count: 92,
        maxH: 2.05,
        driftX: 1.48,
        driftZ: -0.45,
        baseRadius: 0.27,
        maxOpacity: 0.155,
        seedBase: 733,
      });
      if (import.meta.hot && rtSection) {
        const chimneyAtLoad = JSON.stringify(rocket.chimneyTopWorld);
        rtSection.built(rtRoot, async (mod, own) => {
          const nextRoot = new THREE.Group();
          nextRoot.name = 'rocketTowerSection';
          const next = await sliced(mod.buildRocketTower(nextRoot, textures, own));
          if (JSON.stringify(next.chimneyTopWorld) !== chimneyAtLoad) {
            return { root: nextRoot, reload: 'rocketTower: stove chimney moved' };
          }
          splitTwoPassTransparent(nextRoot, own);
          return {
            root: nextRoot,
            apply() {
              next.setNight(nightAmt);
              rocket = next;
            },
          };
        });
      }
    }

    return {
      smokePlumes,
      villagerSeat,
      setNight: (nightE: number) => {
        nightAmt = nightE;
        modernBldg?.setNight(nightE);
        rocket?.setNight(nightE);
      },
      update: (time: number, dt: number) => {
        modernBldg?.update(time, dt);
        rocket?.update(time, dt);
      },
    };
  },
};
