import { describe, it, expect, vi } from 'vitest';
import { EventBus } from '../src/core/EventBus.js';
import { RNG } from '../src/core/RNG.js';
import { CombatSystem } from '../src/combat/CombatSystem.js';
import { BossPatternBehavior } from '../src/entities/behaviors/BossPatternBehavior.js';
import { Player } from '../src/entities/Player.js';
import { Inventory } from '../src/items/Inventory.js';
import { Enemy } from '../src/entities/Enemy.js';
import { Floor } from '../src/world/Floor.js';
import { DungeonGenerator } from '../src/world/DungeonGenerator.js';
import { MetaProgress } from '../src/persistence/MetaProgress.js';
import { TILE } from '../src/config/constants.js';
import { DEFAULT_BALANCE } from '../src/config/balance.js';
import itemsData from '../data/items.json';
import enemiesData from '../data/enemies.json';

function makeRoomFloor(w = 9, h = 9) {
  const floor = new Floor(0, { index: 0, name: 'Test Crypt', biomeId: 'forgotten_crypts' }, 123);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const wall = x === 0 || y === 0 || x === w - 1 || y === h - 1;
      floor.setTile(x, y, wall ? TILE.WALL : TILE.FLOOR);
    }
  }
  return floor;
}

describe('AAA Overhaul Systems', () => {
  it('Guard/Parry stance cuts incoming melee damage and triggers automatic counter-strike', () => {
    const bus = new EventBus();
    const combat = new CombatSystem({ bus, balance: DEFAULT_BALANCE, rng: new RNG(7), pathfinding: {} });
    const floor = makeRoomFloor();
    const player = new Player(DEFAULT_BALANCE, { x: 4, y: 4 }, new Inventory(12), { heroKind: 'vigil' });
    player._guardActive = true;
    player.stats.hp = 40;
    player.stats.hpMax = 40;
    const foe = new Enemy({ id: 'goblin', name: 'Goblin', stats: { hp: 30, atk: 12, def: 0, dex: 0 } }, null, { x: 4, y: 3 });
    floor.addEntity(player);
    floor.addEntity(foe);

    const onParry = vi.fn();
    bus.on('combat:parry', onParry);
    combat.execute({ type: 'attack', target: { x: 4, y: 4 } }, foe, { floor, player });

    expect(onParry).toHaveBeenCalledTimes(1);
    expect(player._guardActive).toBe(false);
    expect(foe.stats.hp).toBeLessThan(30);
    expect(player.stats.hp).toBeGreaterThan(40 - 12);
  });

  it('Wall-Slam knockback deals bonus damage and stuns enemies slammed into walls', () => {
    const bus = new EventBus();
    const combat = new CombatSystem({ bus, balance: DEFAULT_BALANCE, rng: new RNG(9), pathfinding: {} });
    const floor = makeRoomFloor();
    const player = new Player(DEFAULT_BALANCE, { x: 2, y: 4 }, new Inventory(12), { heroKind: 'vigil' });
    player.stats.atk = 10;
    const foe = new Enemy({ id: 'goblin', name: 'Goblin', stats: { hp: 40, atk: 4, def: 0, dex: 0 } }, null, { x: 1, y: 4 });
    floor.addEntity(player);
    floor.addEntity(foe);

    const onSlam = vi.fn();
    bus.on('combat:wallSlam', onSlam);
    // Tile (0, 4) is WALL — knocking left slams foe into wall
    combat._tryKnockback(player, foe, 10, { floor, player });

    expect(onSlam).toHaveBeenCalledTimes(1);
    expect(foe.isStunned()).toBe(true);
    expect(foe.stats.hp).toBeLessThan(40);
  });

  it('BossPatternBehavior telegraphs multi-tile shockwave in Phase 2 and sidestepping dodges it', () => {
    const bus = new EventBus();
    const combat = new CombatSystem({ bus, balance: DEFAULT_BALANCE, rng: new RNG(3), pathfinding: {} });
    const floor = makeRoomFloor();
    const player = new Player(DEFAULT_BALANCE, { x: 4, y: 6 }, new Inventory(12), { heroKind: 'vigil' });
    const boss = new Enemy({ id: 'boss_crypt_regent', name: 'Crypt Regent', stats: { hp: 40, hpMax: 100, atk: 10, def: 2 } }, null, { x: 4, y: 3 });
    floor.addEntity(player);
    floor.addEntity(boss);

    const beh = new BossPatternBehavior({ actEveryNTurns: 2, pattern: 'slam' });
    const tiles = beh._telegraphTiles(boss, { floor, player }, 2);
    expect(tiles.length).toBeGreaterThanOrEqual(2);
    expect(tiles.some((t) => t.x === 4 && t.y === 5)).toBe(true);

    // Move player off the shockwave line → clean dodge!
    floor.moveEntity(player, 5, 6);
    const hpBefore = player.stats.hp;
    combat.execute({ type: 'attack', target: { x: 4, y: 6 }, meta: { shockwaveTiles: tiles } }, boss, { floor, player });
    expect(player.stats.hp).toBe(hpBefore);
  });

  it('DungeonGenerator places destructible props (crates / oil barrels) on normal floors', () => {
    const gen = new DungeonGenerator(DEFAULT_BALANCE, new RNG(42));
    const { floor } = gen.generate(1, {
      index: 1, name: 'Test Crypt II', biomeId: 'forgotten_crypts', type: 'normal',
      enemyPool: ['goblin_scout'], enemyCount: [3, 4], itemCount: [2, 3]
    }, itemsData, enemiesData);
    let props = 0;
    for (let y = 0; y < floor.height; y++) {
      for (let x = 0; x < floor.width; x++) {
        if (floor.tiles[y][x].prop) props++;
      }
    }
    expect(props).toBeGreaterThan(0);
  });

  it('MetaProgress tracks Hero Mastery ranks, Iron Seal unlocks, and Codex discovery coin bounties', () => {
    const save = { loadMeta: () => null, saveMeta: vi.fn(), migrate: (d) => ({ data: d }) };
    const bus = new EventBus();
    const meta = new MetaProgress({ saveManager: save, balance: DEFAULT_BALANCE, eventBus: bus });

    // Codex discovery awards immediate coin bounty
    bus.emit('entity:died', { entity: { kind: 'enemy', defId: 'goblin_scout' } });
    expect(meta.state.coins).toBe(3);
    bus.emit('floor:entered', { index: 0, biomeId: 'forgotten_crypts' });
    expect(meta.state.coins).toBe(13);

    // Completing a deep run levels up Hero Mastery & unlocks Iron Seals
    meta.recordRun({
      heroKind: 'vigil',
      died: true,
      floorsCleared: 6,
      floorReached: 7,
      enemiesDefeated: 20,
      goldCollected: 80,
      xpGained: 150,
      turnsUsed: 200
    });
    const m = meta.heroMasteryInfo('vigil');
    expect(m.rank).toBeGreaterThanOrEqual(3);
    expect(m.hpBonus).toBeGreaterThanOrEqual(4);
    expect(meta.maxUnlockedIronSeal()).toBe(1);
  });
});
