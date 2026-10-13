import { describe, it, expect } from 'vitest';
import { StatusEffects, MAX_PLAYER_DISABLE_TURNS, STEADFAST_TURNS } from '../src/combat/StatusEffects.js';

function entity(kind) {
  return { kind, statusEffects: [], heal: () => 0 };
}
const has = (e, id) => e.statusEffects.some((s) => s.id === id);
const freeze = (duration = 1) => ({ status: 'freeze', value: 1, duration });

describe('a disabled player always gets turns back', () => {
  it('grants Steadfast the moment a freeze wears off', () => {
    const p = entity('player');
    StatusEffects.apply(p, freeze(1));
    expect(StatusEffects.shouldSkipTurn(p)).toBe(true);

    StatusEffects.tickAll(p);
    expect(has(p, 'freeze')).toBe(false);
    expect(has(p, 'steadfast')).toBe(true);
    expect(StatusEffects.shouldSkipTurn(p)).toBe(false);
  });

  it('refuses a fresh freeze while Steadfast holds', () => {
    // This is the floor-24 lock: the freeze ticked off, then a Frost Abbot
    // re-froze the player before they ever got a turn, over and over.
    const p = entity('player');
    StatusEffects.apply(p, freeze(1));
    StatusEffects.tickAll(p);

    expect(StatusEffects.apply(p, freeze(1))).toBe(false);
    expect(StatusEffects.shouldSkipTurn(p)).toBe(false);
  });

  it('gives the player a real window of free turns, then can disable again', () => {
    const p = entity('player');
    StatusEffects.apply(p, freeze(1));
    StatusEffects.tickAll(p);                       // freeze ends, Steadfast begins

    let free = 0;
    for (let turn = 0; turn < 10; turn++) {
      // Enemy turn: try to freeze every single time.
      StatusEffects.apply(p, freeze(1));
      if (StatusEffects.shouldSkipTurn(p)) break;
      free++;
      StatusEffects.tickAll(p);                     // player's turn ends
    }
    expect(free).toBe(STEADFAST_TURNS);
  });

  it('cannot refresh or extend a disable that is already running', () => {
    // A disable that kept getting refreshed would never expire, so Steadfast
    // would never start — the lock would just move one step earlier.
    const p = entity('player');
    StatusEffects.apply(p, freeze(1));
    expect(StatusEffects.apply(p, freeze(2))).toBe(false);
    expect(StatusEffects.apply(p, { status: 'stun', value: 1, duration: 2 })).toBe(false);
    StatusEffects.tickAll(p);
    expect(StatusEffects.shouldSkipTurn(p)).toBe(false);
  });

  it('caps how long one disable can hold the player', () => {
    const p = entity('player');
    StatusEffects.apply(p, freeze(10));
    let skipped = 0;
    while (StatusEffects.shouldSkipTurn(p) && skipped < 50) { skipped++; StatusEffects.tickAll(p); }
    expect(skipped).toBe(MAX_PLAYER_DISABLE_TURNS);
  });

  it('bounds the worst case: never more than the cap in a row, whatever enemies do', () => {
    const p = entity('player');
    let streak = 0, worst = 0;
    for (let turn = 0; turn < 200; turn++) {
      // Three enemies, each trying to lock the player every turn.
      for (let i = 0; i < 3; i++) StatusEffects.apply(p, i % 2 ? freeze(3) : { status: 'stun', value: 1, duration: 2 });
      if (StatusEffects.shouldSkipTurn(p)) { streak++; worst = Math.max(worst, streak); } else streak = 0;
      StatusEffects.tickAll(p);
    }
    expect(worst).toBeLessThanOrEqual(MAX_PLAYER_DISABLE_TURNS);
  });
});

describe('player builds that disable enemies are untouched', () => {
  it('keeps freezing an enemy back-to-back, with no immunity', () => {
    // Frost weapons, the Sundering Chord spell and frost set bonuses all rely
    // on re-freezing enemies. The safety net is for the player only.
    const e = entity('enemy');
    for (let turn = 0; turn < 5; turn++) {
      expect(StatusEffects.apply(e, freeze(1))).toBe(true);
      expect(StatusEffects.shouldSkipTurn(e)).toBe(true);
      StatusEffects.tickAll(e);
    }
    expect(has(e, 'steadfast')).toBe(false);
  });

  it('still honours a long freeze on an enemy', () => {
    const e = entity('enemy');
    StatusEffects.apply(e, freeze(4));
    let skipped = 0;
    while (StatusEffects.shouldSkipTurn(e) && skipped < 10) { skipped++; StatusEffects.tickAll(e); }
    expect(skipped).toBe(4);
  });
});

describe('non-disabling statuses behave exactly as before on the player', () => {
  it('stacks poison and refreshes slow regardless of Steadfast', () => {
    const p = entity('player');
    StatusEffects.apply(p, freeze(1));
    StatusEffects.tickAll(p);                       // Steadfast active
    expect(StatusEffects.apply(p, { status: 'poison', value: 2, duration: 3 })).toBe(true);
    expect(StatusEffects.apply(p, { status: 'slow', value: 1, duration: 2 })).toBe(true);
    expect(has(p, 'poison')).toBe(true);
    expect(has(p, 'slow')).toBe(true);
  });
});

describe('enemy on-hit proc chance', () => {
  it('Frost Abbot no longer freezes on every hit', async () => {
    const { default: enemies } = await import('../data/enemies.json');
    const freeze = enemies.frost_abbot.onHitPlayer.find((h) => h.status === 'freeze');
    expect(freeze.chance).toBeGreaterThan(0);
    expect(freeze.chance).toBeLessThan(1);
  });

  it('rejects a chance outside 0..1 at content validation', async () => {
    const { validateContent } = await import('../src/content/validators.js');
    const res = validateContent({
      items: {}, skills: { skills: [] }, biomes: { biomes: [] }, heroSpells: {},
      enemies: { bad: { id: 'bad', name: 'Bad', stats: { hp: 1, atk: 1, def: 0 }, behavior: 'chase',
        onHitPlayer: [{ type: 'applyStatus', status: 'freeze', value: 1, duration: 1, chance: 40 }] } }
    });
    expect(res.issues.some((i) => i.includes('chance must be 0..1'))).toBe(true);
  });

  it('applies a proc only as often as its chance, through the real hit path', async () => {
    const { CombatSystem } = await import('../src/combat/CombatSystem.js');
    const { RNG } = await import('../src/core/RNG.js');
    const { DEFAULT_BALANCE } = await import('../src/config/balance.js');
    const { EventBus } = await import('../src/core/EventBus.js');
    const { Player } = await import('../src/entities/Player.js');
    const { Enemy } = await import('../src/entities/Enemy.js');
    const { ChaseBehavior } = await import('../src/entities/behaviors/ChaseBehavior.js');
    const { Inventory } = await import('../src/items/Inventory.js');
    const combat = new CombatSystem({ bus: new EventBus(), balance: DEFAULT_BALANCE, rng: new RNG(7, 't') });

    const def = {
      id: 'tester', name: 'Tester', stats: { hp: 999, atk: 1, def: 0 }, behavior: 'chase',
      onHitPlayer: [{ type: 'applyStatus', status: 'poison', value: 1, duration: 1, chance: 0.4 }]
    };
    const enemy = new Enemy(def, new ChaseBehavior(), { x: 0, y: 0 }, 1, 1);
    let hits = 0, procs = 0;
    for (let i = 0; i < 3000; i++) {
      const p = new Player(DEFAULT_BALANCE, { x: 1, y: 0 }, new Inventory(9));
      p.stats.hp = p.stats.hpMax = 9999;
      p.stats.dex = -999;                        // never dodge: every swing lands
      combat._resolveHit(enemy, p, 'melee', {});
      if (p.stats.hp < 9999) hits++;
      if (p.statusEffects.some((e) => e.id === 'poison')) procs++;
    }
    expect(hits).toBeGreaterThan(2500);
    expect(procs / hits).toBeGreaterThan(0.35);
    expect(procs / hits).toBeLessThan(0.45);
  });
});
