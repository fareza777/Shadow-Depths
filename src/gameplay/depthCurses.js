/**
 * Depth curses — floors 41–99 can carry one curse that changes how the floor
 * plays, more often the deeper you go, so the descent is not just bigger
 * numbers. They also answer the relics the player collects from bosses.
 *
 * The curse is decided from the run seed and floor index alone, with its own
 * RNG, so it never shifts floor generation and a resumed run sees the same
 * curse. Effects are read from the floor definition while playing; nothing
 * about the curse is stored on the player.
 */
import { RNG } from '../core/RNG.js';

export const DEPTH_CURSES = {
  lantern_blight:  { name: 'Lantern Blight',  detail: 'Your torch reaches 2 tiles less.' },
  shattered_guard: { name: 'Shattered Guard', detail: 'Your DEF is 20% lower.' },
  bleeding_dark:   { name: 'Bleeding Dark',   detail: 'Every 6 turns the dark takes 4% of your HP (never below 30%).' },
  elite_host:      { name: 'Elite Host',      detail: 'Far more of the enemies here are elites.' },
  restless_dead:   { name: 'Restless Dead',   detail: 'Enemies hit 18% harder.' }
};

export const CURSE_COLOR = '#ff6a8a';
export const MIN_TORCH_RADIUS = 2;
export const BLEED_EVERY_TURNS = 6;
const BLEED_PCT = 0.04;
const BLEED_FLOOR_PCT = 0.30;
export const RESTLESS_ATK_MUL = 1.18;
export const ELITE_HOST_CHANCE_MUL = 2.5;
export const ELITE_HOST_CHANCE_CAP = 0.7;

const FIRST_CURSED_FLOOR = 41;

/** Chance a plain floor carries a curse, rising toward floor 99. */
export function curseChanceForFloor(floorNumber) {
  if (floorNumber < FIRST_CURSED_FLOOR || floorNumber > 99) return 0;
  if (floorNumber <= 49) return 0.25;
  if (floorNumber <= 59) return 0.5;
  if (floorNumber <= 69) return 0.65;
  if (floorNumber <= 79) return 0.8;
  if (floorNumber <= 89) return 0.9;
  return 1;
}

/**
 * The curse id for a floor definition, or null. Only plain floors are cursed:
 * boss vaults, forges and the final arena keep their own rules.
 */
export function rollDepthCurse(runSeed, def) {
  if (!def || def.type || def.isFinalFloor || def.tutorial) return null;
  const chance = curseChanceForFloor((def.index ?? 0) + 1);
  if (chance <= 0) return null;
  const rng = new RNG(`curse:${runSeed}:${def.index}`, 'curse');
  if (!rng.chance(chance)) return null;
  return rng.pick(Object.keys(DEPTH_CURSES));
}

export function curseOf(floor) {
  const id = floor?.definition?.curse;
  return id && DEPTH_CURSES[id] ? id : null;
}

export function curseTorchPenalty(curseId) {
  return curseId === 'lantern_blight' ? 2 : 0;
}

export function curseDefPenalty(curseId, def) {
  return curseId === 'shattered_guard' ? Math.max(1, Math.round(def * 0.20)) : 0;
}

export function curseEnemyAtkMul(curseId) {
  return curseId === 'restless_dead' ? RESTLESS_ATK_MUL : 1;
}

/** Spawn-time elite options for a floor (Elite Host raises chance and cap). */
export function curseEliteOpts(curseId, baseMul = 1) {
  if (curseId !== 'elite_host') return { chanceMul: baseMul };
  return { chanceMul: baseMul * ELITE_HOST_CHANCE_MUL, cap: ELITE_HOST_CHANCE_CAP };
}

/**
 * Bleeding Dark: HP to take this turn. Never kills and never pushes the player
 * below 30% of max HP.
 */
export function curseBleedDamage(curseId, player, turn) {
  if (curseId !== 'bleeding_dark' || !player || player.isDead) return 0;
  if (!(turn > 0) || turn % BLEED_EVERY_TURNS !== 0) return 0;
  const floorHp = Math.ceil(player.stats.hpMax * BLEED_FLOOR_PCT);
  const room = player.stats.hp - floorHp;
  if (room <= 0) return 0;
  return Math.min(room, Math.max(1, Math.round(player.stats.hpMax * BLEED_PCT)));
}
