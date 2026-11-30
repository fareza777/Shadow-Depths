import { describe, it, expect, vi } from 'vitest';
import { CombatSystem } from '../src/combat/CombatSystem.js';
import { SpellSystem } from '../src/combat/SpellSystem.js';
import { EventBus } from '../src/core/EventBus.js';
import { RNG } from '../src/core/RNG.js';
import { Floor } from '../src/world/Floor.js';
import { Player } from '../src/entities/Player.js';
import { Enemy } from '../src/entities/Enemy.js';
import { Inventory } from '../src/items/Inventory.js';
import { TILE, TILE_SIZE } from '../src/config/constants.js';
import { DEFAULT_BALANCE } from '../src/config/balance.js';
import { Haptics, setHapticsEnabled, hapticsEnabled } from '../src/platform/haptics.js';

function makeOpenFloor() {
  const floor = new Floor(0, { index: 0, name: 'Test Hall', biomeId: 'forgotten_crypts' }, 999);
  for (let y = 1; y <= 10; y++) {
    for (let x = 1; x <= 10; x++) {
      floor.setTile(x, y, TILE.FLOOR);
      floor.tileAt(x, y).explored = true;
      floor.tileAt(x, y).visible = true;
    }
  }
  return floor;
}

function makePlayer(x = 5, y = 5, weapon = null) {
  const p = new Player(DEFAULT_BALANCE, { x, y }, new Inventory(12), { heroKind: 'vigil' });
  p.stats.hp = 60;
  p.stats.hpMax = 60;
  p.stats.atk = 12;
  p.stats.def = 4;
  p.stats.dex = 5;
  if (weapon) p.weapon = weapon;
  return p;
}

function makeEnemy(id, x, y, hp = 30, atk = 6) {
  return new Enemy({
    id,
    name: `Foe ${id}`,
    stats: { hp, hpMax: hp, atk, def: 2, dex: 1 },
    xp: 20,
    xpReward: 20,
    goldDrop: [10, 10]
  }, null, { x, y });
}

describe('AAA Tier-2: Momentum, Overdrive, Weapon Archetypes & Environmental Chains', () => {
  it('classifies weapon archetypes and triggers Greatsword wide arc sweep', () => {
    const bus = new EventBus();
    const floor = makeOpenFloor();
    const player = makePlayer(5, 5, { id: 'iron_greatsword', name: 'Iron Greatsword', stats: { atk: 4 } });
    expect(player.weaponArchetype()).toBe('greatsword');

    const primary = makeEnemy('e1', 6, 5, 40);
    const flank = makeEnemy('e2', 5, 6, 40);
    floor.addEntity(player);
    floor.addEntity(primary);
    floor.addEntity(flank);

    const combat = new CombatSystem({ bus, balance: DEFAULT_BALANCE, rng: new RNG(42) });
    const events = [];
    bus.on('combat:archetype', (ev) => events.push(ev));

    combat.execute({ type: 'attack', target: { x: 6, y: 5 } }, player, { floor, player });
    expect(primary.stats.hp).toBeLessThan(40);
    expect(flank.stats.hp).toBeLessThan(40);
    expect(events.some((e) => e.label === 'SWEEP!')).toBe(true);
    expect(player.resolve).toBeGreaterThan(0);
  });

  it('triggers Warhammer Armor Shatter and Spear piercing strike', () => {
    const bus = new EventBus();
    const floor = makeOpenFloor();
    const player = makePlayer(3, 5, { id: 'iron_warhammer', name: 'Iron Warhammer', stats: { atk: 4 } });
    expect(player.weaponArchetype()).toBe('hammer');

    const foe = makeEnemy('h1', 4, 5, 50);
    floor.addEntity(player);
    floor.addEntity(foe);

    const combat = new CombatSystem({ bus, balance: DEFAULT_BALANCE, rng: new RNG(7) });
    combat.execute({ type: 'attack', target: { x: 4, y: 5 } }, player, { floor, player });
    expect(foe.statusEffects.some((s) => s.id === 'def_debuff')).toBe(true);

    // Swap to Spear and verify piercing through primary onto foe directly behind!
    player.weapon = { id: 'steel_spear', name: 'Steel Spear', stats: { atk: 4 } };
    expect(player.weaponArchetype()).toBe('spear');
    const behind = makeEnemy('h2', 5, 5, 50);
    floor.addEntity(behind);
    combat.execute({ type: 'attack', target: { x: 4, y: 5 } }, player, { floor, player });
    expect(behind.stats.hp).toBeLessThan(50);
  });

  it('preserves Momentum Streak on Parry, resets on unguarded hit, and scales kill rewards', () => {
    const bus = new EventBus();
    const floor = makeOpenFloor();
    const player = makePlayer(5, 5);
    const foe = makeEnemy('m1', 6, 5, 60, 12);
    floor.addEntity(player);
    floor.addEntity(foe);

    const combat = new CombatSystem({ bus, balance: DEFAULT_BALANCE, rng: new RNG(11) });
    player.bumpStreak();
    expect(player.comboStreak).toBe(1);

    // Guard active → Parry boosts streak and Resolve!
    player._guardActive = true;
    combat.execute({ type: 'attack', target: { x: 5, y: 5 } }, foe, { floor, player });
    expect(player.comboStreak).toBe(2);
    expect(player.resolve).toBeGreaterThanOrEqual(28);

    // Kill reward at x2 streak grants > base 20 XP!
    const xpBefore = player.xp;
    player.recordKill(makeEnemy('m2', 2, 2, 1));
    expect(player.xp - xpBefore).toBe(22);

    // Unguarded enemy hit resets streak!
    player._guardActive = false;
    combat.execute({ type: 'attack', target: { x: 5, y: 5 } }, foe, { floor, player });
    expect(player.comboStreak).toBe(0);
  });

  it('unleashes Overdrive Finisher at 100 Resolve and resets Resolve to 0', () => {
    const bus = new EventBus();
    const floor = makeOpenFloor();
    const player = makePlayer(5, 5);
    const foe = makeEnemy('od1', 6, 5, 50);
    floor.addEntity(player);
    floor.addEntity(foe);

    const combat = new CombatSystem({ bus, balance: DEFAULT_BALANCE, rng: new RNG(21) });
    const spells = new SpellSystem({
      bus, combat,
      getPlayer: () => player,
      getFloor: () => floor,
      getFloorIndex: () => 0
    });

    player.spellCooldown = 4; // even on cooldown, 100 Resolve unlocks Overdrive!
    player.addResolve(100);
    expect(spells.getState('vigil').overdrive).toBe(true);
    expect(spells.getState('vigil').ready).toBe(true);

    const onOverdrive = vi.fn();
    bus.on('combat:overdrive', onOverdrive);
    const castOk = spells.cast('vigil');
    expect(castOk).toBe(true);
    expect(onOverdrive).toHaveBeenCalledTimes(1);
    expect(player.resolve).toBe(0);
    expect(foe.stats.hp).toBeLessThan(50);
  });

  it('triggers Environmental Hazard Shove onto armed traps and oil barrels', () => {
    const bus = new EventBus();
    const floor = makeOpenFloor();
    const player = makePlayer(4, 5);
    const foe = makeEnemy('hz1', 5, 5, 50);
    floor.addEntity(player);
    floor.addEntity(foe);

    // Armed spike trap directly behind foe at (6, 5)
    const trapTile = floor.tileAt(6, 5);
    trapTile.hazard = { type: 'spike', armed: true, revealed: true };

    const combat = new CombatSystem({ bus, balance: DEFAULT_BALANCE, rng: new RNG(13) });
    const slams = [];
    bus.on('combat:hazardSlam', (ev) => slams.push(ev));

    combat._tryKnockback(player, foe, 10, { floor, floorIndex: 0 });
    expect(foe.x).toBe(6);
    expect(trapTile.hazard.armed).toBe(false);
    expect(foe.stats.hp).toBeLessThan(50);
    expect(slams.some((s) => s.label === 'TRAP SLAM!')).toBe(true);

    // Oil barrel at (7, 5) → knocking foe into it emits combat:detonateBarrel!
    floor.tileAt(7, 5).prop = { kind: 'oil_barrel' };
    const detonations = [];
    bus.on('combat:detonateBarrel', (ev) => detonations.push(ev));
    combat._tryKnockback(player, foe, 10, { floor, floorIndex: 0 });
    expect(detonations.length).toBe(1);
    expect(detonations[0]).toMatchObject({ x: 7, y: 5 });
  });

  it('handles Haptics cleanly in headless environments and respects toggle', () => {
    setHapticsEnabled(false);
    expect(hapticsEnabled()).toBe(false);
    expect(() => Haptics.tap()).not.toThrow();
    setHapticsEnabled(true);
    expect(hapticsEnabled()).toBe(true);
    expect(() => {
      Haptics.hit();
      Haptics.crit();
      Haptics.parry();
      Haptics.heavy();
      Haptics.reward();
    }).not.toThrow();
    expect(TILE_SIZE).toBe(40);
  });
});
