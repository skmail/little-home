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

const FADE_CURVE_POINTS = 64;

/**
 * Raised-cosine move of a gain param from wherever it is now to `target`. Unlike
 * setTargetAtTime (full slope at t=0, an audible lurch), the slope is zero at both
 * ends, so fades start and land softly. Safe to call mid-fade: it holds the current
 * value first.
 */
export function fadeParam(ctx: BaseAudioContext, param: AudioParam, target: number, seconds: number, delay = 0): void {
  const now = ctx.currentTime;
  const from = param.value;
  if (typeof param.cancelAndHoldAtTime === 'function') {
    param.cancelAndHoldAtTime(now);
  } else {
    param.cancelScheduledValues(now);
    param.setValueAtTime(from, now);
  }
  const curve = new Float32Array(FADE_CURVE_POINTS);
  for (let i = 0; i < FADE_CURVE_POINTS; i++) {
    const s = 0.5 - 0.5 * Math.cos((Math.PI * i) / (FADE_CURVE_POINTS - 1));
    curve[i] = from + (target - from) * s;
  }
  // The curve must not start on the held event's own timestamp.
  param.setValueCurveAtTime(curve, now + Math.max(0.005, delay), seconds);
}
