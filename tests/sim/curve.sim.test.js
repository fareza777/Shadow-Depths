/** Enemy-side difficulty curve straight from the real Dungeon floor list. Opt-in. */
import { describe, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { Dungeon } from '../../src/world/Dungeon.js';
import { RNG } from '../../src/core/RNG.js';
import { DEFAULT_BALANCE, mergeBalance } from '../../src/config/balance.js';
import balanceData from '../../data/balance.json';
import enemies from '../../data/enemies.json';
import floors from '../../data/floors.json';
import biomes from '../../data/biomes.json';
import items from '../../data/items.json';

const run = process.env.SIM_REPORT ? describe : describe.skip;
run('enemy curve', () => {
  it('tabulates', () => {
    const balance = mergeBalance(balanceData) || DEFAULT_BALANCE;
    const d = new Dungeon({ balance, rng: new RNG(1, 'x'), content: { enemies, floors, biomes, items }, mode: 'normal' });
    const rows = [];
    for (let i = 0; i < d.totalFloors; i++) {
      const def = d.floorDefs[i];
      const pool = (def.enemyPool || []).map((id) => enemies[id]).filter(Boolean);
      const avg = (k) => pool.length ? pool.reduce((n, e) => n + (e.stats?.[k] || 0), 0) / pool.length : 0;
      const s = def.depthScale || 1;
      rows.push({ floor: i + 1, biome: def.biomeId, type: def.type || 'normal', scale: s,
        count: def.enemyCount || 0, hp: Math.round(avg('hp') * s), atk: +(avg('atk') * s).toFixed(1),
        def: +(avg('def') * s).toFixed(1), special: def.specialEnemyId || null });
    }
    writeFileSync(process.env.SIM_OUT || 'curve.json', JSON.stringify(rows));
  });
});
