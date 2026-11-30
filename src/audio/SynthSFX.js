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
    // Organic boot-on-flagstone grit crunch (pure non-musical foley).
    const pitch = 380 + Math.random() * 180;
    playFilteredNoise(ctx, master, 0.042, 0.11, pitch, 'bandpass', 1.4);
    playImpactThud(ctx, master, 88 + Math.random() * 16, 40, 0.038, 0.09, 0);
  },

  playerAttack(ctx, master) {
    // Crisp steel air-slice whoosh (pure non-musical foley).
    playFilteredNoise(ctx, master, 0.095, 0.20, 1450 + Math.random() * 250, 'bandpass', 1.3);
    playFilteredNoise(ctx, master, 0.055, 0.12, 3200, 'highpass', 1.1, 0.015);
  },

  hit(ctx, master) {
    // Blunt impact thud + armor leather crack.
    playImpactThud(ctx, master, 155, 48, 0.075, 0.30, 0);
    playNoiseBurst(ctx, master, 0.06, 0.16);
  },

  crit(ctx, master) {
    // Heavy armor-rending impact + crisp steel spark burst (non-musical).
    playImpactThud(ctx, master, 210, 42, 0.13, 0.36, 0);
    playFilteredNoise(ctx, master, 0.09, 0.24, 2400, 'bandpass', 2.4, 0.01);
    playNoiseBurst(ctx, master, 0.10, 0.22);
  },

  guard(ctx, master) {
    // Heavy shield brace lock-in.
    playImpactThud(ctx, master, 140, 62, 0.09, 0.22, 0);
    playFilteredNoise(ctx, master, 0.065, 0.15, 1900, 'bandpass', 3.0, 0.01);
  },

  parry(ctx, master) {
    // Sharp steel-on-steel deflection clang + kinetic burst.
    playFilteredNoise(ctx, master, 0.09, 0.26, 3600, 'bandpass', 4.5, 0);
    playFilteredNoise(ctx, master, 0.11, 0.18, 1750, 'bandpass', 2.8, 0.02);
    playImpactThud(ctx, master, 190, 72, 0.09, 0.24, 0);
  },

  wallSlam(ctx, master) {
    // Heavy stone-crushing slam + rubble scatter.
    playImpactThud(ctx, master, 120, 32, 0.22, 0.34, 0);
    playFilteredNoise(ctx, master, 0.18, 0.20, 520, 'lowpass', 1.1, 0.02);
    playFilteredNoise(ctx, master, 0.12, 0.12, 1800, 'bandpass', 2.0, 0.06);
  },

  crateBreak(ctx, master) {
    // Splintering timber + cracking barrel burst.
    playImpactThud(ctx, master, 145, 52, 0.11, 0.24, 0);
    playFilteredNoise(ctx, master, 0.13, 0.22, 1150, 'bandpass', 1.6, 0);
    playFilteredNoise(ctx, master, 0.08, 0.15, 2900, 'highpass', 1.2, 0.04);
  },

  bossIntro(ctx, master) {
    // Massive portcullis thud + hollow cavern wind rush.
    playImpactThud(ctx, master, 72, 24, 0.65, 0.32, 0);
    playFilteredNoise(ctx, master, 0.85, 0.20, 260, 'lowpass', 0.9, 0.04);
    playFilteredNoise(ctx, master, 0.55, 0.14, 1400, 'bandpass', 1.8, 0.18);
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
