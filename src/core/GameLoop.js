/**
 * GameLoop — the rAF heartbeat.
 *
 * Architecture choice (Section 13.1 of the brief):
 *   - Logic is turn-based. Turns do NOT advance per frame.
 *   - rAF is used purely for render, tween interpolation, particle update,
 *     and input flush. The TurnEngine (in GameScene) calls `processTurn()`
 *     in response to player input — never from here.
 *
 * Public surface intentionally small: start() / stop() / pauseRendering().
 * Anything that needs per-frame work subscribes to 'tick' on the bus.
 */
import { LOG } from '../config/constants.js';
import { perfMeter } from '../debug/PerfMeter.js';

export class GameLoop {
  /**
   * @param {{
   *   eventBus: import('./EventBus.js').EventBus,
   *   sceneManager: import('./SceneManager.js').SceneManager,
   *   renderer: { render: Function },
   *   stateStore: import('./StateStore.js').StateStore
   * }} deps
   */
  constructor({ eventBus, sceneManager, renderer, stateStore }) {
    this._bus = eventBus;
    this._scenes = sceneManager;
    this._renderer = renderer;
    this._state = stateStore;

    this._running = false;
    this._rafId = 0;
    this._lastTs = 0;
    this._accumDt = 0;
    this._maxDt = 1 / 15; // clamp to avoid huge jumps after tab-switch

    // Target smooth 60 FPS across all displays; only drop to 30 if real frame
    // work sustains > 24ms, and recover immediately once below 16ms.
    this._lastWorkTs = 0;
    this._lastRenderTs = 0;
    this._frameEma = 8;
    this._preferSteady30 = false;
    this._targetMs = 1000 / 60;
    this._loop = this._loop.bind(this);
  }

  start() {
    if (this._running) return;
    this._running = true;
    this._paused = false;
    this._lastTs = performance.now();
    this._lastWorkTs = 0;
    this._lastRenderTs = 0;
    this._rafId = requestAnimationFrame(this._loop);
    console.log(LOG.CORE, 'GameLoop started');
  }

  stop() {
    if (!this._running) return;
    this._running = false;
    this._paused = false;
    cancelAnimationFrame(this._rafId);
    this._rafId = 0;
    console.log(LOG.CORE, 'GameLoop stopped');
  }

  /**
   * Pause rendering/tick without tearing down the loop subscription state.
   * Used when the Android WebView backgrounds so we stop burning battery.
   */
  pauseRendering() {
    if (!this._running || this._paused) return;
    this._paused = true;
    cancelAnimationFrame(this._rafId);
    this._rafId = 0;
    this._bus.emit('loop:paused', {});
    console.log(LOG.CORE, 'GameLoop paused');
  }

  /** Resume after pauseRendering(). No-op if not paused. */
  resumeRendering() {
    if (!this._running || !this._paused) return;
    this._paused = false;
    this._lastTs = performance.now();
    this._lastWorkTs = 0;
    this._lastRenderTs = 0;
    this._rafId = requestAnimationFrame(this._loop);
    this._bus.emit('loop:resumed', {});
    console.log(LOG.CORE, 'GameLoop resumed');
  }

  _loop(ts) {
    if (!this._running || this._paused) return;

    // Carry the schedule's residual across refresh callbacks. Resetting the
    // deadline to ts on each rendered frame caps 90Hz displays at 45fps.
    // On 60Hz Android Choreographer, rAF timestamps naturally jitter ±1.5ms;
    // a 2.5ms tolerance at 60 FPS prevents dropping 60Hz frames down to 30 FPS
    // while still cleanly pacing 90/120/144/240Hz displays.
    const tol = this._targetMs >= 30 ? 0.5 : 2.5;
    const since = this._lastWorkTs ? ts - this._lastWorkTs : this._targetMs;
    if (since < this._targetMs - tol) {
      this._rafId = requestAnimationFrame(this._loop);
      return;
    }
    this._lastWorkTs = this._lastWorkTs
      ? this._lastWorkTs + Math.max(1, Math.floor((since + 0.5) / this._targetMs)) * this._targetMs
      : ts;
    const elapsed = this._lastRenderTs ? ts - this._lastRenderTs : this._targetMs;
    this._lastRenderTs = ts;
    this._lastTs = ts;
    const dt = Math.min(Math.max(0, elapsed) / 1000, this._maxDt);
    this._accumDt += dt;

    this._state.state.time += dt;

    const workStart = performance.now();
    perfMeter.beginFrame();

    // 1. Per-frame tick (tweens, particles, audio envelope).
    try {
      perfMeter.measure('tick', () => this._bus.emit('tick', { dt, time: this._state.state.time }));
    } catch (err) {
      console.error(LOG.CORE, 'tick threw (loop kept alive):', err);
    }

    // 2. Scene update (handles e.g. floor transition animation).
    try {
      perfMeter.measure('update', () => this._scenes.update(dt));
    } catch (err) {
      console.error(LOG.CORE, 'scene update threw (loop kept alive):', err);
    }

    try {
      perfMeter.measure('render', () => this._renderer.render(this._scenes, this._state));
    } catch (err) {
      console.error(LOG.CORE, 'render threw (loop kept alive):', err);
    }

    const work = performance.now() - workStart;
    perfMeter.endFrame(work);
    // Clamp single-frame spikes (e.g. floor generation) so they don't kick the
    // loop down to 30 FPS unnecessarily.
    this._frameEma += (Math.min(work, 40) - this._frameEma) * 0.1;
    if (this._frameEma > 28) this._targetMs = 1000 / 30;
    else if (this._frameEma < 20) this._targetMs = 1000 / 60;

    this._rafId = requestAnimationFrame(this._loop);
  }
}
