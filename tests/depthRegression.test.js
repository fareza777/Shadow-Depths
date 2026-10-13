import { describe, it, expect } from 'vitest';
import { playFloor } from './sim/playthrough.js';
import { MAX_PLAYER_DISABLE_TURNS } from '../src/combat/StatusEffects.js';

// Replays real floors with a bot (real generator, AI, combat and statuses).
// Guards the Play Store report "by level 24 the enemy just freeze you and you
// can't do anything but die": the player must always get turns back.
describe('deep floors stay playable', () => {
  const runs = [];
  for (const floor of [24, 25, 26]) for (let s = 1; s <= 3; s++) {
    runs.push(playFloor({ seed: 900 * s + floor, floorIndex: floor - 1, maxTurns: 250 }));
  }

  it('never throws', () => {
    expect(runs.filter((r) => r.error).map((r) => `F${r.floor}: ${r.error}`)).toEqual([]);
  });

  it('never holds the player disabled longer than the cap', () => {
    for (const r of runs) expect(r.maxIncapStreak, `floor ${r.floor} seed ${r.seed}`).toBeLessThanOrEqual(MAX_PLAYER_DISABLE_TURNS);
  });

  it('never lets the player die while locked out of their turns', () => {
    expect(runs.filter((r) => r.diedHelpless).map((r) => `F${r.floor}/${r.seed}`)).toEqual([]);
  });
});

// Cursed deep floors (41–99) and their relic-carrying player must stay as
// playable as any other floor: no crash, no lock, always a way down.
describe('cursed deep floors stay playable', () => {
  const runs = [];
  for (const floor of [45, 73, 86, 95]) for (let s = 1; s <= 2; s++) {
    runs.push(playFloor({ seed: 700 * s + floor, floorIndex: floor - 1, maxTurns: 200 }));
  }

  it('covers floors that really are cursed', () => {
    expect(runs.filter((r) => r.curse).length).toBeGreaterThanOrEqual(4);
  });

  it('never throws', () => {
    expect(runs.filter((r) => r.error).map((r) => `F${r.floor}: ${r.error}`)).toEqual([]);
  });

  it('never holds the player disabled longer than the cap', () => {
    for (const r of runs) expect(r.maxIncapStreak, `floor ${r.floor}`).toBeLessThanOrEqual(MAX_PLAYER_DISABLE_TURNS);
  });

  it('always leaves a reachable way down', () => {
    for (const r of runs) {
      if (r.died || r.reachedStairs) continue;
      expect(r.hasStairs, `floor ${r.floor} seed ${r.seed}`).toBe(true);
      expect(r.stairsReachable, `floor ${r.floor} seed ${r.seed}`).toBe(true);
    }
  });
});
