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
  whetstone_idol:   { name: 'Master Whetstone',   detail: '+6% ATK · Every 3rd strike deals +35% Cleave' },
  iron_vow:         { name: 'Bulwark Signet',     detail: '+4% DEF · Guarding restores 3 HP & counters +40%' },
  hunters_eye:      { name: "Falconer's Lens",    detail: '+4% crit · Ranged shots pierce & restore focus on crit' },
  ember_heart:      { name: 'Cinder Lantern',     detail: 'Kills heal 2% HP & ignite adjacent foes' },
  blood_chalice:    { name: "Traveler's Flask",   detail: 'Heal 18% max HP whenever you descend' },
  stone_skin:       { name: 'Granite Pauldron',   detail: 'Take 8% less damage · Immune to wall-slam stun' },
  vitality_root:    { name: 'Heartwood Tonic',    detail: '+10% max HP, healed now' },
  pilgrims_lantern: { name: "Watchman's Beacon",  detail: '+1 torch radius · +15% flanking damage' },
  gilded_skull:     { name: 'Merchant Seal',      detail: '+40% gold from kills · Crates drop extra supplies' },
  sage_tome:        { name: "Tactician's Codex",  detail: '+15% XP · Skill cooldown −1 on every kill' },
  phoenix_feather:  { name: 'Second Wind Seal',   detail: 'One extra revive this run · +2 ATK on revive' }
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
