/**
 * SynthSFX — pure Web Audio sound generators.
 *
 * Every function takes (audioContext, masterGain, opts?) and SCHEDULES the
 * sound to play immediately. No buffering, no preloading, zero assets.
 *
 * Each sound is shaped per Section 8.4 of the brief:
 *   footstep      — 50 ms low blip, small pitch variance
 *   playerAttack  — 80 ms sawtooth sweep (swoosh)
 *   hit           — 60 ms sine + noise thud
 *   crit          — 100 ms ascending sine + slight distortion
 *   pickup        — 120 ms two-note triangle chime
 *   levelUp       — 600 ms arpeggio celebration
 *   death         — 800 ms descending low sweep
 *   floorEntry    — 1000 ms single dramatic chord
 *   drink         — 180 ms bubbly downward glissando
 *
 * v0.3 replacement plan: each function becomes a one-line buffer playback
 * (`source.buffer = preloadedBuffer[name]`) — the AudioManager call site
 * stays identical.
 */

/** @typedef {{ ctx: AudioContext, master: GainNode }} SynthDeps */

export const SynthSFX = {
  footstep(ctx, master) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(70 + Math.random() * 20, ctx.currentTime);
    gain.gain.setValueAtTime(0.18, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.05);
    osc.connect(gain).connect(master);
    osc.start();
    osc.stop(ctx.currentTime + 0.06);
  },

  playerAttack(ctx, master) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(380, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(120, ctx.currentTime + 0.08);
    gain.gain.setValueAtTime(0.22, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.08);
    osc.connect(gain).connect(master);
    osc.start();
    osc.stop(ctx.currentTime + 0.09);
  },

  hit(ctx, master) {
    const t = ctx.currentTime;
    // sine body
    const osc = ctx.createOscillator();
    const g1 = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(180, t);
    osc.frequency.exponentialRampToValueAtTime(50, t + 0.06);
    g1.gain.setValueAtTime(0.35, t);
    g1.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
    osc.connect(g1).connect(master);
    osc.start(t);
    osc.stop(t + 0.07);

    // noise click
    playNoiseBurst(ctx, master, 0.06, 0.15);
  },

  crit(ctx, master) {
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const shaper = ctx.createWaveShaper();
    shaper.curve = makeDistortionCurve(40);
    osc.type = 'sine';
    osc.frequency.setValueAtTime(220, t);
    osc.frequency.linearRampToValueAtTime(660, t + 0.1);
    gain.gain.setValueAtTime(0.3, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    osc.connect(shaper).connect(gain).connect(master);
    osc.start(t);
    osc.stop(t + 0.13);
    // a hit underneath for body
    playNoiseBurst(ctx, master, 0.08, 0.2);
  },

  pickup(ctx, master) {
    // Tactile leather-and-coin clink (non-musical filtered noise + crisp metallic tap).
    playFilteredNoise(ctx, master, 0.055, 0.14, 2400, 'bandpass', 2.4);
    playFilteredNoise(ctx, master, 0.04, 0.10, 4200, 'highpass', 1.2, 0.045);
  },

  levelUp(ctx, master) {
    // Tactile iron-anvil strike + rising ember whoosh (non-musical power surge).
    playFilteredNoise(ctx, master, 0.08, 0.24, 1600, 'bandpass', 3.5);
    playFilteredNoise(ctx, master, 0.34, 0.18, 620, 'bandpass', 1.2, 0.05);
    playImpactThud(ctx, master, 115, 42, 0.22, 0.24, 0);
  },

  death(ctx, master) {
    // Heavy stone collapse + fading cavern exhale (non-musical).
    playImpactThud(ctx, master, 95, 28, 0.55, 0.28, 0);
    playFilteredNoise(ctx, master, 0.65, 0.18, 260, 'lowpass', 0.9, 0.04);
  },

  floorEntry(ctx, master) {
    // Heavy stone gate rumble + gust of crypt air (non-musical).
    playFilteredNoise(ctx, master, 0.72, 0.16, 220, 'lowpass', 0.8, 0);
    playImpactThud(ctx, master, 78, 34, 0.45, 0.18, 0.02);
  },

  drink(ctx, master) {
    // Cork pop + short liquid gulp (non-musical).
    playFilteredNoise(ctx, master, 0.045, 0.14, 1350, 'bandpass', 2.0, 0);
    playFilteredNoise(ctx, master, 0.14, 0.12, 520, 'bandpass', 1.8, 0.06);
  },

  // --- Tier-3 additions -----------------------------------------------
  uiTap(ctx, master) {
    // Crisp iron-latch click (non-musical).
    playFilteredNoise(ctx, master, 0.028, 0.12, 2100, 'bandpass', 2.2);
  },

  craftClank(ctx, master) {
    // Two heavy forge-hammer impacts on iron.
    playImpactThud(ctx, master, 180, 70, 0.09, 0.20, 0);
    playFilteredNoise(ctx, master, 0.07, 0.18, 2800, 'bandpass', 3.2, 0);
    playImpactThud(ctx, master, 210, 82, 0.09, 0.18, 0.09);
    playFilteredNoise(ctx, master, 0.08, 0.16, 3200, 'bandpass', 3.0, 0.09);
  },

  victoryChord(ctx, master) {
    // Grand stone-seal opening + blazing torch roar (non-musical).
    playImpactThud(ctx, master, 110, 44, 0.5, 0.22, 0);
    playFilteredNoise(ctx, master, 0.9, 0.18, 480, 'lowpass', 0.8, 0.04);
    playFilteredNoise(ctx, master, 0.55, 0.12, 1800, 'bandpass', 1.6, 0.16);
  },

  heartbeat(ctx, master) {
    // Two low chest thumps, ~120 BPM cadence when HP < 30%.
    playImpactThud(ctx, master, 76, 38, 0.12, 0.22, 0);
    playImpactThud(ctx, master, 72, 36, 0.12, 0.18, 0.18);
  },

  doorOpen(ctx, master) {
    // Scraping stone door grind.
    playFilteredNoise(ctx, master, 0.42, 0.16, 320, 'bandpass', 1.3, 0);
    playImpactThud(ctx, master, 120, 48, 0.26, 0.16, 0);
  },

  spellCast(ctx, master) {
    // Sharp air-cut whoosh + kinetic burst (non-musical).
    playFilteredNoise(ctx, master, 0.24, 0.20, 1250, 'bandpass', 1.5, 0);
    playImpactThud(ctx, master, 150, 58, 0.14, 0.16, 0.03);
  }
};

// --- helpers ------------------------------------------------------------
function playNoiseBurst(ctx, master, duration, gainLevel) {
  const t = ctx.currentTime;
  const len = Math.max(1, Math.floor(ctx.sampleRate * duration));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = ctx.createBufferSource();
  const gain = ctx.createGain();
  src.buffer = buf;
  gain.gain.setValueAtTime(gainLevel, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
  src.connect(gain).connect(master);
  src.start(t);
}

function playFilteredNoise(ctx, master, duration, gainLevel, freq, filterType = 'bandpass', Q = 1.5, delay = 0) {
  const t = ctx.currentTime + delay;
  const len = Math.max(1, Math.floor(ctx.sampleRate * duration));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) {
    const env = Math.pow(1 - i / len, 1.3);
    data[i] = (Math.random() * 2 - 1) * env;
  }
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const filter = ctx.createBiquadFilter();
  filter.type = filterType;
  filter.frequency.setValueAtTime(freq, t);
  filter.Q.setValueAtTime(Q, t);
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(Math.max(0.001, gainLevel), t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
  src.connect(filter).connect(gain).connect(master);
  src.start(t);
}

function playImpactThud(ctx, master, startHz, endHz, duration, gainLevel, delay = 0) {
  const t = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(startHz, t);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, endHz), t + duration);
  gain.gain.setValueAtTime(Math.max(0.001, gainLevel), t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
  osc.connect(gain).connect(master);
  osc.start(t);
  osc.stop(t + duration + 0.02);
}

function makeDistortionCurve(amount) {
  const n = 256;
  const curve = new Float32Array(n);
  const deg = Math.PI / 180;
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = ((3 + amount) * x * 20 * deg) / (Math.PI + amount * Math.abs(x));
  }
  return curve;
}
