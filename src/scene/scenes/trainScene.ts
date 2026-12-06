// Alpine railway, mountain tunnel, and steam train scene definition (?scene=train) with in-place HMR.
import * as THREE from 'three';
import { wants } from '../../solo';
import { splitTwoPassTransparent } from '../transparentTwoPass';
import { hotSection, sliced } from '../../dev/hotSection';
import type { TrainReload } from '../../dev/reloadState';
import { buildTrainTrack } from '../trainTrack';
import { buildTrainMountain } from '../trainMountain';
import { buildSteamTrain, type SteamTrainSystem } from '../steamTrain';
import type { SceneDefinition } from './types';

export const trainScene: SceneDefinition = {
  variant: 'train',
  hasWarmBounce: false,
  hasVillageLamps: false,
  progressLabels: {
    structures: 'Carving river, mountain tunnel & elevated railway…',
    life: 'Sculpting sheep, birds & cottage life…',
  },
  *buildKeptStructures(scene, textures, track) {
    let steamTrain: SteamTrainSystem | null = null;
    let trainTrackSetNight: ((nightE: number) => void) | null = null;
    let nightAmt = 0;

    yield;
    if (wants('trainTrack') || wants('trainMountain') || wants('steamTrain')) {
      const trackSection = import.meta.hot ? hotSection<typeof import('../trainTrack')>('trainTrack', track) : undefined;
      const trainTrack = yield* buildTrainTrack(textures, trackSection ? trackSection.track : track);
      scene.add(trainTrack.group);
      trainTrackSetNight = trainTrack.setNight;
      if (import.meta.hot && trackSection) {
        trackSection.built(trainTrack.group, async (mod, own) => {
          const next = await sliced(mod.buildTrainTrack(textures, own));
          splitTwoPassTransparent(next.group, own);
          return {
            root: next.group,
            apply() {
              trainTrackSetNight = next.setNight;
              next.setNight(nightAmt);
              Object.assign(trainTrack, next);
            },
          };
        });
      }
      yield;

      if (wants('trainMountain')) {
        const mtSection = import.meta.hot
          ? hotSection<typeof import('../trainMountain')>('trainMountain', track, false, false)
          : undefined;
        const mtRoot = new THREE.Group();
        mtRoot.name = 'trainMountainSection';
        yield* buildTrainMountain(mtRoot, textures, mtSection ? mtSection.track : track, trainTrack);
        scene.add(mtRoot);
        if (import.meta.hot && mtSection) {
          mtSection.built(mtRoot, async (mod, own) => {
            const nextRoot = new THREE.Group();
            nextRoot.name = 'trainMountainSection';
            await sliced(mod.buildTrainMountain(nextRoot, textures, own, trainTrack));
            splitTwoPassTransparent(nextRoot, own);
            return { root: nextRoot, apply() {} };
          });
        }
        yield;
      }

      if (wants('steamTrain')) {
        const stSection = import.meta.hot
          ? hotSection<typeof import('../steamTrain')>('steamTrain', track)
          : undefined;
        const stRoot = new THREE.Group();
        stRoot.name = 'steamTrainSection';
        steamTrain = yield* buildSteamTrain(stRoot, textures, stSection ? stSection.track : track, trainTrack);
        scene.add(stRoot);
        if (import.meta.hot && stSection) {
          stSection.built(stRoot, async (mod, own) => {
            const nextRoot = new THREE.Group();
            nextRoot.name = 'steamTrainSection';
            const next = await sliced(mod.buildSteamTrain(nextRoot, textures, own, trainTrack));
            splitTwoPassTransparent(nextRoot, own);
            return {
              root: nextRoot,
              apply() {
                // Keep the locomotive rolling from its exact position, speed, and whistle state!
                const prevDrive = (steamTrain?.group.userData.reload as TrainReload | undefined)?.read();
                const nextReload = next.group.userData.reload as TrainReload | undefined;
                if (prevDrive && nextReload) nextReload.write(prevDrive);
                next.setNight(nightAmt);
                steamTrain = next;
              },
            };
          });
        }
      }
    }

    return {
      smokePlumes: undefined,
      villagerSeat: undefined,
      setNight: (nightE: number) => {
        nightAmt = nightE;
        trainTrackSetNight?.(nightE);
        steamTrain?.setNight(nightE);
      },
      update: (time: number, dt: number) => {
        steamTrain?.update(time, dt);
      },
    };
  },
};
