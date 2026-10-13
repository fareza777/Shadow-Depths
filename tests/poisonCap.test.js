import { describe, it, expect } from 'vitest';
import { StatusEffects, PLAYER_POISON_CAP_PCT } from '../src/combat/StatusEffects.js';

function entity(kind, hpMax = 120) {
  return {
    kind, statusEffects: [],
    stats: { hp: hpMax, hpMax },
    heal: () => 0,
    takeDamage(n) { const d = Math.max(0, Math.floor(n)); this.stats.hp = Math.max(0, this.stats.hp - d); return d; }
  };
}
const poison = (value, duration = 3) => ({ status: 'poison', value, duration });
const poisonOf = (e) => e.statusEffects.find((s) => s.id === 'poison')?.value ?? 0;

describe('poison on the player is dangerous but bounded', () => {
  it('still stacks — repeated hits make it worse, that is the threat', () => {
    const p = entity('player', 200);
    StatusEffects.apply(p, poison(2));
    StatusEffects.apply(p, poison(2));
    StatusEffects.apply(p, poison(2));
    expect(poisonOf(p)).toBe(6);
  });

  it('cannot climb past a share of max HP per turn', () => {
    // Uncapped, three poisoners at floor 31-40 pushed it to 36 a turn on a
    // 127-HP player — dead in four turns with no cure anywhere in the game.
    const p = entity('player', 127);
    for (let i = 0; i < 30; i++) StatusEffects.apply(p, poison(2));
    const cap = Math.ceil(127 * PLAYER_POISON_CAP_PCT);
    expect(poisonOf(p)).toBe(cap);
    expect(cap).toBeGreaterThanOrEqual(10);       // still a real threat
  });

  it('keeps a meaningful floor for low-HP early characters', () => {
    const p = entity('player', 20);
    for (let i = 0; i < 10; i++) StatusEffects.apply(p, poison(1));
    expect(poisonOf(p)).toBe(3);
  });

  it('a single hit stronger than the cap is clamped too', () => {
    const p = entity('player', 100);
    StatusEffects.apply(p, poison(50));
    expect(poisonOf(p)).toBe(Math.ceil(100 * PLAYER_POISON_CAP_PCT));
  });
});

describe('player poison builds are untouched', () => {
  it('stacks poison on an enemy without any ceiling', () => {
    const e = entity('enemy', 300);
    for (let i = 0; i < 30; i++) StatusEffects.apply(e, poison(2));
    expect(poisonOf(e)).toBe(60);
  });
});
