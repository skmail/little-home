type AudioSessionNavigator = Navigator & { audioSession?: { type: string } };

/**
 * iOS Safari puts Web Audio in the "ambient" session category by default, so the
 * ring/silent switch mutes it while the context still reports `running` (Safari
 * even shows the playing indicator). "playback" is the category video uses: it
 * plays through the silent switch, at the cost of pausing other apps' audio.
 * The category must be set before the context opens, so every context in the
 * app is created here.
 */
export function createAudioContext(): AudioContext | null {
  const session = (navigator as AudioSessionNavigator).audioSession;
  if (session) session.type = 'playback';
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  return Ctor ? new Ctor() : null;
}
