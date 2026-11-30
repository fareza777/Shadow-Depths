/**
 * Renderer — owns canvas + draws frames.
 *
 * Public surface:
 *   render(sceneManager, stateStore)  — called once per rAF by GameLoop.
 *   drawFloor(floor)                  — paint tiles with vision state.
 *   drawEntities(floor, player, time) — paint sprites with renderX/Y interp.
 *   drawText(...), drawRect(...), drawBar(...) — primitives for HUD.
 *
 * Camera model (v0.2):
 *   - Canvas is fixed portrait (CANVAS_WIDTH × CANVAS_HEIGHT) for predictable
 *     HUD layout. CSS scales it to viewport.
 *   - World (40 × 28 tiles) is BIGGER than the canvas → renderer applies a
 *     translate so the player is centered on screen and the world scrolls.
 *   - World-space draws (floor, items, entities, particles) use the camera
 *     translate. Screen-space draws (HUD primitives) do NOT.
 *
 * Tween: entity (x, y) snaps on action; renderX/Y interpolates toward it
 * at TIMING.moveTween. Renderer drives that interpolation here so Entity
 * stays pure data.
 */
import {
  GRID_WIDTH, GRID_HEIGHT, TILE_SIZE, TILE, COLOR, TIMING
} from '../config/constants.js';
import {
  Layout, prefersLeanCombatFx, syncLayoutFromWindow, viewportX, viewportY, viewportW, viewportH
} from '../config/layoutMetrics.js';
import { fillRect, strokeRect } from './SpriteRegistry.js';
import { drawBiomeWallCached, drawBiomeFloorCached, hasBiome, beginTileFrame } from './biomeTiles.js';
import { getAbyssPalette, drawBiomeDecorations } from './biomeBackdrop.js';
import { HAZARDS } from '../gameplay/hazards.js';
import { PRESSURE_TINT } from '../gameplay/biomeMechanics.js';
import { getStatusMeta } from '../combat/StatusEffects.js';
import { drawVectorNPC } from './npcArtVector.jsx';
import { drawVectorDecor, drawVectorFixture } from './furnishingArtVector.jsx';
import { drawVectorChest } from './dungeonChestsVector.jsx';
import { drawVectorStairsDown } from './dungeonStairsVector.jsx';
import { drawVectorDecorX } from './dungeonDecorExtVector.jsx';
import { perfMeter } from '../debug/PerfMeter.js';
import * as ThreatOverlay from './ThreatOverlay.js';
import { Haptics } from '../platform/haptics.js';

const ZOOM_PRESETS = [
  { label: '1.2×', value: 1.18 },
  { label: '1.5×', value: 1.48 },
  { label: '1.8×', value: 1.76 }
];

const REMOVED_ROOM_DECOR = new Set(['weapon_rack', 'alcove_urn', 'hanging_cage']);

export class Renderer {
  /**
   * @param {{
   *   canvas: HTMLCanvasElement,
   *   sprites: import('./SpriteRegistry.js').SpriteRegistry,
   *   cameraShake: import('./CameraShake.js').CameraShake,
   *   lighting: import('./LightingSystem.js').LightingSystem,
   *   particles: import('./ParticleSystem.js').ParticleSystem,
   *   eventBus: import('../core/EventBus.js').EventBus
   * }} deps
   */
  constructor({ canvas, sprites, cameraShake, lighting, particles, eventBus }) {
    this.canvas = canvas;
    syncLayoutFromWindow(canvas);
    this.ctx = canvas.getContext('2d', { alpha: false });
    // Smoothing ON: the entity/item/hero sprites are SVG rasters down-scaled
    // via drawImage and need bilinear filtering to stay clean. The legacy
    // pixel tiles are axis-aligned rects, so smoothing doesn't soften them.
    this.ctx.imageSmoothingEnabled = true;
    this.sprites = sprites;
    this.cameraShake = cameraShake;
    this.lighting = lighting;
    this.particles = particles;
    this.bus = eventBus;

    /** Camera offset in canvas pixels, applied to world-space draws. */
    this._camera = { x: 0, y: 0, zoom: Layout.portrait ? 1.48 : 1.25 };
    this._zoomPresetIdx = 1; // default Heroic 1.5×
    this._baseZoom = Layout.portrait ? 1.48 : 1.25;
    Layout.worldZoom = this._baseZoom;
    this._zoomPunch = { amount: 0, startedAt: 0, duration: 0 };
    this._lastTime = 0;
    /** @type {WeakMap<object, number>} entity → flash end timestamp (ms) */
    this._hitFlashes = new WeakMap();
    this._statusFlashes = new WeakMap();
    this._lunges = new WeakMap();
    this._attackFlashes = [];
    this._hitStopUntil = 0;
    this._leanCombatFx = prefersLeanCombatFx();
    this._tileBaseCache = null;
    this._entitySortCache = null;
    this._backdropCache = null;
    this._floorLayerCache = null;
    this._screenLayerCaches = new Map();

    this._resizeBound = this._fitToViewport.bind(this);
    window.addEventListener('resize', this._resizeBound);
    window.visualViewport?.addEventListener('resize', this._resizeBound);
    this._fitToViewport();

    // Game-feel: trigger camera shake on damage automatically.
    this.bus.on('entity:damaged', ({ amount, isCrit, entity }) => {
      if (!entity) return;
      const base = this._leanCombatFx
        ? (entity.kind === 'player' ? 3.5 : 1.5)
        : (entity.kind === 'player' ? 6 : 3);
      const px = Math.min(this._leanCombatFx ? 7 : 14, base + amount * (this._leanCombatFx ? 0.18 : 0.35));
      const duration = this._leanCombatFx && !isCrit
        ? Math.round(TIMING.cameraShakeShort * 0.55)
        : (isCrit ? TIMING.cameraShakeLong : TIMING.cameraShakeShort);
      this.cameraShake.trigger(px, duration);
      const until = performance.now() + (isCrit ? TIMING.hitFlash * 2 : TIMING.hitFlash);
      this._hitFlashes.set(entity, until);
      if (isCrit && entity.x != null && entity.y != null) {
        this.stampFloorDecal(entity.x, entity.y, 'slash');
      }
    });
    this.bus.on('entity:attacked', ({ attacker, target, isCrit, isMiss, kind, archetype }) => {
      if (!attacker || !target) return;
      // Attacker lunges forward even on miss; target recoils on hit.
      const dx = Math.sign((target.x ?? target.renderX) - (attacker.x ?? attacker.renderX));
      const dy = Math.sign((target.y ?? target.renderY) - (attacker.y ?? attacker.renderY));
      if (dx !== 0) attacker._facingX = dx;
      const now = performance.now();
      this._lunges.set(attacker, { dx, dy, px: isCrit ? 11 : 7, startedAt: now, duration: 145 });
      if (isMiss) return;
      this._lunges.set(target, { dx: dx * 0.75, dy: dy * 0.75, px: isCrit ? 8 : 4.5, startedAt: now + 28, duration: 125 });
      if (isCrit && !this._leanCombatFx) {
        Haptics.crit();
      } else if (attacker.kind === 'player') {
        Haptics.hit();
      }
      const elem = Renderer._weaponElementColor(attacker);
      this._attackFlashes.push({
        attacker,
        target,
        kind,
        archetype: archetype || null,
        isCrit,
        elemColor: elem,
        startedAt: now,
        duration: isCrit ? 245 : 175
      });
      const cap = this._leanCombatFx ? 8 : 16;
      if (this._attackFlashes.length > cap) this._attackFlashes.shift();
    });
    this.bus.on('entity:died', ({ entity }) => {
      if (!entity || entity.kind !== 'enemy') return;
      if (entity.x != null && entity.y != null) {
        this.stampFloorDecal(entity.x, entity.y, entity.defId?.startsWith('boss_') ? 'crater' : 'rubble');
      }
      if (this._leanCombatFx) return;
      const isBoss = entity.defId?.startsWith('boss_') || entity.defId?.startsWith('subboss_');
      if (isBoss) {
        this.triggerZoomPunch(0.06, 220);
        Haptics.heavy();
      }
    });
    this.bus.on('boss:intro', ({ name, subtitle, accent }) => {
      this._bossIntro = {
        name: name || 'ANCIENT GUARDIAN',
        subtitle: subtitle || 'THE SEAL BREAKS',
        accent: accent || '#d4be7a',
        startedAt: performance.now(),
        duration: 1900
      };
      Haptics.heavy();
    });
    this.bus.on('combat:parry', () => {
      Haptics.parry();
    });
    this.bus.on('combat:overdrive', () => {
      if (!this._leanCombatFx) this.triggerZoomPunch(0.06, 200);
      this.cameraShake.trigger(this._leanCombatFx ? 5 : 9, TIMING.cameraShakeLong);
      Haptics.heavy();
    });
    this.bus.on('combat:wallSlam', ({ x, y }) => {
      if (x != null && y != null) this.stampFloorDecal(x, y, 'crater');
      this.cameraShake.trigger(this._leanCombatFx ? 4 : 8, TIMING.cameraShakeShort);
      Haptics.heavy();
    });
    this.bus.on('combat:hazardSlam', ({ x, y }) => {
      if (x != null && y != null) this.stampFloorDecal(x, y, 'scorch');
      this.cameraShake.trigger(this._leanCombatFx ? 4 : 8, TIMING.cameraShakeShort);
      Haptics.heavy();
    });
    this.bus.on('crate:broken', ({ x, y, kind }) => {
      if (x != null && y != null) this.stampFloorDecal(x, y, kind === 'oil_barrel' ? 'scorch' : 'splinter');
      this.cameraShake.trigger(kind === 'oil_barrel' ? 8 : 3.5, TIMING.cameraShakeShort);
      if (kind === 'oil_barrel') Haptics.heavy();
      else Haptics.hit();
    });
    this.bus.on('entity:status', ({ entity, status }) => {
      if (!entity || !status) return;
      this._statusFlashes.set(entity, { status, until: performance.now() + 520 });
    });
  }

  destroy() {
    window.removeEventListener('resize', this._resizeBound);
    window.visualViewport?.removeEventListener('resize', this._resizeBound);
  }

  invalidateFloorCache() {
    this._tileBaseCache = null;
    this._backdropCache = null;
    this._floorLayerCache = null;
    this._screenLayerCaches?.clear();
    this._singleLayerCaches?.clear();
    this._singleRegionCaches?.clear();
  }

  // --- camera ---------------------------------------------------------
  /** Trigger a brief dynamic micro-zoom punch (0.04–0.09) on heavy impacts. */
  triggerZoomPunch(amount = 0.05, duration = 180) {
    if (this._leanCombatFx) return;
    this._zoomPunch = {
      amount: Math.max(this._zoomPunch?.amount || 0, amount),
      startedAt: performance.now(),
      duration
    };
  }

  /** Cycle camera zoom preset: 1.2× (Wide) → 1.5× (Heroic) → 1.8× (Close). */
  cycleZoom() {
    this._zoomPresetIdx = ((this._zoomPresetIdx ?? 1) + 1) % ZOOM_PRESETS.length;
    const preset = ZOOM_PRESETS[this._zoomPresetIdx];
    this._baseZoom = Layout.portrait ? preset.value : Math.max(1.05, preset.value - 0.22);
    Layout.worldZoom = this._baseZoom;
    this._floorLayerCache = null;
    Haptics.tap();
    return preset;
  }

  get zoomLabel() {
    return (ZOOM_PRESETS[this._zoomPresetIdx ?? 1] || ZOOM_PRESETS[1]).label;
  }

  _effectiveZoom() {
    const base = this._baseZoom || (Layout.portrait ? 1.48 : 1.25);
    const p = this._zoomPunch;
    if (!p || !p.amount || !p.duration) return base;
    const age = performance.now() - p.startedAt;
    if (age >= p.duration || age < 0) {
      this._zoomPunch.amount = 0;
      return base;
    }
    // Sharp punch-in over first 25%, smooth ease-out back to base.
    const t = age / p.duration;
    const curve = t < 0.25 ? (t / 0.25) : Math.pow(1 - (t - 0.25) / 0.75, 2);
    return base * (1 + p.amount * curve);
  }

  /**
   * Compute camera so the player is centered WITHIN the world viewport
   * rect (not the whole canvas). Supports heroic world zoom (`1.5×` default)
   * so heroes, foes, and 2.5D architecture fill the phone screen with presence.
   */
  setCameraFor(playerRenderX, playerRenderY) {
    const vx = viewportX();
    const vy = viewportY();
    const vw = viewportW();
    const vh = viewportH();
    const z = this._effectiveZoom();
    const worldW = GRID_WIDTH * TILE_SIZE * z;
    const worldH = GRID_HEIGHT * TILE_SIZE * z;
    let cx = vx + vw / 2 - (playerRenderX + 0.5) * TILE_SIZE * z;
    let cy = vy + vh / 2 - (playerRenderY + 0.5) * TILE_SIZE * z;
    cx = worldW <= vw
      ? vx + (vw - worldW) / 2
      : Math.max(vx + vw - worldW, Math.min(vx, cx));
    cy = worldH <= vh
      ? vy + (vh - worldH) / 2
      : Math.max(vy + vh - worldH, Math.min(vy, cy));
    this._camera = { x: Math.round(cx), y: Math.round(cy), zoom: z };
  }

  get camera() { return this._camera; }
  get leanCombatFx() { return this._leanCombatFx; }

  /**
   * Convert canvas pixel coord → world tile coord. Returns null if the
   * pixel is outside the world viewport (i.e. user tapped HUD or the
   * control band — those taps don't count as movement intents).
   */
  canvasToTile(canvasX, canvasY) {
    const vx = viewportX();
    const vy = viewportY();
    const vw = viewportW();
    const vh = viewportH();
    if (canvasX < vx || canvasX >= vx + vw) return null;
    if (canvasY < vy || canvasY >= vy + vh) return null;
    const z = this._camera.zoom || 1;
    return {
      x: Math.floor((canvasX - this._camera.x) / (TILE_SIZE * z)),
      y: Math.floor((canvasY - this._camera.y) / (TILE_SIZE * z))
    };
  }

  /** True if a canvas pixel sits inside the world viewport rect. */
  isInViewport(canvasX, canvasY) {
    const vx = viewportX();
    const vy = viewportY();
    const vw = viewportW();
    const vh = viewportH();
    return canvasX >= vx && canvasX < vx + vw
        && canvasY >= vy && canvasY < vy + vh;
  }

  // --- main entry -----------------------------------------------------
  render(sceneManager, _stateStore) {
    this._leanCombatFx = prefersLeanCombatFx();
    const now = performance.now();
    const dt = this._lastTime ? (now - this._lastTime) / 1000 : 0;
    this._lastTime = now;
    this._timeSec = now / 1000;

    perfMeter.measure('fxUpdate', () => {
      this.cameraShake.update(dt);
      this.particles.update(dt);
      this._attackFlashes = this._attackFlashes.filter((f) => now - f.startedAt < f.duration);
    });
    const shake = this.cameraShake.offset();

    // Establish the HiDPI base transform for this frame: everything below
    // draws in logical (CSS px) coordinates and the dpr scale maps them onto
    // the larger backing store. setTransform also flushes any leaked state.
    const ctx = this.ctx;
    const dpr = Layout.dpr || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;

    // Clear (logical dims — the dpr scale covers the full backing store).
    fillRect(ctx, 0, 0, Layout.canvasW, Layout.canvasH, COLOR.bg);

    // World pass — camera shake applies only to dungeon tiles / entities.
    ctx.save();
    ctx.translate(shake.x, shake.y);
    perfMeter.measure('world', () => sceneManager.render(this));
    ctx.save();
    ctx.beginPath();
    ctx.rect(viewportX(), viewportY(), viewportW(), viewportH());
    ctx.clip();
    perfMeter.measure('particles', () => this.particles.render(ctx, this._camera));
    ctx.restore();
    ctx.restore();

    // UI pass — fixed screen space (HUD + D-pad never shaken or clipped).
    this.beginScreenSpace();
    perfMeter.measure('ui', () => sceneManager.renderUI(this));
    if (this._bossIntro) this._renderBossIntro(this.ctx);
    // Top-most overlay (achievement toasts) — sits above every scene UI.
    if (typeof this.overlayRender === 'function') {
      try { this.overlayRender(this); } catch (err) { console.warn('[overlayRender]', err); }
    }
    perfMeter.render(this.ctx, Layout);
    this.endScreenSpace();
  }

  /** Reset transform for HUD / control-band draws (logical px, HiDPI-scaled). */
  beginScreenSpace() {
    this.ctx.save();
    const dpr = Layout.dpr || 1;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  endScreenSpace() {
    this.ctx.restore();
  }

  drawCachedScreenLayer(key, paint) {
    if (typeof paint !== 'function') return;
    const dpr = Layout.dpr || 1;
    const w = Layout.canvasW;
    const h = Layout.canvasH;
    const bw = Math.max(1, Math.round(w * dpr));
    const bh = Math.max(1, Math.round(h * dpr));
    let cache = this._screenLayerCaches.get(key);
    if (!cache || cache.canvas.width !== bw || cache.canvas.height !== bh) {
      const canvas = (typeof document !== 'undefined')
        ? document.createElement('canvas')
        : new OffscreenCanvas(bw, bh);
      canvas.width = bw;
      canvas.height = bh;
      const cctx = canvas.getContext('2d', { alpha: true });
      cctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cctx.clearRect(0, 0, w, h);
      const mainCtx = this.ctx;
      this.ctx = cctx;
      try {
        paint();
      } finally {
        this.ctx = mainCtx;
      }
      cache = { canvas };
      this._screenLayerCaches.set(key, cache);
      if (this._screenLayerCaches.size > 24) {
        const firstKey = this._screenLayerCaches.keys().next().value;
        this._screenLayerCaches.delete(firstKey);
      }
    }
    this._screenLayerCaches.delete(key);
    this._screenLayerCaches.set(key, cache);
    this.ctx.drawImage(cache.canvas, 0, 0, w, h);
  }

  /**
   * Single-slot full-screen layer cache — ALWAYS active across all quality levels
   * so static HUD/controls render once per turn and blit as 1 GPU quad at 60fps.
   */
  drawCachedScreenLayerOnce(slot, key, paint) {
    if (typeof paint !== 'function') return;
    const dpr = Layout.dpr || 1;
    const w = Layout.canvasW;
    const h = Layout.canvasH;
    const bw = Math.max(1, Math.round(w * dpr));
    const bh = Math.max(1, Math.round(h * dpr));
    if (!this._singleLayerCaches) this._singleLayerCaches = new Map();
    let entry = this._singleLayerCaches.get(slot);
    if (!entry) {
      const canvas = (typeof document !== 'undefined')
        ? document.createElement('canvas')
        : new OffscreenCanvas(bw, bh);
      entry = { canvas, ctx: null, key: null };
      this._singleLayerCaches.set(slot, entry);
    }
    if (entry.canvas.width !== bw || entry.canvas.height !== bh) {
      entry.canvas.width = bw;
      entry.canvas.height = bh;
      entry.key = null;
    }
    if (entry.key !== key) {
      const cctx = entry.ctx || (entry.ctx = entry.canvas.getContext('2d', { alpha: true }));
      cctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cctx.clearRect(0, 0, w, h);
      const mainCtx = this.ctx;
      this.ctx = cctx;
      try {
        paint();
      } finally {
        this.ctx = mainCtx;
      }
      entry.key = key;
    }
    this.ctx.drawImage(entry.canvas, 0, 0, w, h);
  }

  drawCachedScreenRegion(key, rect, paint) {
    if (typeof paint !== 'function' || !rect) {
      if (typeof paint === 'function') paint();
      return;
    }
    const dpr = Layout.dpr || 1;
    const x = Math.floor(rect.x || 0);
    const y = Math.floor(rect.y || 0);
    const w = Math.max(1, Math.ceil(rect.w || 1));
    const h = Math.max(1, Math.ceil(rect.h || 1));
    const bw = Math.max(1, Math.round(w * dpr));
    const bh = Math.max(1, Math.round(h * dpr));
    const cacheKey = `${key}|region:${x},${y},${w},${h}@${dpr}`;
    let cache = this._screenLayerCaches.get(cacheKey);
    if (!cache || cache.canvas.width !== bw || cache.canvas.height !== bh) {
      const canvas = (typeof document !== 'undefined')
        ? document.createElement('canvas')
        : new OffscreenCanvas(bw, bh);
      canvas.width = bw;
      canvas.height = bh;
      const cctx = canvas.getContext('2d', { alpha: true });
      cctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cctx.clearRect(0, 0, w, h);
      cctx.translate(-x, -y);
      const mainCtx = this.ctx;
      this.ctx = cctx;
      try {
        paint();
      } finally {
        this.ctx = mainCtx;
      }
      cache = { canvas };
      this._screenLayerCaches.set(cacheKey, cache);
      if (this._screenLayerCaches.size > 24) {
        const firstKey = this._screenLayerCaches.keys().next().value;
        this._screenLayerCaches.delete(firstKey);
      }
    }
    this._screenLayerCaches.delete(cacheKey);
    this._screenLayerCaches.set(cacheKey, cache);
    this.ctx.drawImage(cache.canvas, x, y, w, h);
  }

  /**
   * Single-slot tight region cache — reuses ONE persistent offscreen canvas
   * per UI slot (zero GPU texture allocation churn when stats/minimap update,
   * and zero transparent full-screen overdraw over the dungeon viewport).
   */
  drawCachedScreenRegionOnce(slot, key, rect, paint) {
    if (typeof paint !== 'function' || !rect) {
      if (typeof paint === 'function') paint();
      return;
    }
    const dpr = Layout.dpr || 1;
    const x = Math.floor(rect.x || 0);
    const y = Math.floor(rect.y || 0);
    const w = Math.max(1, Math.ceil(rect.w || 1));
    const h = Math.max(1, Math.ceil(rect.h || 1));
    const bw = Math.max(1, Math.round(w * dpr));
    const bh = Math.max(1, Math.round(h * dpr));
    if (!this._singleRegionCaches) this._singleRegionCaches = new Map();
    let entry = this._singleRegionCaches.get(slot);
    if (!entry) {
      const canvas = (typeof document !== 'undefined')
        ? document.createElement('canvas')
        : new OffscreenCanvas(bw, bh);
      entry = { canvas, ctx: null, key: null };
      this._singleRegionCaches.set(slot, entry);
    }
    if (entry.canvas.width !== bw || entry.canvas.height !== bh) {
      entry.canvas.width = bw;
      entry.canvas.height = bh;
      entry.key = null;
    }
    const fullKey = `${key}|${x},${y},${w},${h}@${dpr}`;
    if (entry.key !== fullKey) {
      const cctx = entry.ctx || (entry.ctx = entry.canvas.getContext('2d', { alpha: true }));
      cctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cctx.clearRect(0, 0, w, h);
      cctx.translate(-x, -y);
      const mainCtx = this.ctx;
      this.ctx = cctx;
      try {
        paint();
      } finally {
        this.ctx = mainCtx;
      }
      entry.key = fullKey;
    }
    this.ctx.drawImage(entry.canvas, x, y, w, h);
  }

  // --- world primitives ----------------------------------------------
  /**
   * Paint the dungeon floor with vision state. Applies camera offset.
   *
   * Architecture (Android 60 FPS):
   *   1. Static explored terrain (floor tiles, walls, 2.5D shadows, decor,
   *      stairs, hazards, interactables) is cached in ONE persistent offscreen
   *      bitmap with a 3-tile overscan margin, WITHOUT fog baked in.
   *   2. Walking inside already-explored rooms causes ZERO FBO clears and ZERO
   *      tile redraws (previously 265 drawImage + 1,076 fillRect per step!).
   *   3. Discovering new tiles paints ONLY the newly-explored tiles
   *      incrementally onto the existing cache canvas (no clearRect!).
   *   4. Dynamic fog-of-war (`explored && !visible`) is drawn live via
   *      scanline-merged horizontal rectangles (~18 fillRects total).
   *
   * @param {import('../world/Floor.js').Floor} floor
   * @param {{ renderX?:number, renderY?:number }} [player] — for torch glow
   */
  drawFloor(floor, player) {
    const ctx = this.ctx;
    const cam = this._camera;
    const z = cam.zoom || 1;
    const vx = viewportX();
    const vy = viewportY();
    const vw = viewportW();
    const vh = viewportH();
    const x0 = Math.max(0, Math.floor((vx - cam.x) / (TILE_SIZE * z)));
    const y0 = Math.max(0, Math.floor((vy - cam.y) / (TILE_SIZE * z)));
    const x1 = Math.min(floor.width - 1,
      Math.ceil((vx + vw - cam.x) / (TILE_SIZE * z)));
    const y1 = Math.min(floor.height - 1,
      Math.ceil((vy + vh - cam.y) / (TILE_SIZE * z)));

    const def = floor.definition || {};
    // Bake floor cache at exact integer 2× HD scale (80×80px per tile) so zoomed
    // 2.5D stonework, bevels, and shadows are razor-sharp with zero blur or seam boxes!
    const fScale = this._leanCombatFx ? 1 : 2;
    const staticKey = [
      floor.seed, floor.index, floor.renderRevision || 0,
      def.biomeId || '', def.type || '', fScale
    ].join('|');
    const visRev = floor.visibilityRevision || 0;
    const expRev = floor.exploredRevision || 0;
    let cache = this._floorLayerCache;
    const covers = cache && cache.floor === floor && cache.staticKey === staticKey
      && x0 >= cache.cx0 && y0 >= cache.cy0 && x1 <= cache.cx1 && y1 <= cache.cy1;

    if (!covers) {
      const PAD = 5;
      const cx0 = Math.max(0, x0 - PAD);
      const cy0 = Math.max(0, y0 - PAD);
      const cx1 = Math.min(floor.width - 1, x1 + PAD);
      const cy1 = Math.min(floor.height - 1, y1 + PAD);
      const sx = cx0 * TILE_SIZE;
      const sy = cy0 * TILE_SIZE;
      const width = (cx1 - cx0 + 1) * TILE_SIZE;
      const height = (cy1 - cy0 + 1) * TILE_SIZE;
      const bw = Math.max(1, Math.round(width * fScale));
      const bh = Math.max(1, Math.round(height * fScale));
      const canvas = cache?.canvas || ((typeof document !== 'undefined')
        ? document.createElement('canvas')
        : new OffscreenCanvas(bw, bh));
      if (canvas.width < bw) canvas.width = bw;
      if (canvas.height < bh) canvas.height = bh;
      const cctx = cache?.ctx || canvas.getContext('2d', { alpha: true });
      cctx.setTransform(fScale, 0, 0, fScale, 0, 0);
      cctx.clearRect(0, 0, canvas.width / fScale, canvas.height / fScale);
      cctx.imageSmoothingEnabled = true;
      cctx.translate(-sx, -sy);
      perfMeter.measure('floorLayer', () => {
        this._paintFloorWorldLayer(cctx, floor, null, cx0, cy0, cx1, cy1, {
          skipTorch: true,
          skipFog: true
        });
      });
      const totalCells = floor.width * floor.height;
      const paintedMask = (cache?.paintedMask && cache.paintedMask.length === totalCells)
        ? cache.paintedMask
        : new Uint8Array(totalCells);
      paintedMask.fill(0);
      if (floor.tiles) {
        for (let y = cy0; y <= cy1; y++) {
          const row = floor.tiles[y];
          const base = y * floor.width;
          for (let x = cx0; x <= cx1; x++) {
            if (row[x]?.explored) paintedMask[base + x] = 1;
          }
        }
      }
      cache = {
        floor, staticKey, canvas, ctx: cctx, sx, sy, cx0, cy0, cx1, cy1,
        width, height, fScale,
        paintedMask, lastVisRev: visRev, lastExpRev: expRev
      };
      this._floorLayerCache = cache;
    } else if (floor.tiles && (cache.lastVisRev !== visRev || cache.lastExpRev !== expRev)) {
      // Fast incremental reveal: scan only the cached window for newly-explored
      // tiles and paint ONLY those tiles directly onto cache.canvas (zero clear!).
      cache.lastVisRev = visRev;
      cache.lastExpRev = expRev;
      const newTiles = [];
      const mask = cache.paintedMask;
      const fw = floor.width;
      for (let y = cache.cy0; y <= cache.cy1; y++) {
        const row = floor.tiles[y];
        const base = y * fw;
        for (let x = cache.cx0; x <= cache.cx1; x++) {
          if (row[x]?.explored && !mask[base + x]) {
            newTiles.push(x, y);
            mask[base + x] = 1;
          }
        }
      }
      if (newTiles.length > 0) {
        const cctx = cache.ctx;
        const sc = cache.fScale || 1;
        cctx.setTransform(sc, 0, 0, sc, 0, 0);
        cctx.imageSmoothingEnabled = true;
        cctx.translate(-cache.sx, -cache.sy);
        perfMeter.measure('floorLayer', () => {
          this._paintIncrementalExploredTiles(cctx, floor, newTiles);
        });
      }
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(vx, vy, vw, vh);
    ctx.clip();
    this._drawCachedViewportBackdrop(ctx, def);
    ctx.translate(cam.x, cam.y);
    if (z !== 1) ctx.scale(z, z);
    const sc = cache.fScale || 1;
    ctx.drawImage(
      cache.canvas,
      0, 0, Math.round(cache.width * sc), Math.round(cache.height * sc),
      cache.sx, cache.sy, cache.width, cache.height
    );
    if (floor.tiles) this._drawLiveFogOverlay(ctx, floor, x0, y0, x1, y1);
    if (!this._leanCombatFx && floor.tiles) this._drawLiveRoomFlames(ctx, floor, x0, y0, x1, y1);
    ctx.restore();
    if (player) this._drawTorchGlowLive(ctx, floor, player, x0, y0, x1, y1);
    if (!this._leanCombatFx) this._drawBiomeWeather(ctx, def.biomeId || '', vx, vy, vw, vh);
  }

  /** Live animated flickering flames on visible wall sconces, braziers, and campfires (<0.08ms). */
  _drawLiveRoomFlames(ctx, floor, x0, y0, x1, y1) {
    const tSec = this._timeSec || 0;
    let drawn = 0;
    for (let y = y0; y <= y1; y++) {
      const row = floor.tiles[y];
      for (let x = x0; x <= x1; x++) {
        const t = row[x];
        if (!t || !t.visible) continue;
        const dk = t.decor?.kind;
        if (dk !== 'wall_torch' && dk !== 'brazier') continue;
        const cx = x * TILE_SIZE + TILE_SIZE * 0.5;
        const cy = y * TILE_SIZE + (dk === 'wall_torch' ? TILE_SIZE * 0.34 : TILE_SIZE * 0.44);
        const phase = tSec * 9.5 + x * 2.1 + y * 3.7;
        const fl = 0.86 + Math.sin(phase) * 0.16 + Math.sin(phase * 1.9) * 0.08;
        const sway = Math.sin(phase * 0.7) * 1.1;
        // Soft feathered warm flicker glow (fixed integer radius so _auraGrad is 100% cached!)
        const rHalo = 22;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.34 * fl;
        ctx.fillStyle = this._auraGrad(ctx, 'rgba(255, 165, 68, 0.9)', rHalo);
        ctx.beginPath();
        ctx.arc(0, 0, rHalo, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        ctx.save();
        // Outer amber flame tongue
        ctx.globalAlpha = 0.92;
        ctx.fillStyle = '#ff7a28';
        ctx.beginPath();
        ctx.moveTo(cx + sway, cy - 6.5 * fl);
        ctx.quadraticCurveTo(cx + 3.6, cy - 1.5, cx + 2.2, cy + 1.5);
        ctx.lineTo(cx - 2.2, cy + 1.5);
        ctx.quadraticCurveTo(cx - 3.6, cy - 1.5, cx + sway, cy - 6.5 * fl);
        ctx.fill();
        // Bright white-gold core
        ctx.fillStyle = '#fff0a8';
        ctx.beginPath();
        ctx.arc(cx + sway * 0.4, cy - 1.5, 1.7 * fl, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        if (++drawn >= 10) return;
      }
    }
  }

  /**
   * Stamp a permanent battle scar (slash gouge, rubble, scorch, crater, timber
   * splinters) directly onto the cached floor canvas — zero per-frame cost!
   */
  stampFloorDecal(tileX, tileY, kind = 'rubble') {
    const cache = this._floorLayerCache;
    if (!cache || !cache.ctx) return;
    if (tileX < cache.cx0 || tileX > cache.cx1 || tileY < cache.cy0 || tileY > cache.cy1) return;
    const cctx = cache.ctx;
    const sc = cache.fScale || 1;
    const cx = tileX * TILE_SIZE + TILE_SIZE / 2;
    const cy = tileY * TILE_SIZE + TILE_SIZE / 2;
    cctx.save();
    cctx.setTransform(sc, 0, 0, sc, 0, 0);
    cctx.translate(-cache.sx, -cache.sy);
    if (kind === 'scorch') {
      cctx.fillStyle = 'rgba(12, 8, 6, 0.45)';
      cctx.fillRect(cx - 12, cy - 10, 24, 20);
      cctx.fillStyle = 'rgba(220, 95, 35, 0.22)';
      cctx.fillRect(cx - 6, cy - 5, 12, 10);
    } else if (kind === 'crater') {
      cctx.fillStyle = 'rgba(8, 6, 12, 0.50)';
      cctx.fillRect(cx - 10, cy - 6, 20, 12);
      cctx.fillStyle = 'rgba(160, 150, 170, 0.25)';
      cctx.fillRect(cx - 12, cy + 5, 6, 3);
      cctx.fillRect(cx + 7, cy - 7, 5, 3);
    } else if (kind === 'splinter') {
      cctx.fillStyle = 'rgba(128, 88, 48, 0.55)';
      cctx.fillRect(cx - 9, cy - 3, 10, 2);
      cctx.fillRect(cx + 1, cy + 4, 8, 2);
      cctx.fillStyle = 'rgba(72, 46, 24, 0.55)';
      cctx.fillRect(cx - 4, cy + 2, 6, 2);
    } else if (kind === 'slash') {
      cctx.fillStyle = 'rgba(18, 12, 22, 0.35)';
      cctx.fillRect(cx - 8, cy - 2, 16, 2);
      cctx.fillStyle = 'rgba(212, 190, 122, 0.18)';
      cctx.fillRect(cx - 7, cy, 14, 1);
    } else {
      // rubble / dust after enemy defeat
      cctx.fillStyle = 'rgba(10, 8, 14, 0.34)';
      cctx.fillRect(cx - 7, cy + 4, 14, 6);
      cctx.fillStyle = 'rgba(140, 130, 150, 0.24)';
      cctx.fillRect(cx - 5, cy + 6, 3, 2);
      cctx.fillRect(cx + 3, cy + 5, 4, 2);
    }
    cctx.restore();
  }

  /**
   * Lightweight 12-particle biome atmosphere overlay (pure fillRects, 0 GC,
   * < 0.15ms on mobile GPUs) so every biome feels unmistakably alive.
   */
  _drawBiomeWeather(ctx, biomeId, vx, vy, vw, vh) {
    const t = this._timeSec || 0;
    ctx.save();
    ctx.beginPath();
    ctx.rect(vx, vy, vw, vh);
    ctx.clip();
    const count = 12;
    if (biomeId === 'frozen_halls') {
      ctx.fillStyle = '#dceaff';
      for (let i = 0; i < count; i++) {
        const px = vx + ((i * 53 + Math.sin(t * 0.9 + i) * 24 + t * 8) % vw + vw) % vw;
        const py = vy + ((i * 71 + t * (22 + (i % 3) * 8)) % vh);
        ctx.globalAlpha = 0.22 + (i % 3) * 0.1;
        const sz = (i % 3 === 0) ? 2.5 : 1.5;
        ctx.fillRect(px, py, sz, sz);
      }
    } else if (biomeId === 'magma_foundry') {
      for (let i = 0; i < count; i++) {
        const px = vx + ((i * 61 + Math.sin(t * 1.4 + i * 2) * 18) % vw + vw) % vw;
        const py = vy + vh - (((i * 83 + t * (28 + (i % 4) * 9)) % vh));
        ctx.globalAlpha = 0.32 + (i % 3) * 0.12;
        ctx.fillStyle = i % 2 === 0 ? '#ff9440' : '#ffe082';
        ctx.fillRect(px, py, 2, 2);
      }
    } else if (biomeId === 'sun_cursed_sands') {
      ctx.fillStyle = '#e8c488';
      for (let i = 0; i < count; i++) {
        const px = vx + ((i * 67 + t * (55 + (i % 3) * 18)) % vw);
        const py = vy + ((i * 59 + t * 12) % vh);
        ctx.globalAlpha = 0.18 + (i % 3) * 0.06;
        ctx.fillRect(px, py, 8 + (i % 3) * 4, 1);
      }
    } else if (biomeId === 'drowned_catacombs') {
      ctx.fillStyle = '#8ad8e0';
      for (let i = 0; i < count; i++) {
        const px = vx + ((i * 47 + 19) % vw);
        const py = vy + ((i * 79 + t * (62 + (i % 3) * 18)) % vh);
        ctx.globalAlpha = 0.24;
        ctx.fillRect(px, py, 1, 6);
      }
    } else if (biomeId === 'sunken_forest') {
      ctx.fillStyle = '#b4f088';
      for (let i = 0; i < count; i++) {
        const px = vx + ((i * 59 + Math.sin(t * 0.7 + i) * 20) % vw + vw) % vw;
        const py = vy + vh - (((i * 67 + t * (12 + (i % 3) * 4)) % vh));
        ctx.globalAlpha = 0.24 + (i % 2) * 0.12;
        ctx.fillRect(px, py, 2, 2);
      }
    } else {
      // Crypts / Bone Garden / Iron Stronghold / Mirror Vaults / Void: subtle dust motes.
      ctx.fillStyle = biomeId === 'void_sanctum' ? '#c898ff' : '#d4be7a';
      for (let i = 0; i < 8; i++) {
        const px = vx + ((i * 73 + t * 6 + Math.sin(t * 0.6 + i) * 14) % vw + vw) % vw;
        const py = vy + ((i * 89 + Math.cos(t * 0.5 + i) * 16) % vh + vh) % vh;
        ctx.globalAlpha = 0.16 + (i % 3) * 0.05;
        ctx.fillRect(px, py, 1.5, 1.5);
      }
    }
    ctx.restore();
  }

  /**
   * Bake warm/biome-colored environmental point-light pools around wall torches,
   * braziers, stairs, forges, and campfires ONCE into the floor cache canvas.
   */
  _paintEnvLights(ctx, floor, x0, y0, x1, y1) {
    if (!floor?.tiles) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let y = y0; y <= y1; y++) {
      const row = floor.tiles[y];
      for (let x = x0; x <= x1; x++) {
        const t = row[x];
        if (!t || !t.explored) continue;
        let col = null;
        let radius = TILE_SIZE * 1.45;
        if (t.decor?.kind === 'wall_torch' || t.decor?.kind === 'brazier') {
          col = 'rgba(255, 178, 86, 0.22)';
          radius = TILE_SIZE * 1.55;
        } else if (t.type === TILE.STAIRS_DOWN) {
          col = 'rgba(130, 190, 255, 0.20)';
          radius = TILE_SIZE * 1.65;
        } else if (t.interact && !t.interact.used) {
          if (t.interact.kind === 'forge' || t.interact.kind === 'rest_alcove') {
            col = 'rgba(255, 152, 72, 0.24)';
            radius = TILE_SIZE * 1.8;
          } else if (t.interact.kind === 'merchant' || t.interact.kind === 'shrine') {
            col = 'rgba(232, 198, 120, 0.18)';
            radius = TILE_SIZE * 1.4;
          }
        }
        if (!col) continue;
        const cx = x * TILE_SIZE + TILE_SIZE / 2;
        const cy = y * TILE_SIZE + TILE_SIZE / 2;
        const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, radius);
        g.addColorStop(0, col);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
      }
    }
    ctx.restore();
  }

  /** Cinematic non-blocking 1.9s letterbox card on Boss discovery. */
  _renderBossIntro(ctx) {
    const b = this._bossIntro;
    if (!b) return;
    const age = performance.now() - b.startedAt;
    if (age >= b.duration) {
      this._bossIntro = null;
      return;
    }
    const fadeIn = Math.min(1, age / 220);
    const fadeOut = Math.min(1, (b.duration - age) / 420);
    const alpha = Math.max(0, Math.min(fadeIn, fadeOut));
    const w = Layout.canvasW;
    const midY = viewportY() + viewportH() * 0.34;
    const bandH = 74;
    ctx.save();
    ctx.globalAlpha = alpha;
    // Top & bottom subtle cinematic letterbox bars inside viewport
    ctx.fillStyle = 'rgba(4, 3, 8, 0.88)';
    ctx.fillRect(0, midY - bandH / 2, w, bandH);
    ctx.fillStyle = b.accent;
    ctx.fillRect(24, midY - bandH / 2, w - 48, 2);
    ctx.fillRect(24, midY + bandH / 2 - 2, w - 48, 2);
    this.drawText('⚔  BOSS ENCOUNTER  ⚔', w / 2, midY - 24, {
      size: 11, bold: true, align: 'center', color: b.accent,
      family: '"Inconsolata", "Courier New", monospace'
    });
    this.drawText(String(b.name).toUpperCase(), w / 2, midY - 6, {
      size: 20, bold: true, align: 'center', color: '#fff5d0',
      family: '"Cinzel", "Times New Roman", serif', engraved: true
    });
    this.drawText(b.subtitle, w / 2, midY + 17, {
      size: 11, italic: true, align: 'center', color: '#c8bda8',
      family: '"IM Fell English", Georgia, serif'
    });
    ctx.restore();
  }

  static _weaponElementColor(attacker) {
    const aff = attacker?.weapon?.def?.affixes;
    const id = `${attacker?.weapon?.id || ''} ${aff?.prefix || ''} ${aff?.suffix || ''}`.toLowerCase();
    if (/fire|ember|flame|scorch|burn|ash/.test(id)) return '#ff7a38';
    if (/frost|ice|rime|cold|chill/.test(id)) return '#78c4ff';
    if (/venom|poison|rot|blight/.test(id)) return '#6ad878';
    if (/void|shadow|null|eclipse/.test(id)) return '#c080ff';
    return null;
  }

  /**
   * Scanline-merged dynamic fog-of-war: paints all `explored && !visible` tiles
   * in the visible viewport using ~18-25 merged horizontal fillRects (zero FBO
   * clears, zero cache rebuilds on player movement!).
   */
  _drawLiveFogOverlay(ctx, floor, x0, y0, x1, y1) {
    ctx.fillStyle = this._leanCombatFx ? 'rgba(22, 14, 20, 0.34)' : 'rgba(14, 11, 22, 0.40)';
    for (let y = y0; y <= y1; y++) {
      const row = floor.tiles[y];
      let runStart = -1;
      for (let x = x0; x <= x1; x++) {
        const t = row[x];
        const isDim = !!(t && t.explored && !t.visible);
        if (isDim) {
          if (runStart < 0) runStart = x;
        } else if (runStart >= 0) {
          ctx.fillRect(runStart * TILE_SIZE, y * TILE_SIZE, (x - runStart) * TILE_SIZE, TILE_SIZE);
          runStart = -1;
        }
      }
      if (runStart >= 0) {
        ctx.fillRect(runStart * TILE_SIZE, y * TILE_SIZE, (x1 - runStart + 1) * TILE_SIZE, TILE_SIZE);
      }
    }
  }

  /**
   * Incrementally paint ONLY newly-explored tiles onto the persistent floor
   * cache canvas (plus 2.5D wall shadows onto adjacent explored floors).
   * @param {CanvasRenderingContext2D} ctx
   * @param {object} floor
   * @param {number[]} coords flat [x0, y0, x1, y1, ...]
   */
  _paintIncrementalExploredTiles(ctx, floor, coords) {
    beginTileFrame(32);
    const def = floor.definition || {};
    const tileOpts = {
      wallLit: def.wallPalette?.[0] || COLOR.wallLit,
      wallDim: def.wallPalette?.[1] || COLOR.wallDim,
      floorLit: def.floorPalette?.[0] || COLOR.floorLit,
      floorDim: def.floorPalette?.[1] || COLOR.floorDim,
      biomeId: def.biomeId || ''
    };
    const isWalkSurface = (type) =>
      type === TILE.FLOOR || type === TILE.DOOR
      || type === TILE.STAIRS_DOWN || type === TILE.STAIRS_UP;
    const adjFloorAt = (ax, ay) => {
      const nt = floor.tileAt(ax, ay);
      return !!(nt && isWalkSurface(nt.type));
    };
    const biomeId = tileOpts.biomeId;
    const useBiome = !!biomeId && hasBiome(biomeId);

    // Pass 1: base floor / void tiles + shadows cast onto them by already-explored adjacent walls.
    const tileDpr = this._leanCombatFx ? 1 : 2;
    for (let i = 0; i < coords.length; i += 2) {
      const x = coords[i], y = coords[i + 1];
      const t = floor.tiles[y][x];
      const tx = x * TILE_SIZE, ty = y * TILE_SIZE;
      if (t.type === TILE.WALL) continue;
      if (t.type === TILE.VOID) {
        this.sprites.draw('tile_void', ctx, tx, ty, {
          tileX: x, tileY: y, ...tileOpts, explored: true, dim: false, lean: this._leanCombatFx
        });
        continue;
      }
      const opts = { dim: false, tileX: x, tileY: y, ...tileOpts };
      if (useBiome) drawBiomeFloorCached(ctx, tx, ty, TILE_SIZE, x, y, biomeId, tileDpr);
      else if (t.type === TILE.FLOOR) this.sprites.draw('tile_floor', ctx, tx, ty, opts);
      if (t.type === TILE.STAIRS_UP) this.sprites.draw('tile_stairs_up', ctx, tx, ty, opts);
      else if (t.type === TILE.DOOR) {
        this.sprites.draw(t.door?.locked ? 'tile_door_locked' : 'tile_door', ctx, tx, ty, opts);
      }
      // Cast 2.5D shadows from already-explored neighboring walls onto this new floor tile.
      const north = floor.tileAt(x, y - 1);
      if (north && north.type === TILE.WALL && north.explored) {
        fillRect(ctx, tx, ty, TILE_SIZE, 3, 'rgba(0,0,0,0.44)');
        fillRect(ctx, tx, ty + 3, TILE_SIZE, 4, 'rgba(0,0,0,0.22)');
        fillRect(ctx, tx, ty + 7, TILE_SIZE, 4, 'rgba(0,0,0,0.09)');
      }
      const west = floor.tileAt(x - 1, y);
      if (west && west.type === TILE.WALL && west.explored) {
        fillRect(ctx, tx, ty, 3, TILE_SIZE, 'rgba(0,0,0,0.28)');
        fillRect(ctx, tx + 3, ty, 3, TILE_SIZE, 'rgba(0,0,0,0.11)');
      }
      const east = floor.tileAt(x + 1, y);
      if (east && east.type === TILE.WALL && east.explored) {
        fillRect(ctx, tx + TILE_SIZE - 3, ty, 3, TILE_SIZE, 'rgba(0,0,0,0.24)');
      }
    }

    // Pass 2: newly-explored walls + their 2.5D bevels and cast shadows onto adjacent explored floors.
    for (let i = 0; i < coords.length; i += 2) {
      const x = coords[i], y = coords[i + 1];
      const t = floor.tiles[y][x];
      if (t.type !== TILE.WALL) continue;
      const tx = x * TILE_SIZE, ty = y * TILE_SIZE;
      const adj = {
        n: adjFloorAt(x, y - 1),
        s: adjFloorAt(x, y + 1),
        e: adjFloorAt(x + 1, y),
        w: adjFloorAt(x - 1, y)
      };
      if (useBiome) drawBiomeWallCached(ctx, tx, ty, TILE_SIZE, x, y, biomeId, tileDpr);
      else this.sprites.draw('tile_wall', ctx, tx, ty, { dim: false, tileX: x, tileY: y, ...tileOpts, adjFloor: adj });
      if (adj.s) {
        fillRect(ctx, tx, ty + TILE_SIZE - 5, TILE_SIZE, 3, 'rgba(0,0,0,0.42)');
        fillRect(ctx, tx, ty + TILE_SIZE - 2, TILE_SIZE, 2, 'rgba(0,0,0,0.72)');
        fillRect(ctx, tx, ty, TILE_SIZE, 1.5, 'rgba(220,204,185,0.22)');
        const southTile = floor.tileAt(x, y + 1);
        if (southTile && southTile.explored) {
          const sy = ty + TILE_SIZE;
          fillRect(ctx, tx, sy, TILE_SIZE, 3, 'rgba(0,0,0,0.44)');
          fillRect(ctx, tx, sy + 3, TILE_SIZE, 4, 'rgba(0,0,0,0.22)');
          fillRect(ctx, tx, sy + 7, TILE_SIZE, 4, 'rgba(0,0,0,0.09)');
        }
      }
      if (adj.n) fillRect(ctx, tx, ty, TILE_SIZE, 2, 'rgba(215,198,175,0.28)');
      if (adj.e) {
        const eastTile = floor.tileAt(x + 1, y);
        if (eastTile && eastTile.explored) {
          fillRect(ctx, tx + TILE_SIZE, ty, 3, TILE_SIZE, 'rgba(0,0,0,0.28)');
          fillRect(ctx, tx + TILE_SIZE + 3, ty, 3, TILE_SIZE, 'rgba(0,0,0,0.11)');
        }
      }
      if (adj.w) {
        const westTile = floor.tileAt(x - 1, y);
        if (westTile && westTile.explored) {
          fillRect(ctx, tx - 3, ty, 3, TILE_SIZE, 'rgba(0,0,0,0.24)');
        }
      }
    }

    // Pass 3: stairs, hazards, decor, interactables, ambient zones on the new tiles only.
    for (let i = 0; i < coords.length; i += 2) {
      const x = coords[i], y = coords[i + 1];
      this._drawDynamicStairs(ctx, floor, x, y, x, y, true);
      this._drawHazards(ctx, floor, x, y, x, y, true);
      this._drawRoomDecor(ctx, floor, x, y, x, y, true);
      this._drawFloorInteracts(ctx, floor, x, y, x, y, true);
      if (!this._leanCombatFx) {
        this._drawAmbientZones(ctx, floor, x, y, x, y, true);
        this._paintEnvLights(ctx, floor, x, y, x, y);
      }
    }
    this._drawSpecialFloorMotif(ctx, floor);
  }

  _paintFloorViewport(ctx, floor, player, x0, y0, x1, y1, opts = {}) {
    const cam = this._camera;
    ctx.save();
    // Clip to viewport rect so world pixels can never spill into HUD or
    // control band areas. Then translate by camera offset.
    const vx = viewportX();
    const vy = viewportY();
    const vw = viewportW();
    const vh = viewportH();
    ctx.beginPath();
    ctx.rect(vx, vy, vw, vh);
    ctx.clip();
    this._drawCachedViewportBackdrop(ctx, floor.definition || {});
    ctx.translate(cam.x, cam.y);
    this._paintFloorWorldLayer(ctx, floor, player, x0, y0, x1, y1, opts);
    ctx.restore();
  }

  _paintFloorWorldLayer(ctx, floor, player, x0, y0, x1, y1, opts = {}) {
    const skipFog = !!opts.skipFog;
    // Paint tiles directly onto the 2× HD floor cache (avoiding the old 1× _tileBaseCache
    // downscale that made zoomed stonework blurry and created seam mismatches).
    this._paintTileBase(ctx, floor, x0, y0, x1, y1, skipFog);

    // Revealed traps (drawn over floor, under entities/motif).
    this._drawDynamicStairs(ctx, floor, x0, y0, x1, y1, skipFog);
    if (!opts.skipHazards) this._drawHazards(ctx, floor, x0, y0, x1, y1, skipFog);
    this._drawRoomDecor(ctx, floor, x0, y0, x1, y1, skipFog);
    this._drawFloorInteracts(ctx, floor, x0, y0, x1, y1, skipFog);
    if (!this._leanCombatFx) this._drawAmbientZones(ctx, floor, x0, y0, x1, y1, skipFog);

    // Special floor centerpiece (REST campfire / VAULT chest motif).
    this._drawSpecialFloorMotif(ctx, floor);
    // Bake multi-source environmental light pools once into the floor cache.
    if (!this._leanCombatFx) this._paintEnvLights(ctx, floor, x0, y0, x1, y1);

    if (player && !opts.skipTorch) {
      this._drawTorchGlow(ctx, floor, player, x0, y0, x1, y1);
    }
  }

  /** Lean path: torch after cached floor so walking does not bust the layer. */
  _drawTorchGlowLive(ctx, floor, player, x0, y0, x1, y1) {
    const cam = this._camera;
    const z = cam.zoom || 1;
    ctx.save();
    ctx.beginPath();
    ctx.rect(viewportX(), viewportY(), viewportW(), viewportH());
    ctx.clip();
    ctx.translate(cam.x, cam.y);
    if (z !== 1) ctx.scale(z, z);
    this._drawTorchGlow(ctx, floor, player, x0, y0, x1, y1);
    ctx.restore();
  }

  _drawCachedTileBase(ctx, floor, x0, y0, x1, y1, skipFog = false) {
    const sx = x0 * TILE_SIZE;
    const sy = y0 * TILE_SIZE;
    const width = (x1 - x0 + 1) * TILE_SIZE;
    const height = (y1 - y0 + 1) * TILE_SIZE;
    const def = floor.definition || {};
    const key = [
      floor.seed, floor.index, floor.renderRevision || 0,
      skipFog ? (floor.exploredRevision || 0) : (floor.visibilityRevision || 0),
      skipFog ? 1 : 0,
      x0, y0, x1, y1,
      def.biomeId || '', (def.wallPalette || []).join(','),
      (def.floorPalette || []).join(',')
    ].join('|');
    let cache = this._tileBaseCache;
    if (!cache || cache.floor !== floor || cache.key !== key
        || cache.canvas.width < width || cache.canvas.height < height) {
      const canvas = cache?.canvas || ((typeof document !== 'undefined')
        ? document.createElement('canvas')
        : new OffscreenCanvas(width, height));
      if (canvas.width < width) canvas.width = width;
      if (canvas.height < height) canvas.height = height;
      const cctx = cache?.ctx || canvas.getContext('2d', { alpha: true });
      cctx.setTransform(1, 0, 0, 1, 0, 0);
      cctx.clearRect(0, 0, canvas.width, canvas.height);
      cctx.imageSmoothingEnabled = true;
      cctx.translate(-sx, -sy);
      perfMeter.measure('tileCache', () => this._paintTileBase(cctx, floor, x0, y0, x1, y1, skipFog));
      cache = { floor, key, canvas, ctx: cctx };
      this._tileBaseCache = cache;
    }
    ctx.drawImage(cache.canvas, sx, sy);
  }

  _paintTileBase(ctx, floor, x0, y0, x1, y1, skipFog = false) {
    // Each biome uses at most 32 compact tile variants (16 floor + 16 wall),
    // so baking all 32 in a single pass takes ~1ms once per biome and makes
    // every subsequent tile draw a pure bitmap blit.
    beginTileFrame(32);

    const def = floor.definition || {};
    const tileOpts = {
      wallLit: def.wallPalette?.[0] || COLOR.wallLit,
      wallDim: def.wallPalette?.[1] || COLOR.wallDim,
      floorLit: def.floorPalette?.[0] || COLOR.floorLit,
      floorDim: def.floorPalette?.[1] || COLOR.floorDim,
      biomeId: def.biomeId || ''
    };
    const isWalkSurface = (type) =>
      type === TILE.FLOOR || type === TILE.DOOR
      || type === TILE.STAIRS_DOWN || type === TILE.STAIRS_UP;
    const adjFloorAt = (ax, ay) => {
      const nt = floor.tileAt(ax, ay);
      return !!(nt && isWalkSurface(nt.type));
    };
    const toPx = (g) => g * TILE_SIZE;
    const biomeId = tileOpts.biomeId;
    const useBiome = !!biomeId && hasBiome(biomeId);
    const tileDpr = this._leanCombatFx ? 1 : 2;

    // Leave unexplored space transparent so the crisp biome abyss backdrop shows cleanly
    // around explored rooms without hard rectangular dark cutout boxes!
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const t = floor.tiles[y][x];
        if (t.type !== TILE.VOID || !t.explored) continue;
        const tx = toPx(x);
        const ty = toPx(y);
        this.sprites.draw('tile_void', ctx, tx, ty, {
          tileX: x, tileY: y, ...tileOpts,
          explored: t.explored,
          dim: skipFog ? false : !t.visible,
          lean: this._leanCombatFx
        });
      }
    }

    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const t = floor.tiles[y][x];
        if (!t.explored) continue;
        const dim = skipFog ? false : !t.visible;
        const opts = { dim, tileX: x, tileY: y, ...tileOpts };
        const tx = toPx(x);
        const ty = toPx(y);
        if (t.type === TILE.VOID || t.type === TILE.WALL) continue;
        switch (t.type) {
          case TILE.FLOOR:
            if (useBiome) drawBiomeFloorCached(ctx, tx, ty, TILE_SIZE, x, y, biomeId, tileDpr);
            else this.sprites.draw('tile_floor', ctx, tx, ty, opts);
            break;
          case TILE.STAIRS_DOWN:
            if (useBiome) drawBiomeFloorCached(ctx, tx, ty, TILE_SIZE, x, y, biomeId, tileDpr);
            break;
          case TILE.STAIRS_UP:
            if (useBiome) drawBiomeFloorCached(ctx, tx, ty, TILE_SIZE, x, y, biomeId, tileDpr);
            this.sprites.draw('tile_stairs_up', ctx, tx, ty, opts);
            break;
          case TILE.DOOR:
            if (useBiome) drawBiomeFloorCached(ctx, tx, ty, TILE_SIZE, x, y, biomeId, tileDpr);
            this.sprites.draw(t.door?.locked ? 'tile_door_locked' : 'tile_door', ctx, tx, ty, opts);
            break;
          default: break;
        }
        if (dim) Renderer._applyFog(ctx, tx, ty, this._leanCombatFx);
      }
    }

    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const t = floor.tiles[y][x];
        if (t.type !== TILE.WALL || !t.explored) continue;
        const dim = skipFog ? false : !t.visible;
        const opts = {
          dim, tileX: x, tileY: y, ...tileOpts,
          adjFloor: {
            n: adjFloorAt(x, y - 1),
            s: adjFloorAt(x, y + 1),
            e: adjFloorAt(x + 1, y),
            w: adjFloorAt(x - 1, y)
          }
        };
        const tx = toPx(x);
        const ty = toPx(y);
        if (useBiome) drawBiomeWallCached(ctx, tx, ty, TILE_SIZE, x, y, biomeId, tileDpr);
        else this.sprites.draw('tile_wall', ctx, tx, ty, opts);

        // 2.5D architectural depth: top bevel, recessed wall base, and cast AO shadow on adjacent floor.
        if (opts.adjFloor.s) {
          // Carved lower plinth / front-face bevel on south-facing wall edge.
          fillRect(ctx, tx, ty + TILE_SIZE - 5, TILE_SIZE, 3, 'rgba(0,0,0,0.42)');
          fillRect(ctx, tx, ty + TILE_SIZE - 2, TILE_SIZE, 2, 'rgba(0,0,0,0.72)');
          // Warm top rim highlight catching candlelight.
          fillRect(ctx, tx, ty, TILE_SIZE, 1.5, 'rgba(220,204,185,0.22)');
          // Soft 2.5D drop shadow onto the walkable floor tile directly below.
          const southTile = floor.tileAt(x, y + 1);
          if (southTile && southTile.explored) {
            const sy = ty + TILE_SIZE;
            fillRect(ctx, tx, sy, TILE_SIZE, 3, 'rgba(0,0,0,0.44)');
            fillRect(ctx, tx, sy + 3, TILE_SIZE, 4, 'rgba(0,0,0,0.22)');
            fillRect(ctx, tx, sy + 7, TILE_SIZE, 4, 'rgba(0,0,0,0.09)');
          }
        }
        if (opts.adjFloor.n) {
          fillRect(ctx, tx, ty, TILE_SIZE, 2, 'rgba(215,198,175,0.28)');
        }
        if (opts.adjFloor.e) {
          const eastTile = floor.tileAt(x + 1, y);
          if (eastTile && eastTile.explored) {
            fillRect(ctx, tx + TILE_SIZE, ty, 3, TILE_SIZE, 'rgba(0,0,0,0.28)');
            fillRect(ctx, tx + TILE_SIZE + 3, ty, 3, TILE_SIZE, 'rgba(0,0,0,0.11)');
          }
        }
        if (opts.adjFloor.w) {
          const westTile = floor.tileAt(x - 1, y);
          if (westTile && westTile.explored) {
            fillRect(ctx, tx - 3, ty, 3, TILE_SIZE, 'rgba(0,0,0,0.24)');
          }
        }
        if (dim) Renderer._applyFog(ctx, tx, ty, this._leanCombatFx);
      }
    }
  }

  _drawDynamicStairs(ctx, floor, x0, y0, x1, y1, skipFog = false) {
    const def = floor.definition || {};
    const down = floor.stairsDown;
    if (!down || down.x < x0 || down.x > x1 || down.y < y0 || down.y > y1) return;
    const t = floor.tileAt(down.x, down.y);
    if (!t?.explored) return;
    this._drawStairsDownFixture(ctx, down.x * TILE_SIZE + TILE_SIZE / 2,
      down.y * TILE_SIZE + TILE_SIZE / 2, TILE_SIZE, this._timeSec || 0, def);
    if (!skipFog && !t.visible) Renderer._applyFog(ctx, down.x * TILE_SIZE, down.y * TILE_SIZE, this._leanCombatFx);
  }

  /**
   * Decorative centerpiece for special floor types. Drawn in world space
   * (inside the camera-translated viewport). Pure cosmetics — gameplay is
   * already differentiated by enemy/item spawn rules.
   */
  _drawSpecialFloorMotif(ctx, floor) {
    const def = floor.definition || {};
    if (def.type !== 'rest' && def.type !== 'vault' && def.type !== 'forge') return;
    const t = this._timeSec || 0;
    // Forge centerpiece sits on its solid anvil tile (revealed once explored);
    // rest/vault motifs stay on the entry tile.
    let anchor = floor.stairsUp;
    if (def.type === 'forge' && floor.forgeAnvil) {
      const at = floor.tileAt?.(floor.forgeAnvil.x, floor.forgeAnvil.y);
      if (!at || !at.explored) return;
      anchor = floor.forgeAnvil;
    }
    if (!anchor) return;
    const cx = anchor.x * TILE_SIZE + TILE_SIZE / 2;
    const cy = anchor.y * TILE_SIZE + TILE_SIZE / 2;

    if (def.type === 'rest' || def.type === 'forge') {
      if (def.type === 'forge') {
        this._drawForgeFixture(ctx, cx, cy, TILE_SIZE, t, def);
        return;
      }
      // Forge sanctuary — an anvil/ember shrine where the Veiled Smith appears.
      ctx.save();
      // Glow halo
      const glow = ctx.createRadialGradient(cx, cy, 4, cx, cy, TILE_SIZE * 1.6);
      glow.addColorStop(0, 'rgba(255, 160, 80, 0.42)');
      glow.addColorStop(1, 'rgba(255, 160, 80, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(cx - TILE_SIZE * 2, cy - TILE_SIZE * 2, TILE_SIZE * 4, TILE_SIZE * 4);
      if (def.type === 'forge') {
        ctx.fillStyle = '#4a4a54';
        ctx.fillRect(cx - 13, cy + 3, 26, 5);
        ctx.fillRect(cx - 8, cy + 8, 16, 5);
        ctx.fillStyle = '#c0b8a0';
        ctx.fillRect(cx - 10, cy + 2, 20, 1);
      } else {
        ctx.fillStyle = '#3a1f12';
        ctx.fillRect(cx - 10, cy + 6, 20, 4);
        ctx.fillStyle = '#5a3420';
        ctx.fillRect(cx - 8, cy + 4, 16, 2);
      }
      // Flame body
      const flicker = 0.85 + Math.sin(t * 6.7) * 0.12 + Math.sin(t * 13.1) * 0.05;
      const fh = 14 * flicker;
      ctx.fillStyle = '#ff7040';
      ctx.beginPath();
      ctx.moveTo(cx, cy - fh);
      ctx.quadraticCurveTo(cx + 6, cy - fh * 0.3, cx + 4, cy + 2);
      ctx.lineTo(cx - 4, cy + 2);
      ctx.quadraticCurveTo(cx - 6, cy - fh * 0.3, cx, cy - fh);
      ctx.fill();
      ctx.fillStyle = '#ffd070';
      ctx.beginPath();
      ctx.moveTo(cx, cy - fh * 0.7);
      ctx.quadraticCurveTo(cx + 3, cy - fh * 0.2, cx + 2, cy + 1);
      ctx.lineTo(cx - 2, cy + 1);
      ctx.quadraticCurveTo(cx - 3, cy - fh * 0.2, cx, cy - fh * 0.7);
      ctx.fill();
      // Rising sparks
      ctx.fillStyle = '#ffe890';
      for (let i = 0; i < 5; i++) {
        const phase = (t * (1.4 + i * 0.3) + i * 1.1) % 2;
        const sx = cx + Math.sin(t * 2 + i) * 6;
        const sy = cy - 4 - phase * 18;
        const a = Math.max(0, 1 - phase / 2);
        ctx.globalAlpha = a * 0.8;
        ctx.fillRect(sx, sy, 1, 1);
      }
      ctx.restore();
    } else if (def.type === 'vault') {
      if (drawVectorChest(ctx, cx - TILE_SIZE * 0.62, cy - TILE_SIZE * 0.62, TILE_SIZE * 1.24, 'runed', false)) return;
      // Treasure chest — brass-trimmed wooden chest with subtle glow.
      ctx.save();
      const glow = ctx.createRadialGradient(cx, cy, 4, cx, cy, TILE_SIZE * 1.2);
      glow.addColorStop(0, 'rgba(212, 172, 108, 0.32)');
      glow.addColorStop(1, 'rgba(212, 172, 108, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(cx - TILE_SIZE * 1.5, cy - TILE_SIZE * 1.5, TILE_SIZE * 3, TILE_SIZE * 3);
      // Chest body
      ctx.fillStyle = '#3a2014';
      ctx.fillRect(cx - 14, cy - 6, 28, 14);
      ctx.fillStyle = '#5a3420';
      ctx.fillRect(cx - 14, cy - 10, 28, 6);
      // Brass bands
      ctx.fillStyle = '#d4ac6c';
      ctx.fillRect(cx - 14, cy - 4, 28, 1);
      ctx.fillRect(cx - 14, cy + 6, 28, 1);
      ctx.fillRect(cx - 14, cy - 10, 1, 18);
      ctx.fillRect(cx + 13, cy - 10, 1, 18);
      // Lock
      ctx.fillStyle = '#f1d49a';
      ctx.fillRect(cx - 2, cy - 1, 4, 4);
      ctx.fillStyle = '#2a1808';
      ctx.fillRect(cx - 1, cy + 1, 2, 1);
      // Soft pulse highlight
      const pulse = 0.6 + 0.4 * Math.sin(t * 2.3);
      ctx.globalAlpha = pulse * 0.5;
      ctx.fillStyle = '#fff5d0';
      ctx.fillRect(cx - 2, cy - 1, 4, 1);
      ctx.restore();
    }
  }

  _drawTorchGlow(ctx, floor, player, x0, y0, x1, y1) {
    const def = floor.definition || {};
    const radius = (player.torchRadius || def.torchRadius || 5) * TILE_SIZE;
    const px = player.renderX * TILE_SIZE + TILE_SIZE / 2;
    const py = player.renderY * TILE_SIZE + TILE_SIZE / 2;
    const left = x0 * TILE_SIZE;
    const top = y0 * TILE_SIZE;
    const w = (x1 - x0 + 1) * TILE_SIZE;
    const h = (y1 - y0 + 1) * TILE_SIZE;

    // Lean: warm core + soft wash (no flicker/blur) — torch identity on mobile.
    if (this._leanCombatFx) {
      const R = radius * 1.18;
      const fx = Math.max(left, px - R);
      const fy = Math.max(top, py - R);
      const fw = Math.min(left + w, px + R) - fx;
      const fh = Math.min(top + h, py + R) - fy;
      if (fw <= 0 || fh <= 0) return;
      const key = `${Math.round(px)},${Math.round(py)},${Math.round(radius)}`;
      if (key !== this._glowKey) {
        const g = ctx.createRadialGradient(px, py, TILE_SIZE * 0.2, px, py, radius);
        g.addColorStop(0, 'rgba(255, 224, 150, 0.34)');
        g.addColorStop(0.32, 'rgba(235, 172, 92, 0.18)');
        g.addColorStop(0.62, 'rgba(180, 118, 60, 0.08)');
        g.addColorStop(1, 'rgba(0, 0, 0, 0)');
        this._glowGrad = g;
        this._glowKey = key;
      }
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = this._glowGrad;
      ctx.fillRect(fx, fy, fw, fh);
      ctx.restore();
      return;
    }

    const flicker = 0.92 + Math.sin((this._timeSec || 0) * 5.2) * 0.06
      + Math.sin((this._timeSec || 0) * 11.7) * 0.03;
    const key = `${Math.round(px)},${Math.round(py)},${Math.round(radius)}`;
    if (key !== this._glowKey) {
      const g = ctx.createRadialGradient(px, py, TILE_SIZE * 0.18, px, py, radius * 1.08);
      g.addColorStop(0, 'rgba(255, 218, 142, 0.36)');
      g.addColorStop(0.30, 'rgba(225, 154, 78, 0.20)');
      g.addColorStop(0.64, 'rgba(120, 78, 108, 0.08)');
      g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      this._glowGrad = g;
      this._glowKey = key;
    }
    const R = radius * 1.15;
    const fx = Math.max(left, px - R);
    const fy = Math.max(top, py - R);
    const fw = Math.min(left + w, px + R) - fx;
    const fh = Math.min(top + h, py + R) - fy;
    if (fw <= 0 || fh <= 0) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(fx, fy, fw, fh);
    ctx.clip();
    // 'lighter' is hardware-native single-pass additive blend on Adreno GPUs
    // (avoids the expensive framebuffer copy barrier triggered by 'screen').
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = flicker;
    ctx.fillStyle = this._glowGrad;
    ctx.fillRect(fx, fy, fw, fh);
    ctx.globalCompositeOperation = 'source-over';

    // Subtle floating dust / ember motes inside torchlight (zero GC allocations).
    const tSec = this._timeSec || 0;
    const moteSpan = Math.min(radius * 0.72, TILE_SIZE * 3.6);
    for (let i = 0; i < 8; i++) {
      const phase = (tSec * (0.22 + (i % 3) * 0.07) + i * 0.37) % 1;
      const angle = i * 2.399 + Math.sin(tSec * 0.8 + i) * 0.35;
      const dist = (0.28 + ((i * 19) % 10) * 0.07) * moteSpan;
      const mx = px + Math.cos(angle) * dist + Math.sin(tSec * 1.3 + i * 2) * 5;
      const my = py + Math.sin(angle) * dist - phase * 22;
      const alpha = Math.sin(phase * Math.PI) * 0.48 * flicker;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = i % 3 === 0 ? '#ffd88a' : '#e6d8c0';
      const sz = i % 4 === 0 ? 2 : 1.5;
      ctx.fillRect(mx, my, sz, sz);
    }
    ctx.restore();
  }

  /** Paint items on visible tiles. Applies camera offset + zoom + viewport clip. */
  drawGroundItems(floor) {
    if (!floor.items || floor.items.size === 0) return;
    const ctx = this.ctx;
    const cam = this._camera;
    const z = cam.zoom || 1;
    const vx = viewportX(), vy = viewportY(), vw = viewportW(), vh = viewportH();
    const x0 = Math.max(0, Math.floor((vx - cam.x) / (TILE_SIZE * z)));
    const y0 = Math.max(0, Math.floor((vy - cam.y) / (TILE_SIZE * z)));
    const x1 = Math.min(floor.width - 1, Math.ceil((vx + vw - cam.x) / (TILE_SIZE * z)));
    const y1 = Math.min(floor.height - 1, Math.ceil((vy + vh - cam.y) / (TILE_SIZE * z)));
    ctx.save();
    ctx.beginPath();
    ctx.rect(vx, vy, vw, vh);
    ctx.clip();
    ctx.translate(cam.x, cam.y);
    if (z !== 1) ctx.scale(z, z);
    for (const [key, stack] of floor.items) {
      const comma = key.indexOf(',');
      const x = Number(key.slice(0, comma));
      const y = Number(key.slice(comma + 1));
      if (x < x0 || x > x1 || y < y0 || y > y1) continue;
      const t = floor.tiles[y]?.[x];
      if (!t || !t.visible) continue;
      const top = stack[stack.length - 1];
      const ix = x * TILE_SIZE;
      const iy = y * TILE_SIZE;
      this._drawItemGlow(ctx, ix, iy, top.spriteKey, top.rarity);
      this.sprites.draw(top.spriteKey, ctx, ix, iy, { affixes: top.def?.affixes || null });
      if (stack.length > 1) {
        this._tinyBadge(ctx, ix + TILE_SIZE - 10, iy + TILE_SIZE - 10, `${stack.length}`);
      }
    }
    ctx.restore();
  }

  drawTelegraphs(floor, player, opts = {}) {
    ThreatOverlay.drawTelegraphs(this.ctx, floor, player, this._camera, opts);
  }

  static _inferThreatIntent(enemy, player) {
    return ThreatOverlay._inferThreatIntent(enemy, player);
  }

  _drawThreatTile(ctx, tx, ty, color, alpha) {
    ThreatOverlay._drawThreatTile(ctx, tx, ty, color, alpha);
  }

  _drawThreatLine(ctx, x0, y0, x1, y1, opts = {}) {
    ThreatOverlay._drawThreatLine(ctx, x0, y0, x1, y1, opts);
  }

  /**
   * Paint entities. Updates renderX/Y toward grid position by lerp. Applies
   * camera offset. Skips dead entities (defensive — they should be removed
   * from the floor on death, but it's cheap insurance).
   * @param {import('../world/Floor.js').Floor} floor
   * @param {number} dt seconds since last frame
   */
  updateEntityPositions(floor, dt) {
    const speed = 1000 / TIMING.moveTween;
    for (const e of floor.entities.values()) {
      const dx = e.x - e.renderX;
      const dy = e.y - e.renderY;
      if (dx > 0.02) e._facingX = 1;
      else if (dx < -0.02) e._facingX = -1;
      const maxStep = speed * dt;
      e.renderX += clampMove(dx, maxStep);
      e.renderY += clampMove(dy, maxStep);
    }
  }

  drawEntities(floor, dt, player = null) {
    const ctx = this.ctx;
    const cam = this._camera;
    const z = cam.zoom || 1;
    ctx.save();
    ctx.beginPath();
    ctx.rect(viewportX(), viewportY(), viewportW(), viewportH());
    ctx.clip();
    ctx.translate(cam.x, cam.y);
    if (z !== 1) ctx.scale(z, z);

    const list = this._sortedEntities(floor);
    // Impact arcs run on lean too. `entity:attacked` already collects them
    // (capped at 6) and _drawAttackFlashes has its own lean branch that keeps
    // one stroke for normal hits — gating the call meant mobile players got a
    // capped, filtered, never-drawn list and combat landed with no feedback.
    perfMeter.measure('attackFx', () => this._drawAttackFlashes(ctx, cam));
    perfMeter.measure('entities', () => {
    for (const e of list) {
      if (e.isDead) continue;
      const t = floor.tileAt(e.x, e.y);
      if (e.kind === 'enemy' && (!t || !t.visible)) continue;
      const px = e.renderX * TILE_SIZE;
      const py = e.renderY * TILE_SIZE;
      const key = e.spriteKey
        || (e.kind === 'player' && typeof e.displaySpriteKey === 'function'
          ? e.displaySpriteKey()
          : e.kind === 'player' ? 'player_sword' : 'enemy_goblin');
      const isBoss = !!e.defId?.startsWith('boss_');
      const isSub = !!e.defId?.startsWith('subboss_');
      // 3/4 Tall Heroic scale hierarchy: Hero & Bosses tower cleanly above tile floor!
      const heroicScale = e.kind === 'player' ? 1.24
        : isBoss ? 1.56
        : isSub ? 1.38
        : e.elite ? 1.24
        : 1.14;
      // Contact shadow for enemies only — an oval under the hero reads like an awkward ring.
      if (e.kind !== 'player') this._drawEntityGrounding(ctx, e, px, py, heroicScale);
      if (!this._leanCombatFx) {
        this._drawThreatAura(ctx, e, px, py);
        if (e.elite) this._drawEliteMarker(ctx, e, px, py);
      } else if (e.elite || isBoss || isSub) {
        const col = isBoss ? '#d4be7a'
          : isSub ? '#c080ff'
          : (e.elite?.color || '#ffaa44');
        fillRect(ctx, px + 2, py + TILE_SIZE - 3, TILE_SIZE - 4, 2, col);
      }
      // Subtle living animation: idle breathing bob + walk hop + melee lunge/recoil.
      let animX = 0;
      let animY = 0;
      let breathY = 1;
      const tSec = this._timeSec || 0;
      if (!this._leanCombatFx) {
        const seed = (e.x * 1.7 + e.y * 2.3 + (e.kind === 'player' ? 0 : 3.1));
        const moving = Math.hypot((e.x ?? e.renderX) - e.renderX, (e.y ?? e.renderY) - e.renderY);
        if (moving > 0.04) {
          animY -= Math.sin(Math.min(1, moving) * Math.PI) * 3.6;
        } else {
          animY += Math.sin(tSec * 2.6 + seed) * 1.1;
          breathY = 1 + Math.sin(tSec * 2.6 + seed) * 0.025;
        }
      }
      const lunge = this._lunges?.get(e);
      if (lunge) {
        const lt = (performance.now() - lunge.startedAt) / lunge.duration;
        if (lt >= 1) {
          this._lunges.delete(e);
        } else if (lt > 0) {
          const curve = Math.sin(lt * Math.PI);
          animX += lunge.dx * lunge.px * curve;
          animY += lunge.dy * lunge.px * curve;
        }
      }
      const drawX = px + animX;
      const drawY = py + animY;
      const flipLeft = e._facingX === -1;
      const winding = e.kind === 'enemy' && (e.intent?.meta?.winding || e.intent?.meta?.slam);
      const anchorX = drawX + TILE_SIZE * 0.5;
      const anchorY = drawY + TILE_SIZE * 0.90;
      const sx = (flipLeft ? -1 : 1) * heroicScale * (winding ? (1 + Math.sin(tSec * 12) * 0.07) : 1);
      const sy = heroicScale * breathY * (winding ? (1 / (1 + Math.sin(tSec * 12) * 0.07)) : 1);
      ctx.save();
      ctx.translate(anchorX, anchorY);
      ctx.scale(sx, sy);
      this.sprites.draw(key, ctx, -TILE_SIZE * 0.5, -TILE_SIZE * 0.90, { entity: e, time: tSec });
      ctx.restore();
      // Guard / Parry Stance: sleek golden kite-shield emblem beside hero (no awkward ring).
      if (e.kind === 'player' && e._guardActive) {
        const sx = drawX + TILE_SIZE * 0.88;
        const sy = drawY + TILE_SIZE * 0.22;
        ctx.save();
        ctx.globalAlpha = 0.92;
        ctx.fillStyle = '#3a2c14';
        ctx.strokeStyle = '#f1d49a';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(sx, sy - 6);
        ctx.lineTo(sx + 5.5, sy - 4);
        ctx.lineTo(sx + 4.5, sy + 2.5);
        ctx.lineTo(sx, sy + 6.5);
        ctx.lineTo(sx - 4.5, sy + 2.5);
        ctx.lineTo(sx - 5.5, sy - 4);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      // Overdrive ready: subtle rising golden sparks beside hero shoulders (no foot circle!).
      if (e.kind === 'player' && (e.resolve || 0) >= 100 && !this._leanCombatFx) {
        ctx.save();
        ctx.fillStyle = '#ffe082';
        for (let i = 0; i < 3; i++) {
          const ph = (tSec * 1.4 + i * 0.33) % 1;
          const ox = drawX + TILE_SIZE * (0.2 + i * 0.3) + Math.sin(tSec * 4 + i * 2) * 2.5;
          const oy = drawY + TILE_SIZE * 0.55 - ph * 18;
          ctx.globalAlpha = Math.sin(ph * Math.PI) * 0.85;
          ctx.fillRect(ox, oy, 2, 2);
        }
        ctx.restore();
      }
      // Status pips stay on lean (flat fills only) — readability > juice.
      this._drawStatusEffects(ctx, e, drawX, drawY);
      this._drawEntityHitFlash(ctx, e, drawX, drawY - (heroicScale - 1) * TILE_SIZE * 0.45);
      this._drawStatusFx(ctx, e, drawX, drawY);

      if (e.kind === 'enemy' && e.stats.hp < e.stats.hpMax) {
        // Smooth trailing damage bar so big hits & explosions leave a satisfying flash-drain!
        if (typeof e._trailHp !== 'number' || e._trailHp < e.stats.hp) e._trailHp = e.stats.hp;
        else if (e._trailHp > e.stats.hp) {
          e._trailHp = Math.max(e.stats.hp, e._trailHp - Math.max(8, e.stats.hpMax * 0.9) * Math.max(dt || 0.016, 0.016));
        }
        const pct = e.stats.hp / e.stats.hpMax;
        const trailPct = Math.max(pct, e._trailHp / e.stats.hpMax);
        const w = TILE_SIZE - 4;
        const barH = isBoss ? 5 : 4;
        const barY = py - Math.round((heroicScale - 1) * TILE_SIZE * 0.82) - (barH + 3);
        const barColor = isBoss ? '#d4be7a'
          : isSub ? '#c080ff'
          : e.elite ? (e.elite.color || '#ffaa44') : COLOR.hpBar;
        fillRect(ctx, px + 2, barY, w, barH, COLOR.hpBarBg);
        if (trailPct > pct + 0.01) {
          fillRect(ctx, px + 2, barY, w * trailPct, barH, '#fff0b8');
        }
        fillRect(ctx, px + 2, barY, w * pct, barH, barColor);
        if (isBoss) {
          fillRect(ctx, px + 2, barY, w, 1, '#ffffff33');
        }
      }
      // Intent icons are NEVER lean-gated — Play Store players need telegraphs.
      if (e.kind === 'enemy' && t?.visible && player) {
        const intent = e.intent || Renderer._inferThreatIntent(e, player);
        if (intent) this._drawIntentIcon(ctx, intent, px, py - Math.round((heroicScale - 1) * TILE_SIZE * 0.75));
      }
    }
    });
    ctx.restore();
  }

  _drawAttackFlashes(ctx) {
    const now = performance.now();
    for (const f of this._attackFlashes) {
      const t = Math.max(0, Math.min(1, (now - f.startedAt) / f.duration));
      const ax = (f.attacker.renderX + 0.5) * TILE_SIZE;
      const ay = (f.attacker.renderY + 0.44) * TILE_SIZE;
      const tx = (f.target.renderX + 0.5) * TILE_SIZE;
      const ty = (f.target.renderY + 0.44) * TILE_SIZE;
      const angle = Math.atan2(ty - ay, tx - ax);
      ctx.save();
      ctx.lineCap = 'round';
      if (f.kind === 'ranged') {
        const headT = Math.min(1, t * 1.6);
        const tailT = Math.max(0, headT - 0.55);
        const sx = ax + (tx - ax) * tailT;
        const sy = ay + (ty - ay) * tailT;
        const ex = ax + (tx - ax) * headT;
        const ey = ay + (ty - ay) * headT;
        ctx.globalAlpha = (1 - t) * 0.95;
        ctx.strokeStyle = f.isCrit ? '#ffe89a' : '#b8d8f8';
        ctx.lineWidth = f.isCrit ? 4.2 : 2.8;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(ex, ey, f.isCrit ? 4.2 : 2.6, 0, Math.PI * 2);
        ctx.fill();
      } else if (f.archetype === 'spear') {
        // Piercing lance thrust streak extending cleanly through target.
        const ext = TILE_SIZE * (0.65 + t * 0.55);
        const sx = ax + Math.cos(angle) * 4;
        const sy = ay + Math.sin(angle) * 4;
        const ex = tx + Math.cos(angle) * ext * 0.45;
        const ey = ty + Math.sin(angle) * ext * 0.45;
        ctx.globalAlpha = (1 - t) * 0.94;
        ctx.strokeStyle = f.isCrit ? '#ffe082' : (f.elemColor || '#d4e4ff');
        ctx.lineWidth = f.isCrit ? 7 * (1 - t * 0.4) : 5 * (1 - t * 0.4);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();
      } else if (f.archetype === 'hammer') {
        // Expanding concussive shockwave impact ring.
        const r = TILE_SIZE * (0.25 + t * 0.72);
        ctx.globalAlpha = (1 - t) * 0.92;
        ctx.strokeStyle = f.isCrit ? '#ff7840' : (f.elemColor || '#e8c47a');
        ctx.lineWidth = (f.isCrit ? 6.5 : 4.5) * (1 - t * 0.5);
        ctx.beginPath();
        ctx.arc(tx, ty, r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = '#fff5d0';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(tx, ty, r * 0.7, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        // Bold directional crescent blade smear (extra wide for Greatsword/Axe!).
        const isHeavy = f.archetype === 'greatsword';
        const isDagger = f.archetype === 'dagger';
        const r = TILE_SIZE * ((isHeavy ? 0.52 : 0.36) + t * (isHeavy ? 0.46 : 0.38));
        const arcSpan = isHeavy ? 1.55 : 1.05;
        const sweepStart = angle - arcSpan + t * 0.32;
        const sweepEnd = angle + arcSpan * 0.88 + t * 0.24;
        ctx.globalAlpha = (1 - t) * (f.isCrit ? 0.96 : 0.84);
        ctx.strokeStyle = f.isCrit ? '#ff6448' : (f.elemColor || (isHeavy ? '#f0b860' : '#d4ac6c'));
        ctx.lineWidth = (f.isCrit || isHeavy ? 8.5 : 6.0) * (1 - t * 0.38);
        ctx.beginPath();
        ctx.arc(tx, ty, r, sweepStart, sweepEnd);
        ctx.stroke();
        // Crisp white-gold steel edge inside the slash
        ctx.globalAlpha = (1 - t) * 0.98;
        ctx.strokeStyle = f.isCrit ? '#fff8d4' : '#f4eee2';
        ctx.lineWidth = f.isCrit ? 3.6 : 2.5;
        ctx.beginPath();
        ctx.arc(tx, ty, r - 1.8, sweepStart + 0.08, sweepEnd);
        ctx.stroke();
        // Twin cross-slash on Critical Hit or Dagger flurry!
        if ((f.isCrit || isDagger) && !this._leanCombatFx) {
          ctx.globalAlpha = (1 - t) * 0.86;
          ctx.strokeStyle = isDagger ? '#c8e4ff' : '#ffd670';
          ctx.lineWidth = 2.6;
          ctx.beginPath();
          ctx.arc(tx, ty, r * 0.84, angle + Math.PI * 0.5 - 0.85, angle + Math.PI * 0.5 + 0.85);
          ctx.stroke();
        }
      }
      ctx.restore();
    }
  }

  _drawIntentIcon(ctx, intent, px, py, opts = {}) {
    ThreatOverlay._drawIntentIcon(ctx, intent, px, py, opts);
  }

  _drawEntityHitFlash(ctx, entity, px, py) {
    const until = this._hitFlashes.get(entity);
    if (!until || performance.now() > until) return;
    const t = (until - performance.now()) / TIMING.hitFlash;
    ctx.save();
    ctx.globalAlpha = Math.min(0.55, 0.15 + t * 0.4);
    ctx.fillStyle = entity.kind === 'player' ? '#ff8080' : '#ffffff';
    ctx.fillRect(px + 2, py + 2, TILE_SIZE - 4, TILE_SIZE - 4);
    ctx.restore();
  }

  _drawStatusEffects(ctx, entity, px, py) {
    const effects = entity.statusEffects || [];
    const flash = this._statusFlashes.get(entity);
    const now = performance.now();
    if ((!effects.length && (!flash || now > flash.until))) return;

    if (flash && now <= flash.until) {
      const meta = getStatusMeta(flash.status);
      const t = Math.max(0, Math.min(1, (flash.until - now) / 520));
      ctx.save();
      ctx.globalAlpha = 0.16 + t * 0.26;
      ctx.strokeStyle = meta?.color || '#ffffff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(
        px + TILE_SIZE / 2,
        py + TILE_SIZE * 0.82,
        TILE_SIZE * (0.32 + (1 - t) * 0.18),
        TILE_SIZE * (0.11 + (1 - t) * 0.06),
        0, 0, Math.PI * 2
      );
      ctx.stroke();
      ctx.restore();
    }

    if (!effects.length) return;
    const max = Math.min(3, effects.length);
    const size = entity.kind === 'player' ? 7 : 6;
    const gap = 2;
    const totalW = max * size + (max - 1) * gap;
    const y = py + TILE_SIZE - size - 2;
    const x0 = px + TILE_SIZE / 2 - totalW / 2;
    ctx.save();
    for (let i = 0; i < max; i++) {
      const eff = effects[i];
      const meta = getStatusMeta(eff.id);
      const x = x0 + i * (size + gap);
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = '#07050a';
      ctx.fillRect(x - 1, y - 1, size + 2, size + 2);
      ctx.fillStyle = meta?.color || '#d6d6da';
      ctx.fillRect(x, y, size, size);
      if ((eff.duration || 0) <= 1) {
        ctx.globalAlpha = 0.5 + Math.sin((this._timeSec || 0) * 10) * 0.25;
        ctx.strokeStyle = '#ffffff';
        ctx.strokeRect(x + 0.5, y + 0.5, size - 1, size - 1);
      }
    }
    ctx.restore();
  }

  _drawEntityGrounding(ctx, entity, px, py, scale = 1) {
    ctx.save();
    ctx.globalAlpha = entity.kind === 'player' ? 0.28 : 0.30;
    const w = TILE_SIZE * (entity.kind === 'player' ? 0.56 : 0.52) * Math.min(1.45, scale);
    const h = Math.max(4, TILE_SIZE * 0.14 * Math.min(1.35, scale));
    ctx.fillStyle = '#000000';
    ctx.beginPath();
    ctx.ellipse(px + TILE_SIZE / 2, py + TILE_SIZE * 0.86, w / 2, h / 2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /** Cached elite/boss aura gradient (per colour+radius, local origin). */
  _auraGrad(ctx, color, r) {
    let cache = this._auraCache;
    if (!cache) cache = this._auraCache = new Map();
    const key = color + '|' + r;
    let g = cache.get(key);
    if (!g) {
      g = ctx.createRadialGradient(0, 0, r * 0.2, 0, 0, r);
      g.addColorStop(0, color);
      g.addColorStop(1, 'transparent');
      cache.set(key, g);
    }
    return g;
  }

  /**
   * In-world status feedback for ANY source (weapon procs, spells, traps): a
   * dominant-colour wash over the sprite so the creature itself reads tinted
   * (frozen=blue, poisoned=green, burning=orange…), a soft same-colour glow at
   * its feet, and one coloured pip per active status above its head.
   */
  _drawStatusFx(ctx, e, px, py) {
    const list = e.statusEffects;
    if (!list || list.length === 0) return;
    const t = this._timeSec || 0;
    const pulse = this._leanCombatFx
      ? 0.75
      : (0.6 + Math.sin(t * 4.5 + (e.x + e.y)) * 0.4);

    const dom = getStatusMeta(list[0].id);
    if (dom) {
      // Tint the body (flat — no foot glow ring; that looked like a circle on the hero).
      ctx.save();
      ctx.globalAlpha = 0.14 * pulse + 0.05;
      ctx.fillStyle = dom.color;
      ctx.fillRect(px + 3, py + 2, TILE_SIZE - 6, TILE_SIZE - 4);
      ctx.restore();
      if (!this._leanCombatFx && e.kind !== 'player') {
        ctx.save();
        ctx.globalAlpha = 0.22 * pulse;
        ctx.translate(px + TILE_SIZE / 2, py + TILE_SIZE * 0.72);
        ctx.fillStyle = this._auraGrad(ctx, dom.color, TILE_SIZE * 0.42);
        ctx.beginPath();
        ctx.arc(0, 0, TILE_SIZE * 0.42, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    // One pip per active status, centred above the head (clear of the HP bar).
    const n = Math.min(list.length, 4);
    const pipW = 5, gap = 2;
    const totalW = n * pipW + (n - 1) * gap;
    let pipX = Math.round(px + TILE_SIZE / 2 - totalW / 2);
    const hasBar = e.kind === 'enemy' && e.stats.hp < e.stats.hpMax;
    const pipY = py - (hasBar ? 13 : 7);
    for (let i = 0; i < n; i++) {
      const meta = getStatusMeta(list[i].id);
      fillRect(ctx, pipX - 1, pipY - 1, pipW + 2, 5, '#0a0a0e');
      fillRect(ctx, pipX, pipY, pipW, 3, meta?.color || '#ffffff');
      pipX += pipW + gap;
    }
  }

  _drawThreatAura(ctx, entity, px, py) {
    const isBoss = entity.defId?.startsWith('boss_');
    const isSub = entity.defId?.startsWith('subboss_');
    const elite = isBoss || isSub || !!entity.elite;
    if (!elite) return;
    const pulse = 0.55 + Math.sin((this._timeSec || 0) * 3.5) * 0.25;
    const color = isBoss ? '#d4be7a' : isSub ? '#c080ff' : '#8060a0';
    const cx = px + TILE_SIZE / 2;
    const cy = py + TILE_SIZE * 0.55;
    const r = TILE_SIZE * (isBoss ? 0.52 : 0.44);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.globalAlpha = (isBoss ? 0.38 : 0.24) * pulse;
    ctx.fillStyle = this._auraGrad(ctx, color, r);
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    if (isBoss) {
      ctx.globalAlpha = 0.35 * pulse;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, r + 2, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawItemGlow(ctx, ix, iy, spriteKey, rarity = 'common') {
    const cx = ix + TILE_SIZE / 2;
    const cy = iy + TILE_SIZE * 0.84;
    const isEpic = rarity === 'epic';
    const isRare = rarity === 'rare';
    const isUncommon = rarity === 'uncommon';
    const col = isEpic ? '#c884e8'
      : isRare ? '#7aa6e8'
      : isUncommon ? '#6ad07c'
      : (spriteKey?.startsWith('weapon_') || spriteKey?.startsWith('potion_') ? '#d4be7a' : '#8090b0');
    ctx.save();
    ctx.globalAlpha = isEpic ? 0.52 : isRare ? 0.44 : isUncommon ? 0.36 : 0.24;
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.ellipse(cx, cy, TILE_SIZE * (isEpic ? 0.38 : 0.30), TILE_SIZE * 0.12, 0, 0, Math.PI * 2);
    ctx.fill();
    // Vertical rarity loot beam for Rare & Epic drops (Diablo / Hades loot excitement!).
    if ((isRare || isEpic) && !this._leanCombatFx) {
      const tSec = this._timeSec || 0;
      const pulse = 0.72 + Math.sin(tSec * 4.2 + ix * 0.1) * 0.24;
      const beamH = isEpic ? TILE_SIZE * 1.45 : TILE_SIZE * 1.05;
      const beamW = isEpic ? 9 : 6;
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = (isEpic ? 0.34 : 0.24) * pulse;
      ctx.fillStyle = col;
      ctx.fillRect(cx - beamW / 2, cy - beamH, beamW, beamH);
      ctx.globalAlpha = (isEpic ? 0.52 : 0.35) * pulse;
      ctx.fillStyle = '#fff5d0';
      ctx.fillRect(cx - 1.2, cy - beamH * 0.85, 2.4, beamH * 0.85);
    }
    ctx.restore();
  }

  _tinyBadge(ctx, x, y, text) {
    fillRect(ctx, x - 1, y - 9, 12, 11, '#000');
    ctx.font = 'bold 10px "Courier New", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = COLOR.textPrimary;
    ctx.fillText(text, x, y - 9);
  }

  // --- HUD primitives (screen space — no camera offset) --------------
  /**
   * @param {string} text
   * @param {number} x
   * @param {number} y
   * @param {{
   *   size?: number, bold?: boolean, italic?: boolean,
   *   align?: 'left'|'center'|'right', baseline?: 'top'|'middle'|'bottom',
   *   color?: string,
   *   family?: string  defaults to FONT_MONO; pass FONT_DISPLAY for headers
   *                    or FONT_BODY for atmospheric flavor text
   * }} [opts]
   */
  drawText(text, x, y, opts = {}) {
    const ctx = this.ctx;
    const weight = opts.bold ? 'bold ' : '';
    const style  = opts.italic ? 'italic ' : '';
    const family = opts.family || '"Inconsolata", "Courier New", monospace';
    ctx.font = `${style}${weight}${opts.size || 14}px ${family}`;
    ctx.textAlign = opts.align || 'left';
    ctx.textBaseline = opts.baseline || 'top';
    // Cheap engraved look: 1px ink offset (no shadowBlur — mobile-safe).
    if (opts.engraved) {
      ctx.fillStyle = opts.engraveColor || 'rgba(0,0,0,0.65)';
      ctx.fillText(text, x + 1, y + 1);
    }
    ctx.fillStyle = opts.color || COLOR.textPrimary;
    ctx.fillText(text, x, y);
  }

  /**
   * Measure text width using the same font config drawText would use.
   * Useful for centering composed lines (icon + text).
   */
  measureText(text, opts = {}) {
    const ctx = this.ctx;
    const weight = opts.bold ? 'bold ' : '';
    const style  = opts.italic ? 'italic ' : '';
    const family = opts.family || '"Inconsolata", "Courier New", monospace';
    ctx.font = `${style}${weight}${opts.size || 14}px ${family}`;
    return ctx.measureText(text).width;
  }

  drawBar(x, y, w, h, value, max, fillColor, bgColor) {
    fillRect(this.ctx, x, y, w, h, bgColor);
    const pct = Math.max(0, Math.min(1, value / max));
    fillRect(this.ctx, x, y, w * pct, h, fillColor);
    strokeRect(this.ctx, x, y, w, h, '#000', 1);
  }

  drawRect(x, y, w, h, color) {
    fillRect(this.ctx, x, y, w, h, color);
  }

  _drawCachedViewportBackdrop(ctx, def = {}) {
    const vx = viewportX();
    const vy = viewportY();
    const vw = viewportW();
    const vh = viewportH();
    const dpr = Math.max(1, Math.min(2, Layout.dpr || 1));
    const bw = Math.max(1, Math.round(vw * dpr));
    const bh = Math.max(1, Math.round(vh * dpr));
    const key = [
      def.biomeId || '', vx, vy, vw, vh, dpr,
      getAbyssPalette(def.biomeId || '').top
    ].join('|');
    let cache = this._backdropCache;
    if (!cache || cache.key !== key || cache.canvas.width !== bw || cache.canvas.height !== bh) {
      const canvas = (cache && cache.canvas.width === bw && cache.canvas.height === bh)
        ? cache.canvas
        : (typeof document !== 'undefined')
          ? document.createElement('canvas')
          : new OffscreenCanvas(bw, bh);
      canvas.width = bw;
      canvas.height = bh;
      const cctx = canvas.getContext('2d', { alpha: true });
      cctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cctx.translate(-vx, -vy);
      this._drawViewportAbyss(cctx, def);
      this._drawBiomeBackdropDetails(cctx, def);
      // Soft smooth edge vignette (no hard flat rectangular bars).
      cctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const vg = cctx.createRadialGradient(
        vw / 2, vh / 2, Math.min(vw, vh) * 0.34,
        vw / 2, vh / 2, Math.max(vw, vh) * 0.72
      );
      vg.addColorStop(0, 'rgba(0,0,0,0)');
      vg.addColorStop(1, 'rgba(0,0,0,0.42)');
      cctx.fillStyle = vg;
      cctx.fillRect(0, 0, vw, vh);
      cache = { key, canvas };
      this._backdropCache = cache;
    }
    ctx.drawImage(cache.canvas, 0, 0, bw, bh, vx, vy, vw, vh);
  }

  _drawRoomDecor(ctx, floor, x0, y0, x1, y1, skipFog = false) {
    let drawn = 0;
    const visibleTiles = (x1 - x0 + 1) * (y1 - y0 + 1);
    const maxLeanDecor = visibleTiles > 120 ? 4 : 7;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const tile = floor.tiles[y][x];
        if (!tile?.explored) continue;
        // Interactive destructible crates & explosive oil barrels (always drawn).
        if (tile.prop) {
          this._drawDestructibleProp(ctx, x * TILE_SIZE, y * TILE_SIZE, TILE_SIZE, tile.prop.kind);
        }
        const decor = tile?.decor;
        if (!decor || decor.kind === 'gargoyle') continue;
        if (REMOVED_ROOM_DECOR.has(decor.kind)) continue;
        if (this._leanCombatFx && !skipFog && !tile.visible) continue;
        if (this._leanCombatFx && !decor.wall && visibleTiles > 120) continue;
        if (this._leanCombatFx && drawn >= maxLeanDecor) continue;
        ctx.save();
        ctx.globalAlpha = (skipFog || tile.visible) ? 0.95 : 0.38;
        this._drawDecorSprite(ctx, x * TILE_SIZE + TILE_SIZE / 2, y * TILE_SIZE + TILE_SIZE / 2,
          TILE_SIZE, decor.kind, this._timeSec || 0, floor.definition || {});
        ctx.restore();
        drawn++;
      }
    }
  }

  /** Crisp 2.5D wooden supply crate & iron-banded explosive oil barrel (baked into floor cache). */
  _drawDestructibleProp(ctx, tx, ty, s, kind) {
    const u = s / 32;
    ctx.save();
    // Contact shadow
    ctx.fillStyle = 'rgba(0,0,0,0.38)';
    ctx.fillRect(tx + 6 * u, ty + 25 * u, 20 * u, 4 * u);
    if (kind === 'oil_barrel') {
      // Iron-banded crimson oil cask with subtle warning diamond
      ctx.fillStyle = '#4e1f1c';
      ctx.fillRect(tx + 9 * u, ty + 9 * u, 14 * u, 17 * u);
      ctx.fillStyle = '#7c2f26';
      ctx.fillRect(tx + 10.5 * u, ty + 10 * u, 11 * u, 15 * u);
      // Top rim
      ctx.fillStyle = '#381512';
      ctx.fillRect(tx + 9 * u, ty + 8 * u, 14 * u, 3 * u);
      // Steel hoops
      ctx.fillStyle = '#6f737d';
      ctx.fillRect(tx + 8.5 * u, ty + 12 * u, 15 * u, 2 * u);
      ctx.fillRect(tx + 8.5 * u, ty + 21 * u, 15 * u, 2 * u);
      // Ember flame mark
      ctx.fillStyle = '#ff9440';
      ctx.fillRect(tx + 14.5 * u, ty + 15.5 * u, 3 * u, 4 * u);
      ctx.fillStyle = '#ffe082';
      ctx.fillRect(tx + 15.3 * u, ty + 16.5 * u, 1.4 * u, 2 * u);
    } else {
      // Banded wooden supply crate
      ctx.fillStyle = '#3c2614';
      ctx.fillRect(tx + 7 * u, ty + 10 * u, 18 * u, 16 * u);
      ctx.fillStyle = '#6a4626';
      ctx.fillRect(tx + 8.5 * u, ty + 11.5 * u, 15 * u, 13 * u);
      // Top plank highlight
      ctx.fillStyle = '#8b6036';
      ctx.fillRect(tx + 8.5 * u, ty + 11.5 * u, 15 * u, 2.5 * u);
      // Cross brace + brass corner studs
      ctx.fillStyle = '#4a2e16';
      ctx.fillRect(tx + 8.5 * u, ty + 17 * u, 15 * u, 2 * u);
      ctx.fillRect(tx + 15 * u, ty + 11.5 * u, 2 * u, 13 * u);
      ctx.fillStyle = '#d4ac6c';
      ctx.fillRect(tx + 9 * u, ty + 12 * u, 2 * u, 2 * u);
      ctx.fillRect(tx + 21 * u, ty + 12 * u, 2 * u, 2 * u);
      ctx.fillRect(tx + 9 * u, ty + 22 * u, 2 * u, 2 * u);
      ctx.fillRect(tx + 21 * u, ty + 22 * u, 2 * u, 2 * u);
    }
    ctx.restore();
  }

  _sortedEntities(floor) {
    const rev = floor.entityRevision || 0;
    const cache = this._entitySortCache;
    if (cache && cache.floor === floor && cache.rev === rev) return cache.list;
    const list = Array.from(floor.entities.values()).sort((a, b) => {
      if (a.y !== b.y) return a.y - b.y;
      return a.x - b.x;
    });
    this._entitySortCache = { floor, rev, list };
    return list;
  }

  _drawDecorSprite(ctx, cx, cy, s, kind, t, def = {}) {
    if (drawVectorDecorX(ctx, cx - s / 2, cy - s / 2, s, kind, def)) return;
    if (drawVectorDecor(ctx, cx - s / 2, cy - s / 2, s, kind, def)) return;
    const u = s / 32;
    const px = (a, b, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(cx + a * u, cy + b * u, w * u, h * u); };
    ctx.save();
    if (kind === 'wall_torch') {
      this._drawTinyFlame(ctx, cx, cy - 4 * u, u, t, '#ffd98a');
      px(-2, 0, 4, 7, '#2b2630'); px(-3, 7, 6, 2, '#5b5668');
    } else if (kind === 'brazier') {
      px(-7, 5, 14, 4, '#2b2630'); px(-5, 2, 10, 3, '#6a3a22');
      this._drawTinyFlame(ctx, cx, cy + 2 * u, u, t, '#ffb45c');
    } else if (kind === 'banner') {
      px(-1, -10, 2, 3, '#6a6474'); px(-7, -7, 14, 13, '#35465e');
      ctx.fillStyle = '#7fa6d9';
      ctx.beginPath(); ctx.moveTo(cx - 5 * u, cy - 4 * u); ctx.lineTo(cx, cy - 8 * u); ctx.lineTo(cx + 5 * u, cy - 4 * u); ctx.lineTo(cx, cy - 2 * u); ctx.closePath(); ctx.fill();
      px(-1, 2, 2, 2, '#89a8d0');
    } else if (kind === 'bone_pile') {
      ctx.strokeStyle = '#c9b37e'; ctx.lineWidth = 2 * u; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(cx - 8 * u, cy + 5 * u); ctx.lineTo(cx + 8 * u, cy - 3 * u); ctx.moveTo(cx - 7 * u, cy - 4 * u); ctx.lineTo(cx + 7 * u, cy + 5 * u); ctx.stroke();
      ctx.fillStyle = '#d8c896'; ctx.beginPath(); ctx.arc(cx - 2 * u, cy - 7 * u, 4 * u, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#09070d'; ctx.fillRect(cx - 4 * u, cy - 8 * u, 1.4 * u, 1.7 * u); ctx.fillRect(cx + 1.5 * u, cy - 8 * u, 1.4 * u, 1.7 * u);
    } else if (kind === 'broken_pillar') {
      px(-5, -6, 10, 17, '#45414e'); px(-7, 10, 14, 3, '#2a2730');
      ctx.fillStyle = '#6b6574'; ctx.beginPath(); ctx.moveTo(cx - 5 * u, cy - 7 * u); ctx.lineTo(cx + 2 * u, cy - 11 * u); ctx.lineTo(cx + 6 * u, cy - 6 * u); ctx.closePath(); ctx.fill();
    } else if (kind === 'wall_chains') {
      ctx.strokeStyle = '#6f6a78'; ctx.lineWidth = 2 * u;
      for (const ox of [-5, 5]) {
        ctx.beginPath();
        for (let i = 0; i < 4; i++) ctx.ellipse(cx + ox * u, cy + (-8 + i * 5) * u, 2 * u, 3 * u, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    } else if (kind === 'gargoyle') {
      px(-6, -5, 12, 12, '#3f3b48');
      ctx.fillStyle = '#2e2a36'; ctx.beginPath(); ctx.moveTo(cx - 6 * u, cy - 5 * u); ctx.lineTo(cx - 9 * u, cy - 10 * u); ctx.lineTo(cx - 2 * u, cy - 5 * u); ctx.moveTo(cx + 6 * u, cy - 5 * u); ctx.lineTo(cx + 9 * u, cy - 10 * u); ctx.lineTo(cx + 2 * u, cy - 5 * u); ctx.fill();
      px(-3, -1, 2, 2, '#69a2d8'); px(2, -1, 2, 2, '#69a2d8'); px(-2, 5, 4, 2, '#e2d19a');
    } else if (kind === 'rune_crack') {
      ctx.strokeStyle = '#58a7ff'; ctx.lineWidth = 1.5 * u;
      ctx.beginPath(); ctx.moveTo(cx - 4 * u, cy - 11 * u); ctx.lineTo(cx - 1 * u, cy - 3 * u); ctx.lineTo(cx - 5 * u, cy + 3 * u); ctx.lineTo(cx + 2 * u, cy + 11 * u); ctx.stroke();
      px(5, -4, 2, 2, '#6bc0ff'); px(4, 5, 2, 2, '#6bc0ff');
    } else {
      ctx.strokeStyle = '#8c8796'; ctx.lineWidth = 1 * u; ctx.globalAlpha *= 0.75;
      ctx.beginPath(); ctx.moveTo(cx - 10 * u, cy - 8 * u); ctx.quadraticCurveTo(cx + 1 * u, cy - 10 * u, cx + 9 * u, cy - 1 * u);
      ctx.moveTo(cx - 10 * u, cy - 8 * u); ctx.lineTo(cx + 6 * u, cy + 8 * u);
      ctx.moveTo(cx - 6 * u, cy - 9 * u); ctx.lineTo(cx - 2 * u, cy + 6 * u);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawTinyFlame(ctx, cx, cy, u, t, core = '#ffd070') {
    const f = 0.9 + Math.sin(t * 6.4 + cx * 0.01) * 0.12;
    ctx.fillStyle = '#ff7040';
    ctx.beginPath(); ctx.moveTo(cx, cy - 8 * u * f); ctx.quadraticCurveTo(cx + 5 * u, cy - 2 * u, cx + 2 * u, cy + 5 * u); ctx.lineTo(cx - 2 * u, cy + 5 * u); ctx.quadraticCurveTo(cx - 5 * u, cy - 2 * u, cx, cy - 8 * u * f); ctx.fill();
    ctx.fillStyle = core;
    ctx.beginPath(); ctx.moveTo(cx, cy - 4.5 * u * f); ctx.quadraticCurveTo(cx + 2 * u, cy, cx + 1 * u, cy + 4 * u); ctx.lineTo(cx - 1 * u, cy + 4 * u); ctx.quadraticCurveTo(cx - 2 * u, cy, cx, cy - 4.5 * u * f); ctx.fill();
  }

  _drawStairsDownFixture(ctx, cx, cy, s, t, def = {}) {
    if (drawVectorStairsDown(ctx, cx - s / 2, cy - s / 2, s, def)) return;
    if (drawVectorFixture(ctx, cx - s / 2, cy - s / 2, s, 'stair_down', def)) return;
    const u = s / 32;
    ctx.save();
    const g = ctx.createRadialGradient(cx, cy - 4 * u, 2 * u, cx, cy, 23 * u);
    g.addColorStop(0, 'rgba(236,210,140,0.18)');
    g.addColorStop(1, 'rgba(236,210,140,0)');
    ctx.fillStyle = g;
    ctx.fillRect(cx - 24 * u, cy - 24 * u, 48 * u, 48 * u);
    ctx.fillStyle = '#24212b';
    ctx.beginPath(); ctx.moveTo(cx - 13 * u, cy - 16 * u); ctx.lineTo(cx + 13 * u, cy - 16 * u); ctx.lineTo(cx + 10 * u, cy + 13 * u); ctx.lineTo(cx - 10 * u, cy + 13 * u); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#08070c'; ctx.fillRect(cx - 8 * u, cy + 2 * u, 16 * u, 9 * u);
    ctx.fillStyle = '#292530'; ctx.fillRect(cx - 12 * u, cy - 10 * u, 24 * u, 4 * u); ctx.fillRect(cx - 9 * u, cy - 2 * u, 18 * u, 4 * u);
    ctx.strokeStyle = '#6ca9ed'; ctx.lineWidth = 2 * u; ctx.strokeRect(cx - 8 * u, cy + 2 * u, 16 * u, 9 * u);
    for (const ox of [-12, 12]) {
      ctx.fillStyle = '#3b2b21'; ctx.fillRect(cx + ox * u - 1.5 * u, cy - 9 * u, 3 * u, 18 * u);
      this._drawTinyFlame(ctx, cx + ox * u, cy - 10 * u, u * 0.72, t, '#fff1c6');
    }
    ctx.restore();
  }

  _drawForgeFixture(ctx, cx, cy, s, t, def = {}) {
    if (drawVectorFixture(ctx, cx - s / 2, cy - s / 2, s, 'forge', def)) return;
    const u = s / 32;
    ctx.save();
    const glow = ctx.createRadialGradient(cx, cy, 2 * u, cx, cy, 28 * u);
    glow.addColorStop(0, 'rgba(255,146,65,0.34)');
    glow.addColorStop(1, 'rgba(255,146,65,0)');
    ctx.fillStyle = glow; ctx.fillRect(cx - 30 * u, cy - 26 * u, 60 * u, 54 * u);
    ctx.fillStyle = '#4b2b23'; ctx.fillRect(cx - 14 * u, cy - 4 * u, 28 * u, 13 * u);
    ctx.fillStyle = '#7a4630'; ctx.fillRect(cx - 12 * u, cy + 1 * u, 24 * u, 5 * u);
    for (let i = 0; i < 5; i++) {
      ctx.fillStyle = i % 2 ? '#f0b864' : '#e36f2d';
      ctx.beginPath(); ctx.arc(cx + (-9 + i * 4.5) * u, cy + 3.5 * u, 2 * u, 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillStyle = '#4d4b54'; ctx.fillRect(cx - 9 * u, cy - 15 * u, 18 * u, 6 * u);
    ctx.fillStyle = '#b8b1a8'; ctx.fillRect(cx - 12 * u, cy - 17 * u, 24 * u, 3 * u);
    ctx.fillStyle = '#5f5962'; ctx.fillRect(cx - 4 * u, cy - 13 * u, 8 * u, 7 * u);
    ctx.save(); ctx.translate(cx + 13 * u, cy - 8 * u); ctx.rotate(0.18); ctx.fillStyle = '#5b3926'; ctx.fillRect(-1.5 * u, -8 * u, 3 * u, 19 * u); ctx.restore();
    ctx.fillStyle = '#ffd783';
    for (let i = 0; i < 4; i++) {
      const phase = (t * (1.2 + i * 0.2) + i) % 2;
      ctx.globalAlpha = 1 - phase / 2;
      ctx.fillRect(cx + (-8 + i * 5) * u, cy - (19 + phase * 10) * u, 1.4 * u, 1.4 * u);
    }
    ctx.restore();
  }

  /** Hand-drawn structures for shrine / merchant / altar / chest interactables. */
  /** Position-independent interact glow gradient, cached per colour (full
   *  opacity at centre — callers scale it with globalAlpha for the pulse). */
  _interactGlowGrad(ctx, col, s) {
    let cache = this._iGlowCache;
    if (!cache) cache = this._iGlowCache = new Map();
    let g = cache.get(col);
    if (!g) {
      g = ctx.createRadialGradient(0, s * 0.28, 1, 0, s * 0.28, s * 0.7);
      g.addColorStop(0, this._hexA(col, 1));
      g.addColorStop(1, this._hexA(col, 0));
      cache.set(col, g);
    }
    return g;
  }

  _drawFloorInteracts(ctx, floor, x0, y0, x1, y1, skipFog = false) {
    const glowCol = {
      shrine: '#c8a0ff', merchant: '#ffd98a', keeper: '#72d7ff', rest_alcove: '#80c0ff',
      mystery_chest: '#ffcc66', altar_sacrifice: '#ff6655', lore_omen: '#a0d0e0',
      relic: '#7fe0c8'
    };
    const t = this._timeSec || 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const tile = floor.tiles[y][x];
        const ix = tile?.interact;
        if (!ix || ix.used || !tile.explored) continue;
        // Forge anvil is drawn by the special-floor motif (flame + glow).
        if (ix.kind === 'forge') continue;
        const cx = x * TILE_SIZE + TILE_SIZE / 2;
        const cy = y * TILE_SIZE + TILE_SIZE / 2;
        const s = TILE_SIZE;
        ctx.save();
        const vis = (skipFog || tile.visible) ? 1 : 0.5;

        // Soft floor glow marks every interactable as usable. The gradient is
        // identical per colour, so build it once at a local origin and reuse it
        // by translating the context — pulse rides on globalAlpha. (Avoids a
        // createRadialGradient allocation per interactable per frame.)
        const col = glowCol[ix.kind] || '#d4ac6c';
        const pulse = 0.5 + Math.sin(t * 2.6 + x * 0.7) * 0.16;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.globalAlpha = vis * (0.34 * pulse + 0.12);
        ctx.fillStyle = this._interactGlowGrad(ctx, col, s);
        ctx.fillRect(-s * 0.75, -s * 0.5, s * 1.5, s);
        ctx.restore();

        ctx.globalAlpha = vis;
        switch (ix.kind) {
          case 'merchant':       this._drawMerchantSprite(ctx, cx, cy, s, t); break;
          case 'keeper':         this._drawKeeperSprite(ctx, cx, cy, s, t); break;
          case 'shrine':         this._drawShrineSprite(ctx, cx, cy, s, t, floor.definition || {}); break;
          case 'altar_sacrifice':this._drawAltarSprite(ctx, cx, cy, s, t); break;
          case 'mystery_chest':  this._drawChestSprite(ctx, cx, cy, s); break;
          case 'rest_alcove':    this._drawRestSprite(ctx, cx, cy, s, t); break;
          case 'relic':          this._drawRelicSprite(ctx, cx, cy, s, t); break;
          default:               this._drawLoreSprite(ctx, cx, cy, s, t); break;
        }
        ctx.restore();
      }
    }
  }

  /** "#rrggbb" + alpha → rgba() string. */
  _hexA(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
  }

  /** Hooded wandering merchant: robe, hood, face, coin-pouch, gold glint. */
  _drawMerchantSprite(ctx, cx, cy, s, t) {
    if (drawVectorNPC(ctx, cx - s / 2, cy - s / 2, s, 'merchant')) return;
    const u = s / 32; // unit scale relative to a 32px tile
    const px = (a, b, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(cx + a * u, cy + b * u, w * u, h * u); };
    // ground shadow
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.beginPath(); ctx.ellipse(cx, cy + 12 * u, 9 * u, 3 * u, 0, 0, Math.PI * 2); ctx.fill();
    // robe (trapezoid)
    ctx.fillStyle = '#5a3d24';
    ctx.beginPath();
    ctx.moveTo(cx - 4 * u, cy - 4 * u); ctx.lineTo(cx + 4 * u, cy - 4 * u);
    ctx.lineTo(cx + 8 * u, cy + 12 * u); ctx.lineTo(cx - 8 * u, cy + 12 * u);
    ctx.closePath(); ctx.fill();
    px(-7, 4, 2, 8, '#4a3019'); // robe shadow seam (left)
    px(5, 4, 2, 8, '#4a3019');
    // gold-trim hem
    px(-8, 11, 16, 1.5, '#d4ac6c');
    // satchel of coins
    px(-9, 2, 4, 5, '#3a2614'); px(-9, 2, 4, 1.5, '#d4ac6c');
    // hood + shoulders
    ctx.fillStyle = '#3c2817';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 14 * u);
    ctx.quadraticCurveTo(cx + 7 * u, cy - 10 * u, cx + 5 * u, cy - 2 * u);
    ctx.lineTo(cx - 5 * u, cy - 2 * u);
    ctx.quadraticCurveTo(cx - 7 * u, cy - 10 * u, cx, cy - 14 * u);
    ctx.fill();
    // shadowed hood interior (faceless silhouette)
    px(-2.5, -9, 5, 4, '#1a120b');
    // floating coin glint
    const bob = Math.sin(t * 3) * 1.5;
    ctx.fillStyle = '#ffe08a';
    ctx.beginPath(); ctx.arc(cx + 9 * u, cy - 9 * u + bob * u, 2.2 * u, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#a8791f';
    ctx.font = `bold ${Math.max(6, Math.floor(s * 0.2))}px serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('$', cx + 9 * u, cy - 9 * u + bob * u + 0.5);
  }

  /** Kindly tutorial guide: lantern, ledger, soft blue title-bob silhouette. */
  _drawKeeperSprite(ctx, cx, cy, s, t) {
    if (drawVectorNPC(ctx, cx - s / 2, cy - s / 2, s, 'keeper')) return;
    const u = s / 32;
    const x = (v) => cx + (v - 16) * u;
    const y = (v) => cy + (v - 16) * u;
    const rect = (rx, ry, rw, rh, fill) => {
      ctx.fillStyle = fill;
      ctx.fillRect(x(rx), y(ry), rw * u, rh * u);
    };
    const strokePath = (fill = null, stroke = '#08070c', lw = 0.6) => {
      if (fill) { ctx.fillStyle = fill; ctx.fill(); }
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lw * u;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
    };
    const bob = Math.sin(t * 2.2) * 0.9 * u;
    const soul = '#7fe8ff';
    const robe = '#36506a';
    const robeLo = '#243a50';
    const robeHi = '#4e7090';
    const skin = '#caa884';
    const gilt = '#d4be7a';

    ctx.save();
    ctx.translate(0, bob);

    // Ground shadow from the handoff SVG.
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.beginPath(); ctx.ellipse(x(16), y(30.2), 9 * u, 2 * u, 0, 0, Math.PI * 2); ctx.fill();

    // Staff + raised lantern behind the body.
    rect(6.8, 6, 1.5, 22, '#3a2818');
    ctx.strokeStyle = '#08070c'; ctx.lineWidth = 0.4 * u; ctx.strokeRect(x(6.8), y(6), 1.5 * u, 22 * u);
    rect(5.4, 4.6, 3.2, 1.4, '#2a2a32');
    ctx.strokeRect(x(5.4), y(4.6), 3.2 * u, 1.4 * u);
    const lanternGlow = ctx.createRadialGradient(x(7), y(9), 1 * u, x(7), y(9), 7.5 * u);
    lanternGlow.addColorStop(0, `rgba(127,232,255,${0.18 + Math.sin(t * 3.1) * 0.04})`);
    lanternGlow.addColorStop(1, 'rgba(127,232,255,0)');
    ctx.fillStyle = lanternGlow; ctx.fillRect(x(0), y(2), 16 * u, 16 * u);
    ctx.beginPath();
    ctx.roundRect(x(4.8), y(6), 4.4 * u, 6 * u, 0.6 * u);
    strokePath('#2a2a32', '#08070c', 0.5);
    rect(5.6, 6.8, 2.8, 4.4, soul);
    rect(6.4, 7.4, 1.2, 3.2, '#eafcff');
    rect(4.8, 11.6, 4.4, 1, '#3a3a44');

    // Robe body, mantle, sash.
    ctx.beginPath();
    ctx.moveTo(x(11.5), y(14)); ctx.lineTo(x(20.5), y(14));
    ctx.lineTo(x(23), y(30)); ctx.lineTo(x(9.5), y(30));
    ctx.closePath(); strokePath(robe);
    ctx.globalAlpha = 0.5;
    ctx.beginPath();
    ctx.moveTo(x(11.5), y(14)); ctx.lineTo(x(16), y(14)); ctx.lineTo(x(16), y(30)); ctx.lineTo(x(9.5), y(30));
    ctx.closePath(); ctx.fillStyle = robeLo; ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = robeHi; ctx.lineWidth = 0.5 * u; ctx.globalAlpha = 0.4;
    ctx.beginPath(); ctx.moveTo(x(18), y(15)); ctx.lineTo(x(20), y(29)); ctx.stroke(); ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.moveTo(x(10.5), y(14));
    ctx.quadraticCurveTo(x(16), y(11.5), x(21.5), y(14));
    ctx.lineTo(x(20), y(18));
    ctx.quadraticCurveTo(x(16), y(16), x(12), y(18));
    ctx.closePath(); strokePath(robeHi);
    rect(10, 27.4, 13.5, 1.6, 'rgba(212,190,122,0.6)');
    ctx.strokeStyle = gilt; ctx.lineWidth = 1.2 * u; ctx.globalAlpha = 0.8;
    ctx.beginPath(); ctx.moveTo(x(11), y(16)); ctx.lineTo(x(21), y(19)); ctx.stroke(); ctx.globalAlpha = 1;

    // Arms and ledger.
    ctx.beginPath();
    ctx.moveTo(x(11.5), y(15)); ctx.lineTo(x(7.8), y(9)); ctx.lineTo(x(9.6), y(8)); ctx.lineTo(x(13), y(14));
    ctx.closePath(); strokePath(robe);
    ctx.fillStyle = skin; ctx.beginPath(); ctx.ellipse(x(8.4), y(8.6), 1.4 * u, 1.3 * u, 0, 0, Math.PI * 2); strokePath(skin, '#08070c', 0.4);
    ctx.beginPath();
    ctx.moveTo(x(20.5), y(15)); ctx.lineTo(x(24), y(20)); ctx.lineTo(x(22), y(22)); ctx.lineTo(x(18.5), y(17));
    ctx.closePath(); strokePath(robe);
    ctx.beginPath();
    ctx.moveTo(x(20), y(20)); ctx.lineTo(x(27), y(19)); ctx.lineTo(x(27), y(24)); ctx.lineTo(x(20), y(25));
    ctx.closePath(); strokePath('#c8bda0', '#08070c', 0.4);
    ctx.strokeStyle = '#9a8e6c'; ctx.lineWidth = 0.5 * u;
    ctx.beginPath(); ctx.moveTo(x(23.5), y(19.4)); ctx.lineTo(x(23.5), y(24.4)); ctx.stroke();
    ctx.strokeStyle = '#7a6e54'; ctx.lineWidth = 0.3 * u;
    for (const yy of [21, 22.2, 23.4]) { ctx.beginPath(); ctx.moveTo(x(21), y(yy)); ctx.lineTo(x(26), y(yy - 0.7)); ctx.stroke(); }

    // Hood down, face, beard.
    ctx.fillStyle = skin; ctx.beginPath(); ctx.ellipse(x(16), y(9.5), 4.4 * u, 4.8 * u, 0, 0, Math.PI * 2); strokePath(skin);
    ctx.beginPath();
    ctx.moveTo(x(11.5), y(9));
    ctx.quadraticCurveTo(x(11), y(4), x(16), y(4));
    ctx.quadraticCurveTo(x(21), y(4), x(20.5), y(9));
    ctx.quadraticCurveTo(x(18), y(6.5), x(16), y(6.8));
    ctx.quadraticCurveTo(x(14), y(6.5), x(11.5), y(9));
    strokePath('#8a8e98', '#08070c', 0.5);
    ctx.beginPath(); ctx.moveTo(x(11), y(11)); ctx.quadraticCurveTo(x(9.5), y(15), x(12), y(16)); ctx.lineTo(x(12), y(13)); ctx.closePath(); strokePath(robeLo, '#08070c', 0.5);
    ctx.beginPath(); ctx.moveTo(x(21), y(11)); ctx.quadraticCurveTo(x(22.5), y(15), x(20), y(16)); ctx.lineTo(x(20), y(13)); ctx.closePath(); strokePath(robeLo, '#08070c', 0.5);

    // Shadowed faceless hood interior + silver beard silhouette.
    ctx.beginPath();
    ctx.moveTo(x(12.6), y(11.5));
    ctx.quadraticCurveTo(x(16), y(16.5), x(19.4), y(11.5));
    ctx.quadraticCurveTo(x(18), y(14), x(16), y(14));
    ctx.quadraticCurveTo(x(14), y(14), x(12.6), y(11.5));
    strokePath('#9a9ea8', '#08070c', 0.4);
    ctx.fillStyle = 'rgba(255,255,255,0.2)';
    ctx.beginPath(); ctx.ellipse(x(13.8), y(7.2), 1.5 * u, 1 * u, 0, 0, Math.PI * 2); ctx.fill();

    // Guiding wisp, same "follow me" cue from the handoff.
    const wx = 24 + Math.sin(t * 1.55) * 1.5;
    const wy = 9.8 + Math.cos(t * 1.55) * 1.3;
    const wg = ctx.createRadialGradient(x(wx), y(wy), 0.2 * u, x(wx), y(wy), 4 * u);
    wg.addColorStop(0, 'rgba(127,232,255,0.95)');
    wg.addColorStop(1, 'rgba(127,232,255,0)');
    ctx.fillStyle = wg; ctx.fillRect(x(wx - 4), y(wy - 4), 8 * u, 8 * u);
    ctx.fillStyle = soul; ctx.beginPath(); ctx.arc(x(wx), y(wy), 1 * u, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  /** Stone shrine idol on a pedestal with a pulsing arcane gem. */
  _drawShrineSprite(ctx, cx, cy, s, t, def = {}) {
    if (drawVectorFixture(ctx, cx - s / 2, cy - s / 2, s, 'shrine', def)) return;
    const u = s / 32;
    const px = (a, b, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(cx + a * u, cy + b * u, w * u, h * u); };
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.beginPath(); ctx.ellipse(cx, cy + 12 * u, 9 * u, 3 * u, 0, 0, Math.PI * 2); ctx.fill();
    // tiered pedestal
    px(-9, 9, 18, 4, '#4a4658'); px(-7, 6, 14, 3, '#565268'); px(-5, -3, 10, 9, '#605c74');
    // edge highlights
    px(-9, 9, 18, 1, '#6a6680'); px(-5, -3, 10, 1, '#7a7690');
    // obelisk top
    ctx.fillStyle = '#605c74';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 14 * u); ctx.lineTo(cx + 5 * u, cy - 3 * u);
    ctx.lineTo(cx - 5 * u, cy - 3 * u); ctx.closePath(); ctx.fill();
    // glowing gem + halo
    const pulse = 0.6 + Math.sin(t * 3.2) * 0.4;
    const halo = ctx.createRadialGradient(cx, cy - 4 * u, 1, cx, cy - 4 * u, 9 * u);
    halo.addColorStop(0, `rgba(200,160,255,${0.55 * pulse})`);
    halo.addColorStop(1, 'rgba(200,160,255,0)');
    ctx.fillStyle = halo; ctx.fillRect(cx - 10 * u, cy - 14 * u, 20 * u, 20 * u);
    ctx.fillStyle = '#e0c4ff';
    ctx.beginPath(); ctx.arc(cx, cy - 4 * u, 2.4 * u, 0, Math.PI * 2); ctx.fill();
    // carved rune lines
    px(-3, 2, 6, 1, '#8a86a0'); px(-2, 4, 4, 1, '#8a86a0');
  }

  /** Blood altar: stone block, offering bowl, ember-red glow. */
  _drawAltarSprite(ctx, cx, cy, s, t) {
    const u = s / 32;
    const px = (a, b, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(cx + a * u, cy + b * u, w * u, h * u); };
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath(); ctx.ellipse(cx, cy + 12 * u, 10 * u, 3 * u, 0, 0, Math.PI * 2); ctx.fill();
    // altar block
    px(-9, 0, 18, 12, '#3a3038'); px(-9, 0, 18, 2, '#4c424c'); px(-9, 10, 18, 2, '#241e24');
    // dark stains
    px(-6, 4, 3, 5, '#2a0e12'); px(2, 5, 3, 4, '#2a0e12');
    // bowl + ember
    px(-5, -3, 10, 3, '#2a2228'); px(-4, -4, 8, 1.5, '#4c424c');
    const pulse = 0.6 + Math.sin(t * 4) * 0.4;
    const glow = ctx.createRadialGradient(cx, cy - 4 * u, 1, cx, cy - 4 * u, 8 * u);
    glow.addColorStop(0, `rgba(255,70,50,${0.6 * pulse})`);
    glow.addColorStop(1, 'rgba(255,70,50,0)');
    ctx.fillStyle = glow; ctx.fillRect(cx - 9 * u, cy - 12 * u, 18 * u, 14 * u);
    px(-2.5, -5, 5, 1.5, '#ff5a3a');
  }

  /** Treasure chest (brass-banded). */
  _drawChestSprite(ctx, cx, cy, s) {
    if (drawVectorChest(ctx, cx - s / 2, cy - s / 2, s, 'gold', false)) return;
    const u = s / 32;
    const px = (a, b, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(cx + a * u, cy + b * u, w * u, h * u); };
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.beginPath(); ctx.ellipse(cx, cy + 10 * u, 9 * u, 3 * u, 0, 0, Math.PI * 2); ctx.fill();
    px(-9, -2, 18, 11, '#5a3420'); px(-9, -8, 18, 7, '#6e4228'); // body + lid
    px(-9, -2, 18, 1.5, '#d4ac6c'); px(-9, 6, 18, 1.5, '#b8965a'); // bands
    px(-1.5, -1, 3, 4, '#d4ac6c'); px(-0.6, 0, 1.2, 2, '#3a2614'); // lock
  }

  /** Rest alcove: bedroll + small campfire. */
  _drawRestSprite(ctx, cx, cy, s, t) {
    const u = s / 32;
    ctx.fillStyle = '#3a2418'; ctx.fillRect(cx - 9 * u, cy + 4 * u, 9 * u, 5 * u); // bedroll
    ctx.fillStyle = '#6a4a30'; ctx.fillRect(cx - 9 * u, cy + 4 * u, 9 * u, 1.5 * u);
    // logs
    ctx.fillStyle = '#3a2414'; ctx.fillRect(cx + 1 * u, cy + 7 * u, 8 * u, 2 * u);
    // flame
    const fl = 0.85 + Math.sin(t * 7) * 0.15;
    ctx.fillStyle = '#ff7a40';
    ctx.beginPath();
    ctx.moveTo(cx + 5 * u, cy + 7 * u - 7 * u * fl);
    ctx.quadraticCurveTo(cx + 8 * u, cy + 4 * u, cx + 7 * u, cy + 7 * u);
    ctx.lineTo(cx + 3 * u, cy + 7 * u);
    ctx.quadraticCurveTo(cx + 2 * u, cy + 4 * u, cx + 5 * u, cy + 7 * u - 7 * u * fl);
    ctx.fill();
    ctx.fillStyle = '#ffd070';
    ctx.fillRect(cx + 4 * u, cy + 4 * u, 2 * u, 3 * u);
  }

  /** Lore omen: glowing rune tablet. */
  _drawLoreSprite(ctx, cx, cy, s, t) {
    const u = s / 32;
    const px = (a, b, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(cx + a * u, cy + b * u, w * u, h * u); };
    px(-6, -8, 12, 16, '#4a5560'); px(-6, -8, 12, 1.5, '#6a7580'); px(-5, 6, 10, 1.5, '#323a42');
    const pulse = 0.5 + Math.sin(t * 3) * 0.4;
    ctx.fillStyle = `rgba(150,210,235,${pulse})`;
    px(-3, -5, 6, 1, ctx.fillStyle); px(-3, -2, 5, 1, ctx.fillStyle);
    px(-3, 1, 6, 1, ctx.fillStyle); px(-3, 4, 4, 1, ctx.fillStyle);
  }

  /** Relic Altar: stone pedestal with a large floating teal gem. */
  _drawRelicSprite(ctx, cx, cy, s, t) {
    const u = s / 32;
    const px = (a, b, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(cx + a * u, cy + b * u, w * u, h * u); };
    px(-11, 7, 22, 6, '#3c3846'); px(-11, 7, 22, 1.5, '#5a5566');
    px(-7, -1, 14, 8, '#4a4656'); px(-7, -1, 14, 1.5, '#6a6578');
    const bob = Math.sin(t * 2.4) * 1.6;
    const gy = -10 + bob;
    // Diamond gem: tip, wide body, tip.
    px(-2, gy - 7, 4, 2, '#bff5e8');
    px(-4, gy - 5, 8, 2, '#9fead8');
    px(-6, gy - 3, 12, 5, '#7fe0c8');
    px(-4, gy + 2, 8, 2, '#4fbca4');
    px(-2, gy + 4, 4, 2, '#3fa890');
    px(-3, gy - 3, 2, 2, '#ffffff');
  }

  /** Organic soft floor patches in hazard-zone rooms (no harsh flat squares). */
  _drawAmbientZones(ctx, floor, x0, y0, x1, y1, skipFog = false) {
    const tints = {
      frost: 'rgba(140,200,255,0.20)',
      venom: 'rgba(80,200,100,0.16)',
      flame: 'rgba(255,120,60,0.20)',
      spike: 'rgba(200,200,220,0.14)'
    };
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const t = floor.tiles[y][x];
        if (!t?.ambient || !t.explored) continue;
        const fill = tints[t.ambient.type];
        if (!fill) continue;
        const cx = x * TILE_SIZE + TILE_SIZE / 2;
        const cy = y * TILE_SIZE + TILE_SIZE / 2;
        ctx.save();
        ctx.globalAlpha = (skipFog || t.visible) ? 1 : 0.35;
        const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, TILE_SIZE * 0.48);
        g.addColorStop(0, fill);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(x * TILE_SIZE, y * TILE_SIZE, TILE_SIZE, TILE_SIZE);
        ctx.restore();
      }
    }
  }

  /** Draw revealed traps: simple glyphs only (no heavy SVG/shadowBlur). */
  _drawHazards(ctx, floor, x0, y0, x1, y1, skipFog = false) {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const t = floor.tiles[y][x];
        // Organic feathered biome pressure patch (not a harsh square box).
        if (t.pressure?.mechanic && t.explored) {
          const tint = PRESSURE_TINT[t.pressure.mechanic];
          if (tint) {
            const cx = x * TILE_SIZE + TILE_SIZE / 2;
            const cy = y * TILE_SIZE + TILE_SIZE / 2;
            ctx.save();
            ctx.globalAlpha = (skipFog || t.visible) ? 1 : 0.35;
            const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, TILE_SIZE * 0.48);
            g.addColorStop(0, tint);
            g.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = g;
            ctx.fillRect(x * TILE_SIZE, y * TILE_SIZE, TILE_SIZE, TILE_SIZE);
            ctx.restore();
          }
        }
        const hz = t.hazard;
        if (!hz || !hz.revealed || !t.explored) continue;
        const col = (HAZARDS[hz.type]?.color || '#cdd5dd');
        const tx = x * TILE_SIZE;
        const ty = y * TILE_SIZE;
        const cx = tx + TILE_SIZE / 2;
        const cy = ty + TILE_SIZE / 2;
        const r = TILE_SIZE * 0.26;
        ctx.save();
        ctx.globalAlpha = hz.armed ? ((skipFog || t.visible) ? 0.9 : 0.4) : 0.3;
        ctx.fillStyle = '#16121a';
        ctx.strokeStyle = '#5b5161';
        ctx.lineWidth = 1;
        ctx.fillRect(tx + 8, ty + 10, TILE_SIZE - 16, TILE_SIZE - 18);
        ctx.strokeRect(tx + 8.5, ty + 10.5, TILE_SIZE - 17, TILE_SIZE - 19);
        ctx.fillStyle = col;
        if (hz.type === 'spike') {
          for (let i = -1; i <= 1; i++) {
            ctx.beginPath();
            ctx.moveTo(cx + i * 8, ty + 12);
            ctx.lineTo(cx + i * 8 + 4, ty + 23);
            ctx.lineTo(cx + i * 8 - 4, ty + 23);
            ctx.closePath();
            ctx.fill();
          }
        } else if (hz.type === 'venom') {
          ctx.beginPath();
          ctx.arc(cx, cy, r * 0.45, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillRect(cx - 8, cy + 5, 16, 2);
        } else if (hz.type === 'flame') {
          ctx.beginPath();
          ctx.moveTo(cx, ty + 13);
          ctx.quadraticCurveTo(cx + 8, cy, cx, ty + 28);
          ctx.quadraticCurveTo(cx - 8, cy, cx, ty + 13);
          ctx.fill();
        } else {
          ctx.strokeStyle = col;
          ctx.beginPath();
          ctx.moveTo(cx - 9, cy); ctx.lineTo(cx + 9, cy);
          ctx.moveTo(cx, cy - 9); ctx.lineTo(cx, cy + 9);
          ctx.moveTo(cx - 6, cy - 6); ctx.lineTo(cx + 6, cy + 6);
          ctx.moveTo(cx + 6, cy - 6); ctx.lineTo(cx - 6, cy + 6);
          ctx.stroke();
        }
        ctx.restore();
      }
    }
  }

  _drawCanvasTrap(ctx, x, y, s, kind, armed) {
    const u = s / 32;
    const X = (v) => x + v * u;
    const Y = (v) => y + v * u;
    const path = (d, fill, stroke = '#08070c', lw = 0.6) => {
      const p = new Path2D(d);
      if (fill) { ctx.fillStyle = fill; ctx.fill(p); }
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = lw * u;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.stroke(p);
      }
    };
    const poly = (pts, fill, stroke = '#08070c', lw = 0.45) => {
      ctx.beginPath();
      pts.forEach(([px, py], i) => i ? ctx.lineTo(X(px), Y(py)) : ctx.moveTo(X(px), Y(py)));
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = lw * u;
        ctx.stroke();
      }
    };
    const line = (x1, y1, x2, y2, col, lw = 0.8) => {
      ctx.strokeStyle = col;
      ctx.lineWidth = lw * u;
      ctx.beginPath();
      ctx.moveTo(X(x1), Y(y1));
      ctx.lineTo(X(x2), Y(y2));
      ctx.stroke();
    };
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.beginPath();
    ctx.ellipse(X(16), Y(29), 10.5 * u, 2.2 * u, 0, 0, Math.PI * 2);
    ctx.fill();
    path(`M${X(3)} ${Y(4)} L${X(29)} ${Y(4)} L${X(28)} ${Y(28)} L${X(4)} ${Y(28)} Z`, '#2a2630', '#08070c', 0.7);
    poly([[3, 4], [29, 4], [27.4, 6], [4.6, 6]], '#585260', null);
    path(`M${X(6)} ${Y(7)} L${X(26)} ${Y(7)} L${X(25)} ${Y(25)} L${X(7)} ${Y(25)} Z`, '#0a0810', '#08070c', 0.5);
    if (kind === 'venom') {
      path(`M${X(7)} ${Y(8)} L${X(25)} ${Y(8)} L${X(24)} ${Y(24)} L${X(8)} ${Y(24)} Z`, '#3a4438', '#08070c', 0.5);
      ctx.fillStyle = '#5a6a52'; ctx.globalAlpha *= 0.7; ctx.fillRect(X(7.6), Y(9), 16.8 * u, 1.2 * u); ctx.globalAlpha /= 0.7;
      for (const [hx, hy] of [[11, 12], [16, 12], [21, 12], [11, 16], [16, 16], [21, 16], [12, 20], [16, 20], [20, 20]]) {
        ctx.fillStyle = '#0a140c';
        ctx.beginPath(); ctx.arc(X(hx), Y(hy), 1.4 * u, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#08070c'; ctx.lineWidth = 0.3 * u; ctx.stroke();
        ctx.fillStyle = armed ? '#0d1d0f' : '#1a2a1a';
        ctx.beginPath(); ctx.arc(X(hx), Y(hy), 0.7 * u, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = '#5ac06a';
      ctx.globalAlpha *= armed ? 0.32 : 0.22;
      for (const [gx, gy, r] of armed ? [[16, 9, 2.2]] : [[12, 7, 2.4], [16, 6, 3], [20, 7, 2.4]]) {
        ctx.beginPath(); ctx.ellipse(X(gx), Y(gy), r * u, (r * 0.8) * u, 0, 0, Math.PI * 2); ctx.fill();
      }
    } else if (kind === 'frost') {
      const glyph = armed ? '#bcd6ff' : '#46566e';
      ctx.strokeStyle = glyph;
      ctx.lineWidth = 1 * u;
      ctx.globalAlpha *= armed ? 0.9 : 0.5;
      ctx.beginPath(); ctx.arc(X(16), Y(16), 7.5 * u, 0, Math.PI * 2); ctx.stroke();
      ctx.lineWidth = 0.6 * u;
      ctx.beginPath(); ctx.arc(X(16), Y(16), 4.6 * u, 0, Math.PI * 2); ctx.stroke();
      [[0, 60], [0, 120], [0, 0]].forEach((_, i) => {
        const deg = [0, 60, 120][i] * Math.PI / 180;
        const dx = Math.cos(deg) * 4.4;
        const dy = Math.sin(deg) * 4.4;
        line(16 - dx, 16 - dy, 16 + dx, 16 + dy, glyph, 0.8);
      });
      for (const [cx, cy] of [[16, 7.5], [24, 16], [16, 24.5], [8, 16]]) {
        poly([[cx, cy - 1.4], [cx + 1.1, cy], [cx, cy + 1.4], [cx - 1.1, cy]], armed ? '#bcd6ff' : '#6f93c8', '#08070c', 0.3);
      }
    } else if (kind === 'flame') {
      ctx.fillStyle = '#1a0e08';
      ctx.globalAlpha *= 0.7;
      ctx.beginPath(); ctx.arc(X(16), Y(18), 7.5 * u, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha /= 0.7;
      poly([[12.5, 19], [19.5, 19], [18.5, 23], [13.5, 23]], '#3a3138', '#08070c', 0.5);
      ctx.fillStyle = '#0a0604';
      ctx.beginPath(); ctx.ellipse(X(16), Y(18), 3.4 * u, 1.1 * u, 0, 0, Math.PI * 2); ctx.fill();
      if (armed) {
        poly([[16, 14], [14, 17], [15, 19], [16, 17.5], [16, 19.5], [17, 19], [18, 17]], '#ff8844', null);
      } else {
        poly([[16, 2], [11, 9], [13, 15], [9, 12], [11.5, 18], [16, 8], [20.5, 18], [23, 12], [19, 15], [21, 9]], '#ff8844', null);
        poly([[16, 7], [13.5, 12], [14.5, 16], [16, 13], [17.5, 16], [18.5, 12]], '#ffd86a', null);
      }
    } else {
      const cols = [10.5, 16, 21.5];
      const rows = armed ? [13, 17.5, 22] : [11, 16.5, 22];
      rows.forEach((cy, ri) => cols.forEach((cx, ci) => {
        const h = armed ? 3.2 : 5.5;
        const ox = cx + (ci - 1) * (ri - 1) * 0.4;
        poly([[ox, cy - h], [ox + 2, cy], [ox, cy + 1.2], [ox - 2, cy]], '#8f949c', '#08070c', 0.4);
        poly([[ox, cy - h], [ox - 2, cy], [ox, cy]], '#d7d9df', null);
      }));
      for (const [rx, ry] of [[7.2, 8], [24.8, 8], [7.6, 24], [24.4, 24]]) {
        ctx.fillStyle = '#8f949c'; ctx.beginPath(); ctx.arc(X(rx), Y(ry), 0.9 * u, 0, Math.PI * 2); ctx.fill();
      }
    }
    if (armed) this._drawCanvasTrapWarning(ctx, X, Y, HAZARDS[kind]?.color || '#cdd5dd', u);
    ctx.restore();
    return true;
  }

  _drawCanvasTrapWarning(ctx, X, Y, col, u) {
    ctx.save();
    ctx.strokeStyle = col;
    ctx.lineWidth = 0.7 * u;
    ctx.globalAlpha *= 0.46;
    ctx.setLineDash([2 * u, 2.4 * u]);
    ctx.beginPath();
    ctx.moveTo(X(16), Y(2));
    ctx.lineTo(X(24), Y(16));
    ctx.lineTo(X(16), Y(30));
    ctx.lineTo(X(8), Y(16));
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  /** Champion/elite marker — a pulsing coloured ring under the sprite. */
  _drawEliteMarker(ctx, e, px, py) {
    const col = e.elite?.color || '#ffaa44';
    const cx = px + TILE_SIZE / 2;
    const cy = py + TILE_SIZE * 0.82;
    const t = this._timeSec || 0;
    const pulse = 0.55 + Math.sin(t * 3.4) * 0.18;
    ctx.save();
    ctx.globalAlpha = pulse;
    ctx.strokeStyle = col;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, TILE_SIZE * 0.42, TILE_SIZE * 0.18, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = pulse * 0.4;
    ctx.beginPath();
    ctx.ellipse(cx, cy, TILE_SIZE * 0.30, TILE_SIZE * 0.12, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  /** Warm fog-of-war tint on explored-but-not-visible tiles. */
  static _applyFog(ctx, tx, ty, lean = false) {
    // Single hardware-friendly alpha fill (avoids 100+ Adreno 'screen'
    // framebuffer copy barriers per step while keeping rich twilight contrast).
    ctx.fillStyle = lean ? 'rgba(22, 14, 20, 0.34)' : 'rgba(14, 11, 22, 0.38)';
    ctx.fillRect(tx, ty, TILE_SIZE, TILE_SIZE);
  }

  drawStrokedRect(x, y, w, h, color, line = 1) {
    strokeRect(this.ctx, x, y, w, h, color, line);
  }

  _drawViewportAbyss(ctx, def = {}) {
    const time = this._timeSec || 0;
    const biome = def.biomeId || '';
    const pal = getAbyssPalette(biome);
    const top = pal.top;
    const mid = pal.mid;
    const haze = pal.haze;

    const vx = viewportX();
    const vy = viewportY();
    const vw = viewportW();
    const vh = viewportH();
    const g = ctx.createLinearGradient(0, vy, 0, vy + vh);
    g.addColorStop(0, top);
    g.addColorStop(0.52, mid);
    g.addColorStop(1, '#000000');
    ctx.fillStyle = g;
    ctx.fillRect(vx, vy, vw, vh);

    ctx.save();
    ctx.globalAlpha = 0.16;
    const rg = ctx.createRadialGradient(
      vx + vw / 2, vy + vh * 0.34, 10,
      vx + vw / 2, vy + vh * 0.34, vw * 0.62
    );
    rg.addColorStop(0, haze);
    rg.addColorStop(1, 'transparent');
    ctx.fillStyle = rg;
    ctx.fillRect(vx, vy, vw, vh);

    ctx.globalAlpha = 0.28;
    for (let i = 0; i < 12; i++) {
      const drift = Math.sin(time * 0.28 + i * 1.7) * 6;
      const x = vx + 16 + ((i * 43 + time * 7) % Math.max(1, vw - 32));
      const y = vy + 42 + ((i * 71 + drift) % Math.max(1, vh - 84));
      fillRect(ctx, x, y, 1, 1, i % 3 === 0 ? pal.mote : '#ffffff14');
    }

    ctx.globalAlpha = 0.12;
    for (let i = 0; i < 5; i++) {
      const y = vy + 52 + i * Math.max(42, vh / 5)
        + Math.sin(time * 0.22 + i) * 5;
      const x = vx + ((time * (4 + i) + i * 89) % Math.max(1, vw + 80)) - 40;
      fillRect(ctx, x, y, 36 + i * 9, 1, '#d4be7a40');
      fillRect(ctx, x + 18, y + 7, 52, 1, haze);
    }

    ctx.globalAlpha = 0.1;
    for (let i = 0; i < 4; i++) {
      const x = vx + 26 + ((i * 117 + time * 3) % Math.max(1, vw - 52));
      const y = vy + vh - 60 - i * 36 + Math.sin(time * 0.18 + i) * 4;
      fillRect(ctx, x, y, 4, 4, '#d4be7a55');
      fillRect(ctx, x - 6, y + 6, 16, 2, '#ffffff18');
      fillRect(ctx, x + 2, y + 8, 1, 8, '#ffffff18');
    }

    ctx.globalAlpha = 0.2;
    fillRect(ctx, vx, vy, 2, vh, '#d4be7a22');
    fillRect(ctx, vx + vw - 2, vy, 2, vh, '#d4be7a18');
    ctx.restore();
  }

  _drawBiomeBackdropDetails(ctx, def = {}) {
    const biome = def.biomeId || '';
    const time = this._timeSec || 0;
    const v = { x: viewportX(), y: viewportY(), w: viewportW(), h: viewportH() };
    drawBiomeDecorations(ctx, v, biome, time);
  }

  // --- viewport scaling ----------------------------------------------
  _fitToViewport() {
    syncLayoutFromWindow(this.canvas);
    this.invalidateFloorCache();
    const vw = window.visualViewport?.width || window.innerWidth;
    const vh = window.visualViewport?.height || window.innerHeight;
    const scale = Math.min(vw / Layout.canvasW, vh / Layout.canvasH);
    this.canvas.style.width  = `${Math.floor(Layout.canvasW * scale)}px`;
    this.canvas.style.height = `${Math.floor(Layout.canvasH * scale)}px`;
  }
}

function clampMove(delta, max) {
  if (delta > max) return max;
  if (delta < -max) return -max;
  return delta;
}
