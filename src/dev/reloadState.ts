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
  orbit?: { target: Vec3; autoOrbit: boolean };
  walker?: { x: number; y: number; z: number; yaw: number; pitch: number };
  night: { blend: number; toNight: boolean };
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
