// Dev only: a Vite full reload (an edit to a file with no hot path) comes back where the user was.
// main.ts saves the play state on 'vite:beforeFullReload' and puts it back while the scene loads,
// before the first frame, so the reload shows the same view and nothing flies in. Every caller sits
// inside `if (import.meta.hot)`, so a build drops this module.

type Vec3 = [number, number, number];

/** The steam train's drive (src/scene/steamTrain.ts sets it on its group's userData.reload). */
export interface TrainDrive {
  /** Arc length run since the start position. */
  dist: number;
  speed: number;
  accel: number;
  seen: boolean;
  held: boolean;
  braking: boolean;
  departPeeped: boolean;
  /** Seconds the line has been clear while held; -1 while it is not. */
  clearFor: number;
  /** Seconds until the next pair of peeps. */
  peepIn: number;
}

export interface TrainReload {
  read: () => TrainDrive;
  write: (d: TrainDrive) => void;
}

/** 'muted' is the user's own mute, which a first input must not undo. */
export type SoundState = 'on' | 'muted' | 'idle';

export interface ReloadState {
  camera: { position: Vec3; quaternion: [number, number, number, number]; fov: number };
  /** Active control mode (may differ from URL query when toggled live). */
  controlMode?: 'orbit' | 'first';
  orbit?: { target: Vec3; autoOrbit: boolean };
  walker?: { x: number; y: number; z: number; yaw: number; pitch: number };
  night: { blend: number; toNight: boolean };
  /** Simulation clock time in seconds, so wind/water/clouds/flames don't jump back to t=0. */
  simTime?: number;
  /** Whether the dev pause toggle was active. */
  paused?: boolean;
  /** Classic watermill wheel rotation (radians). */
  wheelRotX?: number;
  train?: TrainDrive;
  sound: { audio: SoundState; music: SoundState };
}

interface Stored extends ReloadState {
  savedAt: number;
  /** The query (scene, control, effects): state from another scene or control mode does not fit. */
  search: string;
}

const KEY = 'little-home:reload-state';
// A reload from an edit is back within seconds; older state is from some other visit.
const MAX_AGE_MS = 30_000;

export function saveReloadState(state: ReloadState): void {
  const stored: Stored = { ...state, savedAt: Date.now(), search: location.search };
  sessionStorage.setItem(KEY, JSON.stringify(stored));
}

let taken: ReloadState | null | undefined;

/** The state saved just before this reload, or null. Read once: a later manual reload starts fresh. */
export function reloadState(): ReloadState | null {
  if (taken !== undefined) return taken;
  const raw = sessionStorage.getItem(KEY);
  sessionStorage.removeItem(KEY);
  taken = null;
  if (!raw) return taken;
  try {
    const s = JSON.parse(raw) as Stored;
    const age = Date.now() - s.savedAt;
    if (age >= 0 && age < MAX_AGE_MS && s.search === location.search) taken = s;
  } catch {
    // A state from an older shape of this file: start fresh.
  }
  return taken;
}

export interface ReloadHost {
  camera: { position: { x: number; y: number; z: number; set: (x: number, y: number, z: number) => void }; quaternion: { x: number; y: number; z: number; w: number }; fov: number };
  scene: { getObjectByName: (name: string) => { rotation: { x: number }; userData: Record<string, unknown> } | undefined };
  getNightBlend: () => number;
  isNightTarget: () => boolean;
  getControlMode: () => 'orbit' | 'first';
  setControlModeLive: (mode: 'orbit' | 'first') => void;
  getControls: () => { target: { x: number; y: number; z: number; set: (x: number, y: number, z: number) => void }; autoRotate: boolean; enableDamping: boolean; update: () => void } | null;
  getAutoOrbit: () => boolean;
  setAutoOrbit: (v: boolean) => void;
  getFirstPerson: () => { getState: () => { x: number; y: number; z: number; yaw: number; pitch: number }; setPose: (x: number, y: number, z: number, yaw: number, pitch: number) => void } | null;
  getSimTime: () => number;
  setSimTime: (t: number) => void;
  isPaused: () => boolean;
  setPaused: (p: boolean) => void;
  getAudioState: () => SoundState;
  getMusicState: () => SoundState;
  setUserExplicitMute: (m: boolean) => void;
  setUserExplicitMusicMute: (m: boolean) => void;
  resumeSound: () => void;
}

/** Wires `vite:beforeFullReload` saving and restores the saved state into the live controls/sound. */
export function wireDevReloadState(hot: { on: (event: string, cb: () => void) => void }, host: ReloadHost): void {
  const train = host.scene.getObjectByName('steamTrain')?.userData.reload as TrainReload | undefined;
  hot.on('vite:beforeFullReload', () => {
    const cam = host.camera;
    const controls = host.getControls();
    const w = host.getFirstPerson()?.getState();
    const wheel = host.scene.getObjectByName('millWaterwheel');
    saveReloadState({
      camera: {
        position: [cam.position.x, cam.position.y, cam.position.z],
        quaternion: [cam.quaternion.x, cam.quaternion.y, cam.quaternion.z, cam.quaternion.w],
        fov: cam.fov,
      },
      controlMode: host.getControlMode(),
      orbit: controls ? { target: [controls.target.x, controls.target.y, controls.target.z], autoOrbit: host.getAutoOrbit() } : undefined,
      walker: w && { x: w.x, y: w.y, z: w.z, yaw: w.yaw, pitch: w.pitch },
      night: { blend: host.getNightBlend(), toNight: host.isNightTarget() },
      simTime: host.getSimTime(),
      paused: host.isPaused(),
      wheelRotX: wheel ? wheel.rotation.x : undefined,
      train: train?.read(),
      sound: { audio: host.getAudioState(), music: host.getMusicState() },
    });
  });

  const saved = reloadState();
  if (!saved) return;
  if (saved.simTime !== undefined) host.setSimTime(saved.simTime);
  if (saved.paused !== undefined) host.setPaused(saved.paused);
  if (saved.controlMode && saved.controlMode !== host.getControlMode()) {
    host.setControlModeLive(saved.controlMode);
  }
  const controls = host.getControls();
  if (controls && saved.orbit) {
    host.setAutoOrbit(saved.orbit.autoOrbit);
    controls.autoRotate = saved.orbit.autoOrbit;
    controls.enableDamping = false;
    controls.update();
    controls.enableDamping = true;
    host.camera.position.set(...saved.camera.position);
    controls.target.set(...saved.orbit.target);
    controls.update();
  }
  const fp = host.getFirstPerson();
  if (fp && saved.walker) {
    const p = saved.walker;
    fp.setPose(p.x, p.y, p.z, p.yaw, p.pitch);
  }
  host.setUserExplicitMute(saved.sound.audio === 'muted');
  host.setUserExplicitMusicMute(saved.sound.music === 'muted');
  if (saved.sound.audio === 'on' || saved.sound.music === 'on') {
    host.resumeSound();
  }
}
