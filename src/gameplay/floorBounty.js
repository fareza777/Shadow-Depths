/**
 * floorBounty — deterministic optional mini-contract per floor.
 *
 * Gives every single dungeon floor an exciting tactical micro-goal
 * (e.g. Slay 3 foes without taking damage, Smash 2 crates/barrels,
 * Land a Parry or Wall-Slam, or clear within 40 turns) with instant
 * Gold + Mastery XP / Scrap rewards!
 */
import { RNG } from '../core/RNG.js';

export const BOUNTY_TEMPLATES = [
  {
    id: 'slayer_3',
    title: 'Slay 3 Foes',
    short: 'KILL',
    target: 3,
    rewardGold: 28,
    rewardScrap: 1,
    rewardLabel: '+28g & 1 Scrap'
  },
  {
    id: 'prop_breaker',
    title: 'Smash 2 Crates/Barrels',
    short: 'BREAK',
    target: 2,
    rewardGold: 24,
    rewardScrap: 2,
    rewardLabel: '+24g & 2 Scrap'
  },
  {
    id: 'tactician',
    title: 'Land 1 Parry or Wall-Slam',
    short: 'TACTIC',
    target: 1,
    rewardGold: 34,
    rewardScrap: 1,
    rewardLabel: '+34g & 1 Scrap'
  },
  {
    id: 'flawless_duo',
    title: 'Reach Streak x2',
    short: 'STREAK',
    target: 2,
    rewardGold: 30,
    rewardScrap: 1,
    rewardLabel: '+30g & 1 Scrap'
  }
];

/** Deterministically roll 1 bounty contract for a normal floor. */
export function createFloorBounty(seed, floorIndex, floorDef = {}) {
  if (!floorDef || floorDef.tutorial || floorDef.type === 'forge' || floorDef.isFinalFloor) {
    return null;
  }
  const rng = new RNG(`bounty:${seed}:${floorIndex}`, 'bounty');
  const tpl = rng.pick(BOUNTY_TEMPLATES);
  const scale = 1 + Math.floor(Math.max(0, floorIndex) / 10) * 0.25;
  const rewardGold = Math.round(tpl.rewardGold * scale);
  return {
    id: tpl.id,
    title: tpl.title,
    short: tpl.short,
    target: tpl.target,
    progress: 0,
    completed: false,
    rewardGold,
    rewardScrap: tpl.rewardScrap,
    rewardLabel: `+${rewardGold}g & ${tpl.rewardScrap} Scrap`
  };
}

/**
 * Advance bounty progress. Returns true on the exact moment it completes.
 */
export function advanceFloorBounty(bounty, eventKind, value = 1) {
  if (!bounty || bounty.completed) return false;
  let matched = false;
  if (bounty.id === 'slayer_3' && eventKind === 'kill') {
    bounty.progress = Math.min(bounty.target, bounty.progress + value);
    matched = true;
  } else if (bounty.id === 'prop_breaker' && eventKind === 'prop') {
    bounty.progress = Math.min(bounty.target, bounty.progress + value);
    matched = true;
  } else if (bounty.id === 'tactician' && (eventKind === 'parry' || eventKind === 'wallSlam' || eventKind === 'hazardSlam')) {
    bounty.progress = Math.min(bounty.target, bounty.progress + value);
    matched = true;
  } else if (bounty.id === 'flawless_duo' && eventKind === 'streak') {
    bounty.progress = Math.min(bounty.target, Math.max(bounty.progress, value));
    matched = true;
  }
  if (matched && bounty.progress >= bounty.target) {
    bounty.completed = true;
    return true;
  }
  return false;
}
