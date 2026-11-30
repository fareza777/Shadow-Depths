/**
 * haptics.js — tactile Android / mobile vibration cues.
 *
 * Uses standard Web Vibration API (`navigator.vibrate`, supported cleanly inside
 * Android WebView & Capacitor) with graceful no-op fallback in desktop / test
 * environments. Respects the player's Settings toggle (`haptics !== false`).
 */

let _enabled = true;
let _lastAt = 0;

export function setHapticsEnabled(on) {
  _enabled = on !== false;
}

export function hapticsEnabled() {
  return _enabled;
}

function _vibrate(pattern) {
  if (!_enabled) return;
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (now - _lastAt < 28) return; // debounce rapid multi-hit chains
  _lastAt = now;
  try {
    navigator.vibrate(pattern);
  } catch {
    // Some browsers block vibrate before first user gesture — ignore silently.
  }
}

export const Haptics = {
  /** Subtle tactile click (UI tap, zoom toggle). */
  tap() { _vibrate(8); },
  /** Soft impact on normal melee/ranged hit. */
  hit() { _vibrate(14); },
  /** Crisp double-tap on Critical Hit or Parry counter-strike. */
  crit() { _vibrate([18, 22, 26]); },
  /** Crisp metallic shield ring pulse on Guard / Parry. */
  parry() { _vibrate([14, 18, 32]); },
  /** Heavy tactile rumble on Wall-Slam, Barrel Blast, Overdrive, or Boss Intro. */
  heavy() { _vibrate([32, 24, 44]); },
  /** Gentle reward chime pulse on Loot / Level-Up / Milestone. */
  reward() { _vibrate([12, 20, 16]); }
};
