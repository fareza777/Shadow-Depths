/**
 * Relics — run-long boons. Each boss (floors 10–90) leaves a Relic Altar where
 * it fell; the player picks one of three relics there.
 *
 * Owned relics live in `player.relics` (ids, saved with the run). Almost every
 * effect is *derived* from that list when it is read, so a resumed run can
 * never apply a relic twice. The three one-shot relics (max HP, XP, revive)
 * change saved player fields exactly once, at the moment they are taken.
 */
import { RNG } from '../core/RNG.js';

export const RELIC_CHOICES = 3;

export const RELICS = {
  whetstone_idol:   { name: 'Whetstone Idol',    detail: '+6% ATK' },
  iron_vow:         { name: 'Iron Vow',          detail: '+4% DEF' },
  hunters_eye:      { name: "Hunter's Eye",      detail: '+4% crit chance' },
  ember_heart:      { name: 'Ember Heart',       detail: 'Each kill heals 1% max HP' },
  blood_chalice:    { name: 'Blood Chalice',     detail: 'Heal 15% max HP whenever you descend' },
  stone_skin:       { name: 'Stone Skin',        detail: 'Take 5% less damage from enemies' },
  vitality_root:    { name: 'Vitality Root',     detail: '+10% max HP, healed now' },
  pilgrims_lantern: { name: "Pilgrim's Lantern", detail: '+1 torch radius' },
  gilded_skull:     { name: 'Gilded Skull',      detail: '+40% gold from kills' },
  sage_tome:        { name: 'Sage Tome',         detail: '+15% XP' },
  phoenix_feather:  { name: 'Phoenix Feather',   detail: 'One extra revive this run' }
};

export const RELIC_COLOR = '#7fe0c8';

export function hasRelic(player, id) {
  return !!player?.relics?.includes(id);
}

/** Three distinct relics the player does not own yet, fixed by seed + floor. */
export function rollRelicChoices(runSeed, floorIndex, owned = []) {
  const pool = Object.keys(RELICS).filter((id) => !owned.includes(id));
  return new RNG(`relic:${runSeed}:${floorIndex}`, 'relic').shuffle(pool).slice(0, RELIC_CHOICES);
}

/**
 * Take a relic. Returns false (and changes nothing) for an unknown or
 * already-owned id.
 */
export function grantRelic(player, id) {
  if (!player || !RELICS[id] || hasRelic(player, id)) return false;
  player.relics = [...(player.relics || []), id];
  if (id === 'vitality_root') {
    const gain = Math.max(1, Math.round(player.stats.hpMax * 0.10));
    player.stats.hpMax += gain;
    player.heal(gain);
  } else if (id === 'sage_tome') {
    player.xpMultiplier = (player.xpMultiplier || 1) + 0.15;
  } else if (id === 'phoenix_feather') {
    player.reviveCharges = (player.reviveCharges || 0) + 1;
  }
  return true;
}

/** ATK added on top of everything else the player has (at least +1). */
export function relicAtkBonus(player, atk) {
  return hasRelic(player, 'whetstone_idol') ? Math.max(1, Math.round(atk * 0.06)) : 0;
}

export function relicDefBonus(player, def) {
  return hasRelic(player, 'iron_vow') ? Math.max(1, Math.round(def * 0.04)) : 0;
}

export function relicCritBonus(player) {
  return hasRelic(player, 'hunters_eye') ? 0.04 : 0;
}

export function relicTorchBonus(player) {
  return hasRelic(player, 'pilgrims_lantern') ? 1 : 0;
}

/** Multiplier on damage enemies deal to the player. */
export function relicDamageTakenMul(player) {
  return hasRelic(player, 'stone_skin') ? 0.95 : 1;
}

export function relicGoldMul(player) {
  return hasRelic(player, 'gilded_skull') ? 1.4 : 1;
}

/** @returns {number} HP restored */
export function onRelicKill(player) {
  if (!hasRelic(player, 'ember_heart') || player.isDead) return 0;
  return player.heal(Math.max(1, Math.round(player.stats.hpMax * 0.01)));
}

/** @returns {number} HP restored */
export function onRelicDescend(player) {
  if (!hasRelic(player, 'blood_chalice') || player.isDead) return 0;
  return player.heal(Math.max(1, Math.round(player.stats.hpMax * 0.15)));
}
