/**
 * AmbientBed — pure organic non-musical cavern atmosphere (Prinsip Salaf compliant).
 *
 * Synthesised strictly from filtered noise & tactile foley (zero musical drones,
 * zero sustained tonal oscillators):
 *   • brown-noise cavern air circulation through a slow-breathing lowpass filter,
 *   • water droplets (bandpass bubble impulse + faint cave echo) or hearth crackles,
 *   • biome-tuned wind gusts and occasional distant stone pebble tumbles.
 */

// Per-biome character. gains are intentionally low — subtle natural atmosphere.
// mode 'drip' = water drops, 'ember' = fire crackle pops.
const BIOME_AMB = {
  forgotten_crypts:  { cutoff: 340, airGain: 0.42, drip: [2800, 6200], dripHz: [780, 1300], gust: [9000, 16000], gustGain: 0.05, mode: 'drip' },
  bone_garden:       { cutoff: 480, airGain: 0.38, drip: [5000, 11000], dripHz: [520, 900], gust: [6000, 12000], gustGain: 0.07, mode: 'drip', pebbles: true },
  frozen_halls:      { cutoff: 820, airGain: 0.34, drip: [7000, 15000], dripHz: [1400, 2100], gust: [4200, 8800], gustGain: 0.09, mode: 'drip' },
  sunken_forest:     { cutoff: 560, airGain: 0.40, drip: [1800, 4400], dripHz: [900, 1500], gust: [8000, 15000], gustGain: 0.05, mode: 'drip' },
  iron_stronghold:   { cutoff: 290, airGain: 0.48, drip: [6000, 13000], dripHz: [420, 740], gust: [10000, 18000], gustGain: 0.04, mode: 'drip', pebbles: true },
  sun_cursed_sands:  { cutoff: 980, airGain: 0.36, drip: [9000, 18000], dripHz: [1100, 1700], gust: [3400, 7200], gustGain: 0.10, mode: 'drip' },
  mirror_vaults:     { cutoff: 720, airGain: 0.34, drip: [4200, 9200], dripHz: [1200, 1900], gust: [9000, 16000], gustGain: 0.05, mode: 'drip' },
  magma_foundry:     { cutoff: 260, airGain: 0.52, drip: [1400, 3200], dripHz: [320, 620], gust: [6800, 12500], gustGain: 0.06, mode: 'ember', pebbles: true },
  drowned_catacombs: { cutoff: 320, airGain: 0.46, drip: [1200, 2900], dripHz: [680, 1200], gust: [9000, 16000], gustGain: 0.05, mode: 'drip' },
  void_sanctum:      { cutoff: 620, airGain: 0.36, drip: [6000, 13000], dripHz: [1000, 1600], gust: [7500, 14500], gustGain: 0.06, mode: 'drip', pebbles: true }
};

export class AmbientBed {
  /**
   * @param {AudioContext} ctx
   * @param {AudioNode} dest  master gain to route into
   */
  constructor(ctx, dest) {
    this.ctx = ctx;
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    this.out.connect(dest);
    this._running = false;
    this._timers = [];
    this._persist = [];
    this._biome = '';
    this._params = BIOME_AMB.forgotten_crypts;
    this._noiseBuf = this._makeNoise(2.4);
  }

  /** Brown-ish noise buffer (looped for natural cavern air + gusts/foliage). */
  _makeNoise(seconds) {
    const sr = this.ctx.sampleRate;
    const len = Math.floor(sr * seconds);
    const buf = this.ctx.createBuffer(1, len, sr);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      d[i] = last * 3.2;
    }
    return buf;
  }

  start() {
    if (this._running) return;
    this._running = true;
    const ctx = this.ctx;

    // --- natural cavern air bed: brown noise → slow-breathing lowpass ---
    const noise = ctx.createBufferSource();
    noise.buffer = this._noiseBuf;
    noise.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = this._params.cutoff;
    lp.Q.value = 0.65;
    const ng = ctx.createGain();
    ng.gain.value = this._params.airGain ?? 0.42;
    noise.connect(lp); lp.connect(ng); ng.connect(this.out);
    noise.start();
    this._lp = lp;
    this._airG = ng;

    // --- ultra-slow air draft modulation on filter cutoff (non-audible 0.05 Hz) ---
    const lfo = ctx.createOscillator(); lfo.type = 'sine'; lfo.frequency.value = 0.05;
    const lfoG = ctx.createGain(); lfoG.gain.value = 75;
    lfo.connect(lfoG); lfoG.connect(lp.frequency); lfo.start();

    this._persist.push(noise, lfo);

    const now = ctx.currentTime;
    this.out.gain.setValueAtTime(0, now);
    this.out.gain.linearRampToValueAtTime(0.85, now + 4);

    this._scheduleDrip();
    this._scheduleGust();
    if (this._params.pebbles) this._schedulePebbles();
  }

  setBiome(id) {
    const p = BIOME_AMB[id] || BIOME_AMB.forgotten_crypts;
    const startPebbles = p.pebbles && this._params && !this._params.pebbles;
    this._biome = id;
    this._params = p;
    if (!this._running) return;
    const now = this.ctx.currentTime;
    this._lp?.frequency.setTargetAtTime(p.cutoff, now, 1.5);
    this._airG?.gain.setTargetAtTime(p.airGain ?? 0.42, now, 1.5);
    if (startPebbles) this._schedulePebbles();
  }

  setGain(v) {
    if (!this._running) return;
    this.out.gain.setTargetAtTime(Math.max(0, Math.min(1, v)), this.ctx.currentTime, 0.4);
  }

  stop() {
    if (!this._running) return;
    this._running = false;
    const now = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(now);
    this.out.gain.setTargetAtTime(0, now, 0.5);
    for (const id of this._timers) clearTimeout(id);
    this._timers = [];
    for (const n of this._persist) { try { n.stop(now + 1.2); } catch { /* already stopped */ } }
    this._persist = [];
    this._lp = this._airG = null;
  }

  // --- scheduled natural foley one-shots -------------------------------
  _later(fn, ms) {
    const id = setTimeout(() => {
      this._timers = this._timers.filter((t) => t !== id);
      if (this._running) fn();
    }, ms);
    this._timers.push(id);
  }

  _scheduleDrip() {
    if (!this._running) return;
    const [lo, hi] = this._params.drip;
    this._later(() => {
      if (this._params.mode === 'ember') this._ember(); else this._drip();
      this._scheduleDrip();
    }, lo + Math.random() * (hi - lo));
  }

  _drip() {
    // Pure filtered noise droplet plip (non-musical water impulse + subtle cave echo).
    const ctx = this.ctx; const now = ctx.currentTime;
    const [lo, hi] = this._params.dripHz;
    const f = lo + Math.random() * (hi - lo);
    const src = ctx.createBufferSource();
    src.buffer = this._noiseBuf;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(f * 1.4, now);
    bp.frequency.exponentialRampToValueAtTime(f, now + 0.035);
    bp.Q.value = 6.5;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.11, now + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);
    const dly = ctx.createDelay(); dly.delayTime.value = 0.18;
    const fb = ctx.createGain(); fb.gain.value = 0.22;
    src.connect(bp); bp.connect(g); g.connect(this.out);
    g.connect(dly); dly.connect(fb); fb.connect(dly); dly.connect(this.out);
    src.start(now); src.stop(now + 0.12);
  }

  _ember() {
    // Cluster of organic firewood/ember crackle pops.
    const ctx = this.ctx;
    const pops = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < pops; i++) {
      const t = ctx.currentTime + i * (0.03 + Math.random() * 0.06);
      const src = ctx.createBufferSource(); src.buffer = this._noiseBuf;
      src.loop = true; src.playbackRate.value = 0.8 + Math.random() * 0.6;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass';
      bp.frequency.value = 1400 + Math.random() * 1800; bp.Q.value = 2.2;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.05 + Math.random() * 0.05, t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05 + Math.random() * 0.05);
      src.connect(bp); bp.connect(g); g.connect(this.out);
      src.start(t); src.stop(t + 0.16);
    }
  }

  _scheduleGust() {
    if (!this._running) return;
    const [lo, hi] = this._params.gust;
    this._later(() => { this._gust(); this._scheduleGust(); }, lo + Math.random() * (hi - lo));
  }

  _gust() {
    const ctx = this.ctx; const now = ctx.currentTime;
    const src = ctx.createBufferSource(); src.buffer = this._noiseBuf; src.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass';
    bp.frequency.value = 460 + Math.random() * 640; bp.Q.value = 0.8;
    const g = ctx.createGain(); g.gain.value = 0.0001;
    src.connect(bp); bp.connect(g); g.connect(this.out);
    const peak = this._params.gustGain;
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(peak, now + 1.6);
    g.gain.linearRampToValueAtTime(0.0001, now + 3.6);
    src.start(now); src.stop(now + 3.8);
  }

  _schedulePebbles() {
    if (!this._running || !this._params.pebbles) return;
    this._later(() => { this._pebbles(); this._schedulePebbles(); }, 9500 + Math.random() * 14000);
  }

  _pebbles() {
    // Distant falling gravel/stone pebbles in cavernous corridors.
    const ctx = this.ctx;
    const taps = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < taps; i++) {
      const t = ctx.currentTime + i * (0.07 + Math.random() * 0.09);
      const src = ctx.createBufferSource(); src.buffer = this._noiseBuf; src.loop = true;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass';
      bp.frequency.value = 950 + Math.random() * 1400; bp.Q.value = 2.6;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.045 * (1 - i * 0.18), t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
      src.connect(bp); bp.connect(g); g.connect(this.out);
      src.start(t); src.stop(t + 0.06);
    }
  }
}
