import { describe, it, expect } from 'vitest';
import { compareToEquipped, salvageItem, salvageAllWeak } from '../src/items/LootAdvisor.js';
import { createFloorBounty, advanceFloorBounty } from '../src/gameplay/floorBounty.js';
import { computeSynergyMods } from '../src/gameplay/skillSynergy.js';
import { temperWeapon, socketWeaponCore } from '../src/items/Crafting.js';
import { Dungeon } from '../src/world/Dungeon.js';
import { CombatSystem } from '../src/combat/CombatSystem.js';
import { EventBus } from '../src/core/EventBus.js';
import { RNG } from '../src/core/RNG.js';
import { Floor } from '../src/world/Floor.js';
import { Player } from '../src/entities/Player.js';
import { Enemy } from '../src/entities/Enemy.js';
import { Inventory } from '../src/items/Inventory.js';
import { Item } from '../src/items/Item.js';
import { TILE } from '../src/config/constants.js';
import { DEFAULT_BALANCE } from '../src/config/balance.js';
import biomesJson from '../data/biomes.json';
import itemsJson from '../data/items.json';
import enemiesJson from '../data/enemies.json';

describe('Batch 1 & 2: Smart Loot, Salvage, Bounties, Duo Synergies, Temper & Blitz 10F', () => {
  it('compares equipment accurately and salvages all weaker bag items in 1 tap', () => {
    const inv = new Inventory(12);
    const player = new Player(DEFAULT_BALANCE, { x: 2, y: 2 }, inv);
    const goodSword = new Item({ id: 'steel_sword', name: 'Steel Sword', type: 'weapon', slot: 'weapon', rarity: 'rare', stats: { atk: 7 } });
    const weakSword = new Item({ id: 'rusty_sword', name: 'Rusty Sword', type: 'weapon', slot: 'weapon', rarity: 'common', stats: { atk: 2 } });
    const upgradeSword = new Item({ id: 'epic_blade', name: 'Epic Blade', type: 'weapon', slot: 'weapon', rarity: 'epic', stats: { atk: 12, critBonus: 0.1 } });
    player.equip(goodSword);
    inv.add(weakSword);
    inv.add(upgradeSword);

    const cmpWeak = compareToEquipped(player, weakSword);
    const cmpUp = compareToEquipped(player, upgradeSword);
    expect(cmpWeak.isWeaker).toBe(true);
    expect(cmpUp.isUpgrade).toBe(true);

    const res = salvageAllWeak(player, 'forgotten_crypts');
    expect(res.count).toBe(1);
    expect(res.gold).toBeGreaterThan(0);
    expect(player.materialCount('scrap_iron')).toBeGreaterThan(0);
    // Stronger blade stays safely in bag!
    expect(inv.findSlotOf('epic_blade')).toBeGreaterThanOrEqual(0);
    expect(inv.findSlotOf('rusty_sword')).toBe(-1);

    const direct = salvageItem(player, upgradeSword, 'magma_foundry');
    expect(direct.gold).toBeGreaterThanOrEqual(38);
    expect(player.materialCount('ember_dust')).toBeGreaterThanOrEqual(2);
  });

  it('creates deterministic floor bounties and completes them cleanly', () => {
    const b1 = createFloorBounty(42, 0, { index: 0, name: 'Crypts' });
    const b2 = createFloorBounty(42, 0, { index: 0, name: 'Crypts' });
    expect(b1).toEqual(b2);
    expect(b1.completed).toBe(false);

    // Tutorial & forge floors skip bounties
    expect(createFloorBounty(42, 0, { tutorial: true })).toBeNull();
    expect(createFloorBounty(42, 6, { type: 'forge' })).toBeNull();

    // Advance matching event to target
    const kind = b1.id === 'slayer_3' ? 'kill'
      : b1.id === 'prop_breaker' ? 'prop'
      : b1.id === 'tactician' ? 'parry'
      : 'streak';
    let finished = false;
    for (let i = 0; i < b1.target + 1; i++) {
      if (advanceFloorBounty(b1, kind, b1.target)) finished = true;
    }
    expect(finished).toBe(true);
    expect(b1.completed).toBe(true);
  });

  it('unlocks Duo Synergies and triggers Juggernaut parry shockwave', () => {
    const defs = {
      f1: { tags: ['fury'] }, f2: { tags: ['fury'] },
      w1: { tags: ['ward'] }, w2: { tags: ['ward'] }
    };
    const syn = computeSynergyMods(['f1', 'f2', 'w1', 'w2'], defs);
    expect(syn.duos.some((d) => d.id === 'juggernaut')).toBe(true);

    const bus = new EventBus();
    const floor = new Floor(0, { index: 0, name: 'Hall' }, 101);
    for (let y = 1; y <= 8; y++) for (let x = 1; x <= 8; x++) floor.setTile(x, y, TILE.FLOOR);
    const player = new Player(DEFAULT_BALANCE, { x: 4, y: 4 }, new Inventory(12));
    player.stats.hp = 60; player.stats.hpMax = 60; player.stats.atk = 12;
    player.setSynergyMods(syn.mods, syn.duos);
    const attacker = new Enemy({ id: 'a', name: 'A', stats: { hp: 40, hpMax: 40, atk: 8, def: 2 }, xp: 10 }, null, { x: 5, y: 4 });
    const bystander = new Enemy({ id: 'b', name: 'B', stats: { hp: 40, hpMax: 40, atk: 8, def: 2 }, xp: 10 }, null, { x: 4, y: 5 });
    floor.addEntity(player); floor.addEntity(attacker); floor.addEntity(bystander);

    const combat = new CombatSystem({ bus, balance: DEFAULT_BALANCE, rng: new RNG(5) });
    player._guardActive = true;
    combat.execute({ type: 'attack', target: { x: 4, y: 4 } }, attacker, { floor, player });
    expect(bystander.stats.hp).toBeLessThan(40);
    expect(bystander.statusEffects.some((s) => s.id === 'def_debuff')).toBe(true);
  });

  it('tempers equipped weapon (+1..+5) and sockets tactical cores at Forge', () => {
    const player = new Player(DEFAULT_BALANCE, { x: 2, y: 2 }, new Inventory(12));
    const wpn = new Item({ id: 'iron_sword', name: 'Iron Sword', type: 'weapon', slot: 'weapon', stats: { atk: 5, critBonus: 0.05 } });
    player.equip(wpn);
    player.gold = 200;
    player.addMaterial('scrap_iron', 10);

    const t1 = temperWeapon(player);
    expect(t1.ok).toBe(true);
    expect(wpn.temperLevel).toBe(1);
    expect(wpn.stats.atk).toBe(6);
    expect(wpn.name).toBe('Iron Sword +1');

    const s1 = socketWeaponCore(player, 'whetstone');
    expect(s1.ok).toBe(true);
    expect(wpn.socketCore).toBe('whetstone');
    expect(wpn.stats.critBonus).toBeCloseTo(0.19, 2);

    const s2 = socketWeaponCore(player, 'ember');
    expect(s2.ok).toBe(true);
    expect(wpn.socketCore).toBe('ember');
    expect(wpn.onHit.some((e) => e.status === 'burn')).toBe(true);
  });

  it('builds a 10-floor Blitz Descent with Forge F4/F8, Sub-Boss F5 & Final Boss F10', () => {
    const d = new Dungeon({
      balance: DEFAULT_BALANCE,
      rng: new RNG(77, 'blitz'),
      content: { biomes: biomesJson, items: itemsJson, enemies: enemiesJson },
      mode: 'blitz'
    });
    expect(d.totalFloors).toBe(10);
    expect(d.floorDefs[3].type).toBe('forge');
    expect(d.floorDefs[4].specialEnemyId).toBe('subboss_cairn_knight');
    expect(d.floorDefs[7].type).toBe('forge');
    expect(d.floorDefs[9].isFinalFloor).toBe(true);
    expect(d.floorDefs[9].specialEnemyId).toBe('boss_crypt_regent');
  });
});
