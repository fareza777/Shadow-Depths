/**
 * Runtime layout metrics — synced from the real canvas + viewport.
 *
 * Module-load constants in constants.js can disagree with the physical screen
 * (e.g. saved "landscape" setting while the phone is held portrait). All
 * in-game HUD / control-band geometry must read from here.
 */
export const Layout = {
  canvasW: 480,
  canvasH: 900,
  portrait: true,
  hud: 118,
  control: 234,
  sideW: 0,
  // Backing-store scale factor (HiDPI). Logical geometry above stays in CSS
  // px; the canvas bitmap is `logical * dpr` so text/sprites/tiles render
  // crisp on retina/phone panels. Capped at 2 to bound fill-rate.
  dpr: 1,
  // World camera zoom multiplier (1.48× portrait heroic scale by default).
  worldZoom: 1.48,
  safeTop: 0,
  safeBottom: 0,
  safeLeft: 0,
  safeRight: 0
};

/**
 * Graphics quality preset ('high' | 'balanced' | 'low').
 * Default is 'high' on modern devices and 'balanced' on low-end phones, so
 * Play Store players get sharp HiDPI rendering + full torch/combat FX instead
 * of being forced into blurry 1× lean mode.
 */
let _graphicsQuality = 'high';
export function setGraphicsQuality(mode) {
  if (mode === 'high' || mode === 'balanced' || mode === 'low') _graphicsQuality = mode;
}
export function graphicsQuality() { return _graphicsQuality; }

/**
 * Device pixel ratio for the backing store.
 * Adaptive per device class & graphics quality: sharp on modern phones (1.5×)
 * while staying safe on low-end GPUs.
 */
export function currentDpr() {
  if (typeof window === 'undefined') return 1;
  const raw = window.devicePixelRatio || 1;
  if (_graphicsQuality === 'low') return 1;
  if (_graphicsQuality === 'balanced') return Math.max(1, Math.min(1.1, raw));
  const lowEnd = isLowEndDevice();
  if (isMobileDevice() || isAndroidDevice()) {
    // 1.25× gives crisp mobile rendering with 44% less GPU fill-rate than 1.5×.
    return Math.max(1, Math.min(lowEnd ? 1.0 : 1.25, raw));
  }
  return Math.max(1, Math.min(lowEnd ? 1.5 : 2, raw));
}

export function isAndroidDevice() {
  if (typeof navigator === 'undefined') return false;
  return /Android/i.test(navigator.userAgent || '');
}

export function isMobileDevice() {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '') || navigator.maxTouchPoints > 1;
}

export function isLowEndDevice() {
  if (typeof navigator === 'undefined') return false;
  const mem = navigator.deviceMemory || 0;          // GB, coarse (0 if unknown)
  const cores = navigator.hardwareConcurrency || 0;
  return (mem && mem <= 4) || (cores && cores <= 4);
}

/** Player-forced reduce motion (Settings). When true, lean FX always on. */
let _reduceMotion = false;
export function setReduceMotion(on) { _reduceMotion = !!on; }
export function reduceMotionEnabled() { return _reduceMotion; }

/**
 * Lean FX path: fewer particles, simplified overlays.
 * Only active when Reduce Motion is enabled or the player selects Low quality
 * (or on low-end devices in low mode) — modern Android devices get full FX!
 */
export function prefersLeanCombatFx() {
  return _reduceMotion || _graphicsQuality === 'low';
}

function readSafeInset(varName) {
  if (typeof window === 'undefined' || typeof getComputedStyle !== 'function') return 0;
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
    const n = parseFloat(raw);
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

export function syncLayoutFromWindow(canvas) {
  const vw = window.visualViewport?.width || window.innerWidth || 480;
  const vh = window.visualViewport?.height || window.innerHeight || 800;
  const portrait = vh >= vw;

  const safeTop = readSafeInset('--sat');
  const safeBottom = readSafeInset('--sab');
  const safeLeft = readSafeInset('--sal');
  const safeRight = readSafeInset('--sar');
  Layout.safeTop = safeTop;
  Layout.safeBottom = safeBottom;
  Layout.safeLeft = safeLeft;
  Layout.safeRight = safeRight;

  if (portrait) {
    Layout.canvasW = 480;
    Layout.canvasH = Math.max(760, Math.min(1100, Math.round(vh * (480 / vw))));
    Layout.hud = 128 + Math.round(safeTop);
    Layout.control = Math.max(256, Math.round(Layout.canvasH * 0.275)) + Math.round(safeBottom);
    Layout.sideW = 0;
    Layout.portrait = true;
  } else {
    Layout.canvasW = 800;
    Layout.canvasH = 480;
    Layout.hud = 114 + Math.round(safeTop);
    Layout.control = 0;
    Layout.sideW = 136 + Math.round(Math.max(safeLeft, safeRight));
    Layout.portrait = false;
  }

  if (canvas) {
    const dpr = currentDpr();
    Layout.dpr = dpr;
    // Backing store in device px; the Renderer pre-scales the context by dpr
    // so all draws keep using logical (CSS px) coordinates unchanged.
    canvas.width = Math.round(Layout.canvasW * dpr);
    canvas.height = Math.round(Layout.canvasH * dpr);
  }
  return Layout;
}

export function viewportX() { return Layout.sideW; }
export function viewportY() { return Layout.hud; }
export function viewportW() { return Layout.canvasW - Layout.sideW * 2; }
export function viewportH() { return Layout.canvasH - Layout.hud - Layout.control; }
export function viewportBottomY() { return Layout.canvasH - Layout.control; }
