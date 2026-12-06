// Procedural one-shot village audio voices: waterwheel splashes, hearth crackles, sheep bells/bleats, and bird songs.
export function createVillageVoices(nextRand: () => number) {
  function triggerWheelPulse(audioCtx: AudioContext, dest: AudioNode, splashBuf: AudioBuffer, doCreak: boolean) {
    const now = audioCtx.currentTime;

    // 1. Soft hollow liquid paddle splash
    const nSrc = audioCtx.createBufferSource();
    nSrc.buffer = splashBuf;
    const bp = audioCtx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(440 + nextRand() * 180, now);
    bp.frequency.exponentialRampToValueAtTime(210, now + 0.24);
    bp.Q.value = 1.1;
    const g = audioCtx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.18 + nextRand() * 0.06, now + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.30);
    nSrc.connect(bp);
    bp.connect(g);
    g.connect(dest);
    nSrc.start(now, nextRand() * 2.2);
    nSrc.stop(now + 0.34);

    // 2. Cluster of 3 crisp Minnaert water droplets dripping off the lifting paddle!
    for (let d = 0; d < 3; d++) {
      const t0 = now + 0.03 + d * (0.045 + nextRand() * 0.04);
      const f0 = 620 + nextRand() * 1100;
      const osc = audioCtx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f0, t0);
      osc.frequency.exponentialRampToValueAtTime(f0 * 1.28, t0 + 0.038);
      const dg = audioCtx.createGain();
      dg.gain.setValueAtTime(0.0001, t0);
      dg.gain.linearRampToValueAtTime(0.045 + nextRand() * 0.025, t0 + 0.003);
      dg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.045);
      osc.connect(dg);
      dg.connect(dest);
      osc.start(t0);
      osc.stop(t0 + 0.055);
    }

    // 3. Mellow damped wooden timber axle creak every few paddles
    if (doCreak) {
      const osc = audioCtx.createOscillator();
      osc.type = 'triangle';
      const baseF = 112 + nextRand() * 28;
      osc.frequency.setValueAtTime(baseF, now);
      osc.frequency.exponentialRampToValueAtTime(baseF * 0.80, now + 0.28);

      const woodBody = audioCtx.createBiquadFilter();
      woodBody.type = 'bandpass';
      woodBody.frequency.value = 260 + nextRand() * 90;
      woodBody.Q.value = 3.2;

      const cg = audioCtx.createGain();
      cg.gain.setValueAtTime(0.0001, now);
      cg.gain.linearRampToValueAtTime(0.055, now + 0.07);
      cg.gain.exponentialRampToValueAtTime(0.0001, now + 0.32);

      osc.connect(woodBody);
      woodBody.connect(cg);
      cg.connect(dest);
      osc.start(now);
      osc.stop(now + 0.36);
    }
  }

  /** Synthesizes a cozy, warm hearth wood-fire snap/crackle. */
  function triggerHearthCrackle(audioCtx: AudioContext, dest: AudioNode, noiseBuf: AudioBuffer) {
    const now = audioCtx.currentTime;
    const nSrc = audioCtx.createBufferSource();
    nSrc.buffer = noiseBuf;
    const bp = audioCtx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1500 + nextRand() * 2200;
    bp.Q.value = 2.0;
    const dur = 0.010 + nextRand() * 0.022;
    const g = audioCtx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.11 + nextRand() * 0.12, now + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    nSrc.connect(bp);
    bp.connect(g);
    g.connect(dest);
    nSrc.start(now, nextRand() * 2.5);
    nSrc.stop(now + dur + 0.01);
  }

  /**
   * Synthesizes an authentic hand-forged alpine bronze/iron sheep bell (Treichel):
   *   - Warm hollow bronze register (680–940 Hz — rich pastoral clang, NEVER a shrill phone ping!)
   *   - 8 physical modal sine partials including hollow shell hum (0.58x), forged oval-bell beating
   *     doublet (1.00x + 1.012x), soulful minor-third tierce (1.19x), fifth (1.56x), nominal (2.04x)
   *     & fast-decaying metallic strike partials (3.18x, 4.32x)
   *   - Crisp 8 ms iron clapper knock + natural grazing double-swing rhythm ("klong... klink")!
   */
  function triggerSheepBell(
    audioCtx: AudioContext,
    dest: AudioNode,
    clapperBuf: AudioBuffer | null,
    startDelay = 0,
    doubleSwing = true,
    pitchBias = 1.0
  ) {
    const t0 = audioCtx.currentTime + startDelay;
    const baseF = (700 + nextRand() * 220) * pitchBias;
    const strikes = doubleSwing && nextRand() < 0.72 ? 2 : 1;

    // Warm hollow bell-chamber filter removes any brittle digital edge while keeping crisp bronze ring
    const bellTone = audioCtx.createBiquadFilter();
    bellTone.type = 'lowpass';
    bellTone.frequency.value = 4400;
    bellTone.Q.value = 0.7;
    bellTone.connect(dest);

    for (let s = 0; s < strikes; s++) {
      const ts = t0 + (s === 0 ? 0 : 0.19 + nextRand() * 0.11);
      const gainScale = s === 0 ? 1.0 : (0.52 + nextRand() * 0.22);
      const decay = 0.58 + nextRand() * 0.24;

      // Physical forged bronze sheep-bell modal series: [freqRatio, relAmp, decayMul]
      const modes: Array<[number, number, number]> = [
        [0.58, 0.042, 1.15], // warm hollow shell hum
        [1.00, 0.088, 1.00], // prime mode A
        [1.012, 0.068, 0.96], // prime mode B (oval forged-bell natural acoustic shimmer beat!)
        [1.19, 0.048, 0.82], // pastoral minor-third tierce
        [1.56, 0.032, 0.64], // hollow fifth
        [2.04, 0.028, 0.48], // nominal ring
        [3.18, 0.016, 0.22], // metallic clapper ring transient
        [4.32, 0.010, 0.14], // bright bronze strike sparkle
      ];

      for (const [ratio, amp, dMul] of modes) {
        const osc = audioCtx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(baseF * ratio * (0.996 + nextRand() * 0.008), ts);
        const dur = decay * dMul;
        const g = audioCtx.createGain();
        g.gain.setValueAtTime(0.0001, ts);
        g.gain.linearRampToValueAtTime(amp * gainScale, ts + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0001, ts + dur);
        osc.connect(g);
        g.connect(bellTone);
        osc.start(ts);
        osc.stop(ts + dur + 0.03);
      }

      // Physical iron clapper knock against the inside of the bronze bell wall
      if (clapperBuf) {
        const tap = audioCtx.createBufferSource();
        tap.buffer = clapperBuf;
        const bp = audioCtx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = baseF * 2.55;
        bp.Q.value = 3.8;
        const tg = audioCtx.createGain();
        tg.gain.setValueAtTime(0.0001, ts);
        tg.gain.linearRampToValueAtTime(0.14 * gainScale, ts + 0.002);
        tg.gain.exponentialRampToValueAtTime(0.0001, ts + 0.022);
        tap.connect(bp);
        bp.connect(tg);
        tg.connect(bellTone);
        tap.start(ts, nextRand() * 1.5);
        tap.stop(ts + 0.03);
      }
    }
  }

  /**
   * Synthesizes TWO distinct physical sheep voices:
   *   - voice === 0 (Adult Ewe): Warm, deeper pastoral "Baaaa-aaah" (132–162 Hz), slow organic
   *     pitch+amplitude tremor (12 Hz), mouth-opening formant sweep + warm chest resonance.
   *   - voice === 1 (Young Sheep / Lamb): Brighter, nimble playful "Meeeh-eh!" (225–275 Hz),
   *     livelier bleat quiver (16.5 Hz) & higher nasal vocal formants.
   * Includes natural breath onset, synced AM/FM vocal-cord quiver & optional call-and-response!
   */
  function triggerSingleSheepVoice(
    audioCtx: AudioContext,
    dest: AudioNode,
    breathBuf: AudioBuffer | null,
    voice: 0 | 1,
    startDelay = 0
  ) {
    const t0 = audioCtx.currentTime + startDelay;
    const isYoung = voice === 1;
    const dur = isYoung ? (0.44 + nextRand() * 0.20) : (0.68 + nextRand() * 0.34);
    const pitch = isYoung ? (220 + nextRand() * 48) : (134 + nextRand() * 28);
    const tremHz = isYoung ? (15.0 + nextRand() * 2.8) : (11.8 + nextRand() * 2.2);

    // Glottal vocal-cord source (sawtooth + warm triangle body)
    const osc = audioCtx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(pitch * (isYoung ? 0.92 : 0.86), t0);
    osc.frequency.linearRampToValueAtTime(pitch * (isYoung ? 1.09 : 1.06), t0 + 0.08);
    osc.frequency.linearRampToValueAtTime(pitch * (isYoung ? 1.02 : 0.98), t0 + dur * 0.55);
    osc.frequency.exponentialRampToValueAtTime(pitch * (isYoung ? 0.86 : 0.78), t0 + dur);

    const sub = audioCtx.createOscillator();
    sub.type = 'triangle';
    sub.frequency.setValueAtTime(pitch * 0.88, t0);
    sub.frequency.linearRampToValueAtTime(pitch * 1.05, t0 + 0.08);
    sub.frequency.exponentialRampToValueAtTime(pitch * 0.80, t0 + dur);
    const subG = audioCtx.createGain();
    subG.gain.value = 0.38;

    // Synced vocal-cord FM pitch quiver + AM loudness bleat tremor (the real acoustic signature of a sheep!)
    const vib = audioCtx.createOscillator();
    vib.type = 'sine';
    vib.frequency.value = tremHz;
    const vibFreqG = audioCtx.createGain();
    vibFreqG.gain.value = isYoung ? 13.5 : 10.5;
    vib.connect(vibFreqG);
    vibFreqG.connect(osc.frequency);
    vibFreqG.connect(sub.frequency);

    // "B-" lip-opening plosive articulation filter (snaps open from 240 Hz -> 3400 Hz in 42 ms so it says "BAAA"!)
    const lipOpen = audioCtx.createBiquadFilter();
    lipOpen.type = 'lowpass';
    lipOpen.frequency.setValueAtTime(240, t0);
    lipOpen.frequency.exponentialRampToValueAtTime(isYoung ? 3600 : 3100, t0 + 0.045);
    lipOpen.frequency.setValueAtTime(isYoung ? 3400 : 2800, t0 + dur * 0.72);
    lipOpen.frequency.exponentialRampToValueAtTime(950, t0 + dur);
    lipOpen.Q.value = 0.85;

    // Dynamic mouth-opening vocal-tract formant filters ("b-AAAA-aaah" / "b-EEEH-eh")
    const fChest = audioCtx.createBiquadFilter();
    fChest.type = 'bandpass';
    fChest.frequency.setValueAtTime(isYoung ? 410 : 285, t0);
    fChest.Q.value = 2.5;

    const f1 = audioCtx.createBiquadFilter();
    f1.type = 'bandpass';
    const f1Start = isYoung ? 640 : 460;
    const f1Peak  = isYoung ? 880 : 710;
    f1.frequency.setValueAtTime(f1Start, t0);
    f1.frequency.linearRampToValueAtTime(f1Peak, t0 + 0.075);
    f1.frequency.linearRampToValueAtTime(f1Peak * 0.86, t0 + dur);
    f1.Q.value = isYoung ? 4.2 : 3.8;

    const f2 = audioCtx.createBiquadFilter();
    f2.type = 'bandpass';
    const f2Start = isYoung ? 1520 : 1140;
    const f2Peak  = isYoung ? 1880 : 1460;
    f2.frequency.setValueAtTime(f2Start, t0);
    f2.frequency.linearRampToValueAtTime(f2Peak, t0 + 0.085);
    f2.frequency.linearRampToValueAtTime(f2Peak * 0.88, t0 + dur);
    f2.Q.value = isYoung ? 5.0 : 4.6;

    const f3 = audioCtx.createBiquadFilter();
    f3.type = 'bandpass';
    f3.frequency.setValueAtTime(isYoung ? 2760 : 2320, t0);
    f3.Q.value = 5.2;
    const f3G = audioCtx.createGain();
    f3G.gain.value = isYoung ? 0.52 : 0.36;

    // Natural bleat loudness envelope with synced AM tremor modulation
    const amNode = audioCtx.createGain();
    amNode.gain.value = 0.82;
    const vibAmpG = audioCtx.createGain();
    vibAmpG.gain.value = 0.26;
    vib.connect(vibAmpG);
    vibAmpG.connect(amNode.gain);

    const env = audioCtx.createGain();
    const peak = isYoung ? 0.25 : 0.28;
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(peak, t0 + 0.042);
    env.gain.setValueAtTime(peak * 0.88, t0 + dur * 0.66);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    const sourceMix = audioCtx.createGain();
    sourceMix.gain.value = 1.0;
    osc.connect(sourceMix);
    sub.connect(subG); subG.connect(sourceMix);

    // Subtle soft lung breath puff at bleat onset (eliminates synthetic "oscillator click"!)
    if (breathBuf) {
      const bSrc = audioCtx.createBufferSource();
      bSrc.buffer = breathBuf;
      const bLp = audioCtx.createBiquadFilter();
      bLp.type = 'bandpass';
      bLp.frequency.value = isYoung ? 1600 : 1100;
      bLp.Q.value = 1.4;
      const bG = audioCtx.createGain();
      bG.gain.setValueAtTime(0.0001, t0);
      bG.gain.linearRampToValueAtTime(0.09, t0 + 0.04);
      bG.gain.exponentialRampToValueAtTime(0.0001, t0 + dur * 0.85);
      bSrc.connect(bLp);
      bLp.connect(bG);
      bG.connect(sourceMix);
      bSrc.start(t0, nextRand() * 1.8);
      bSrc.stop(t0 + dur + 0.02);
    }

    sourceMix.connect(lipOpen);
    lipOpen.connect(fChest);
    lipOpen.connect(f1);
    lipOpen.connect(f2);
    lipOpen.connect(f3);
    fChest.connect(amNode);
    f1.connect(amNode);
    f2.connect(amNode);
    f3.connect(f3G); f3G.connect(amNode);
    amNode.connect(env);
    env.connect(dest);

    osc.start(t0);
    sub.start(t0);
    vib.start(t0);
    osc.stop(t0 + dur + 0.05);
    sub.stop(t0 + dur + 0.05);
    vib.stop(t0 + dur + 0.05);
  }

  /** Plays one of the 2 distinct sheep voices, often with a charming answering reply + bronze bell clang! */
  function triggerSheepBleat(audioCtx: AudioContext, dest: AudioNode, clapperBuf: AudioBuffer | null) {
    const firstVoice: 0 | 1 = nextRand() < 0.56 ? 0 : 1;
    triggerSingleSheepVoice(audioCtx, dest, clapperBuf, firstVoice, 0);

    // Subtle bronze bell head-lift ring alongside the first sheep
    if (nextRand() < 0.82) {
      triggerSheepBell(audioCtx, dest, clapperBuf, 0.14 + nextRand() * 0.24, false, firstVoice === 1 ? 1.14 : 0.94);
    }

    // 48% of the time, the OTHER sheep answers back in a charming pastoral call-and-response duet!
    if (nextRand() < 0.48) {
      const replyVoice: 0 | 1 = firstVoice === 0 ? 1 : 0;
      const replyDelay = 0.72 + nextRand() * 0.55;
      triggerSingleSheepVoice(audioCtx, dest, clapperBuf, replyVoice, replyDelay);
      if (nextRand() < 0.65) {
        triggerSheepBell(audioCtx, dest, clapperBuf, replyDelay + 0.18, false, replyVoice === 1 ? 1.14 : 0.94);
      }
    }
  }

  /** Synthesizes melodic woodland songbird phrases, thrush trills & agile swallow chirps! */
  function triggerBirdSong(audioCtx: AudioContext, dest: AudioNode, isSwallow: boolean) {
    const now = audioCtx.currentTime;
    const notes = isSwallow ? (3 + Math.floor(nextRand() * 3)) : (2 + Math.floor(nextRand() * 3));
    let cursor = now;

    for (let n = 0; n < notes; n++) {
      const noteDur = isSwallow ? (0.055 + nextRand() * 0.045) : (0.095 + nextRand() * 0.085);
      const f0 = isSwallow ? (3100 + nextRand() * 1300) : (2250 + nextRand() * 1150);
      const f1 = f0 * (nextRand() > 0.45 ? (1.18 + nextRand() * 0.24) : (0.76 + nextRand() * 0.14));

      const osc = audioCtx.createOscillator();
      osc.type = isSwallow ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(f0, cursor);
      osc.frequency.exponentialRampToValueAtTime(f1, cursor + noteDur * 0.68);
      if (!isSwallow && nextRand() > 0.4) {
        osc.frequency.exponentialRampToValueAtTime(f0 * 1.08, cursor + noteDur);
      }

      const g = audioCtx.createGain();
      g.gain.setValueAtTime(0.0001, cursor);
      g.gain.linearRampToValueAtTime(isSwallow ? 0.085 : 0.105, cursor + noteDur * 0.22);
      g.gain.exponentialRampToValueAtTime(0.0001, cursor + noteDur);

      osc.connect(g);
      g.connect(dest);
      osc.start(cursor);
      osc.stop(cursor + noteDur + 0.02);

      cursor += noteDur + (isSwallow ? 0.035 : 0.065) + nextRand() * 0.055;
    }
  }

  return {
    triggerWheelPulse,
    triggerHearthCrackle,
    triggerSheepBell,
    triggerSingleSheepVoice,
    triggerSheepBleat,
    triggerBirdSong,
  };
}
