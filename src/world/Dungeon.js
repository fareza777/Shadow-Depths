/**
 * Dungeon — the stack of floors for one run.
 *
 * Owns generation cadence and the "current floor" index. Floor instances are
 * generated lazily on descend so memory stays bounded and seeds remain
 * deterministic regardless of which floors the player has explored.
 *
 * Floor definitions are *generated* at runtime by cycling through biomes
 * (data/biomes.json). Each biome covers 10 floors (10 biomes × 10 = 100).
 * Floors 51–100 apply a depth remix (enemy pool mix + mechanic pressure)
 * so late runs are not a pure palette reprise.
 */
import { LOG } from '../config/constants.js';
import { DungeonGenerator } from './DungeonGenerator.js';
import { difficultyScaleForFloor, enemyCountForFloor } from '../config/balance.js';
import { rollDepthCurse } from '../gameplay/depthCurses.js';

// 10 biomes × 10 floors each = 100 total floors. Matches biome-tiles.jsx.
const FLOORS_PER_BIOME = 10;
const TOTAL_FLOORS = 100;
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
const SUBBOSS_IDS = [
  'subboss_cairn_knight',
  'subboss_veil_stalker',
  'subboss_iron_prior',
  'subboss_void_seraph'
];
const BOSS_IDS = [
  'boss_crypt_regent',
  'boss_ash_titan',
  'boss_sunless_oracle',
  'boss_the_below'
];

export class Dungeon {
  /**
   * @param {object} deps { balance, rng, content }
   */
  constructor({ balance, rng, content, mode = 'normal' }) {
    this.balance = balance;
    this.rng = rng;
    this.content = content;
    this.mode = mode;
    this.generator = new DungeonGenerator(balance, rng.fork('dungeon'));

    // Optional hand-authored overrides (data/floors.json). Indexed by
    // floor index. Absent entries are filled procedurally from biomes.
    this.overrides = Dungeon._indexOverrides(content.floors);
    this.biomes = (content.biomes && content.biomes.biomes) || [];

    // Pre-compute the full floor list once. Cheap (≤ TOTAL_FLOORS entries).
    this.floorDefs = this._buildFloorList();

    /** @type {Map<number, { floor: import('./Floor.js').Floor, spawns: object }>} */
    this._cache = new Map();
    this.currentIndex = 0;
  }

  get totalFloors() { return this.floorDefs.length; }

  isFinalFloor(index = this.currentIndex) {
    const def = this.floorDefs[index];
    return !!(def && (def.isFinalFloor || def.tutorialLast));
  }

  getOrGenerate(index) {
    if (this._cache.has(index)) return this._cache.get(index);
    const def = this.floorDefs[index];
    if (!def) throw new Error(`Dungeon: no floor definition for index ${index}`);
    const result = this.generator.generate(
      index,
      def,
      this.content.items || {},
      this.content.enemies || {}
    );
    this._cache.set(index, result);
    console.log(LOG.DUNGEON, `generated floor ${index + 1} — ${def.name}`,
      { rooms: result.floor.rooms.length, enemies: result.spawns.enemies.length });
    return result;
  }

  current() {
    return this.getOrGenerate(this.currentIndex);
  }

  descend() {
    const next = this.currentIndex + 1;
    if (next >= this.floorDefs.length) return null;
    this.currentIndex = next;
    return this.current();
  }

  // --- procedural floor list ------------------------------------------
  _buildFloorList() {
    if (this.mode === 'tutorial') return this._buildTutorialFloorList();
    if (this.mode === 'blitz') return this._buildBlitzFloorList();

    const out = [];
    const biomeCount = this.biomes.length || 1;

    for (let i = 0; i < TOTAL_FLOORS; i++) {
      const override = this.overrides[i];
      if (override) {
        // Even when a floor is hand-authored in floors.json we still want
        // the biome's detailed tile renderer. Compute the biome the same
        // way the procedural branch does and stamp biomeId onto the
        // override so Renderer.drawFloor dispatches to biomeTiles.js.
        const biomeIdx = Math.min(biomeCount - 1, Math.floor(i / FLOORS_PER_BIOME) % biomeCount);
        const biome = this.biomes[biomeIdx];
        out.push({
          ...override,
          index: i,
          depthScale: override.depthScale ?? difficultyScaleForFloor(i, this.balance.difficultyCurve),
          biomeId: override.biomeId || biome?.id || 'forgotten_crypts',
          mechanic: override.mechanic || biome?.mechanic || null,
          isFinalFloor: i === TOTAL_FLOORS - 1
        });
        continue;
      }

      // Pick biome by depth. Cycle if we have fewer than 20 biomes.
      const biomeIdx = Math.min(biomeCount - 1, Math.floor(i / FLOORS_PER_BIOME) % biomeCount);
      const biome = this.biomes[biomeIdx];
      const positionInBiome = i % FLOORS_PER_BIOME;
      const roman = ROMAN[positionInBiome] || `${positionInBiome + 1}`;

      const isFinal = (i === TOTAL_FLOORS - 1) || !!biome?.isFinalBiome && positionInBiome === FLOORS_PER_BIOME - 1
        && biomeIdx === biomeCount - 1;
      const floorNumber = i + 1;
      const specialEnemyId = this._specialEnemyForFloor(floorNumber);

      // Special floor types: forge sanctuary (7, 17, 27...) + vault (10s).
      // Floor 100 stays the boss arena, so we don't override the last floor.
      let type = null;
      let enemyCount = enemyCountForFloor(i, this.balance.difficultyCurve);
      let itemCount  = Math.min(8,  5 + Math.floor(i * 0.04));
      let vaultDepthBoost = 0;
      const isLast = i === TOTAL_FLOORS - 1;
      if (!isLast) {
        if (floorNumber % 10 === 0) {
          type = 'vault';
          enemyCount = Math.max(2, enemyCount - 1);
          itemCount += 2;
          vaultDepthBoost = 12;  // affix tier nudge for items spawned here
        } else if (floorNumber % 10 === 7) {
          type = 'forge';
          enemyCount = 0;
          itemCount = 0;
        }
      }

      const remixed = this._depthRemix(i, biome, biomeIdx);

      out.push({
        index: i,
        name: remixed.name || (biome ? `${biome.name} ${roman}` : `Floor ${i + 1}`),
        subtitle: remixed.subtitle || `Floor ${i + 1}`,
        atmosphere: remixed.atmosphere || biome?.atmosphere || '',
        wallPalette: remixed.wallPalette || biome?.wallPalette || ['#3a3340', '#1a1820'],
        floorPalette: remixed.floorPalette || biome?.floorPalette || ['#2a2630', '#15131a'],
        enemyPool: remixed.enemyPool || biome?.enemyPool || ['goblin_scout'],
        enemyCount, itemCount,
        torchRadius: remixed.torchRadius || biome?.torchRadius || 7,
        depthScale: difficultyScaleForFloor(i, this.balance.difficultyCurve),
        specialEnemyId,
        biomeId: biome?.id || 'unknown',
        mechanic: remixed.mechanic || biome?.mechanic || null,
        secondaryMechanic: remixed.secondaryMechanic || null,
        eliteChanceMul: remixed.eliteChanceMul || 1,
        remixArenaBoost: !!remixed.remixArenaBoost,
        depthRemix: remixed.active,
        type,
        vaultDepthBoost,
        isFinalFloor: isFinal
      });
    }
    // Force the last floor to be the final, regardless of biome flags.
    if (out.length > 0) out[out.length - 1].isFinalFloor = true;
    // Seed-only roll with its own RNG: adding curses must not move a single
    // tile or spawn of any floor, or saved runs would reload into new layouts.
    for (const def of out) def.curse = rollDepthCurse(this.rng.seed, def);
    return out;
  }

  /**
   * Blitz Descent — 10-floor high-velocity mode (5–7 min run):
   * cycles through 5 iconic biomes (2 floors each), Forge on F4 & F8,
   * Sub-Boss on F5, and Final Boss Arena on F10!
   */
  _buildBlitzFloorList() {
    const pickBiomes = ['forgotten_crypts', 'bone_garden', 'frozen_halls', 'magma_foundry', 'void_sanctum'];
    const out = [];
    for (let i = 0; i < 10; i++) {
      const targetId = pickBiomes[Math.floor(i / 2)] || 'forgotten_crypts';
      const biome = this.biomes.find((b) => b.id === targetId) || this.biomes[0] || {};
      const floorNumber = i + 1;
      const isForge = floorNumber === 4 || floorNumber === 8;
      const isFinal = floorNumber === 10;
      const specialEnemyId = floorNumber === 5 ? 'subboss_cairn_knight'
        : isFinal ? 'boss_crypt_regent' : null;
      const virtualIdx = i * 4; // accelerated progression curve
      out.push({
        index: i,
        name: isFinal ? 'Blitz Sanctum Throne' : `${biome.name || 'Shadow Depths'} ${ROMAN[i] || floorNumber}`,
        subtitle: `Blitz Floor ${floorNumber} of 10`,
        atmosphere: biome.atmosphere || 'A fast, high-stakes descent.',
        biomeId: biome.id || targetId,
        mechanic: biome.mechanic || null,
        type: isForge ? 'forge' : null,
        enemyPool: biome.enemyPool || ['goblin_scout', 'cave_bat', 'reliquary_rat'],
        enemyCount: isForge ? 0 : Math.min(12, enemyCountForFloor(virtualIdx, this.balance.difficultyCurve) + 1),
        itemCount: isForge ? 4 : 7,
        torchRadius: biome.torchRadius || 6,
        wallPalette: biome.wallPalette,
        floorPalette: biome.floorPalette,
        depthScale: difficultyScaleForFloor(virtualIdx, this.balance.difficultyCurve),
        specialEnemyId,
        vaultDepthBoost: 6,
        isFinalFloor: isFinal
      });
    }
    return out;
  }

  _buildTutorialFloorList() {
    const biome = this.biomes.find((b) => b.id === 'forgotten_crypts') || this.biomes[0] || {};
    const base = {
      atmosphere: 'A guided first descent under the Keeper lantern.',
      wallPalette: biome.wallPalette || ['#3a3340', '#1a1820'],
      floorPalette: biome.floorPalette || ['#2a2630', '#15131a'],
      biomeId: biome.id || 'forgotten_crypts',
      mechanic: biome.mechanic || null,
      torchRadius: Math.max(7, biome.torchRadius || 7),
      depthScale: 1,
      tutorial: true,
      vaultDepthBoost: 0
    };
    return [
      {
        ...base,
        index: 0,
        name: 'Keeper Tutorial I',
        subtitle: 'Step-by-step basics',
        enemyPool: ['tutorial_wisp'],
        enemyCount: 1,
        itemCount: 3,
        tutorialStep: 'basics'
      },
      {
        ...base,
        index: 1,
        name: 'Keeper Tutorial II',
        subtitle: 'Combat, loot, and descent',
        enemyPool: ['tutorial_wisp', 'tutorial_husk'],
        enemyCount: 2,
        itemCount: 4,
        type: 'tutorial_trial',
        tutorialStep: 'trial',
        tutorialLast: true
      }
    ];
  }

  static _indexOverrides(floorsContent) {
    const map = {};
    if (!floorsContent || !Array.isArray(floorsContent.floors)) return map;
    for (const def of floorsContent.floors) {
      if (typeof def.index === 'number') map[def.index] = def;
    }
    return map;
  }

  _specialEnemyForFloor(floorN) {
    if (floorN < 5) return null;
    const tier = Math.min(
      SUBBOSS_IDS.length - 1,
      Math.floor((floorN - 1) / 25)
    );
    if (floorN % 10 === 0) {
      return BOSS_IDS[Math.min(BOSS_IDS.length - 1, tier)];
    }
    if (floorN % 5 === 0) return SUBBOSS_IDS[tier];
    return null;
  }

  /**
   * Floors 51–100: mix in a later biome's enemies + harden atmosphere so
   * the second half of the descent is not a pure palette loop.
   */
  _depthRemix(index, biome, biomeIdx) {
    if (index < 50 || !biome) return { active: false };
    const biomeCount = this.biomes.length || 1;
    const donorIdx = Math.min(biomeCount - 1, biomeIdx + 3 + Math.floor((index - 50) / 20));
    const donor = this.biomes[donorIdx] || biome;
    const basePool = biome.enemyPool || [];
    const donorPool = donor.enemyPool || [];
    const mixed = [...new Set([...basePool.slice(0, 4), ...donorPool.slice(0, 4)])];
    const band = index < 75 ? 'Deep' : 'Abyssal';
    const primary = biome.mechanic || null;
    const secondary = donor.mechanic && donor.mechanic !== primary ? donor.mechanic : null;
    return {
      active: true,
      name: `${band} ${biome.name}`,
      subtitle: secondary
        ? `Floor ${index + 1} · dual pressure`
        : `Floor ${index + 1} · remixed`,
      atmosphere: donor.atmosphere || biome.atmosphere || '',
      enemyPool: mixed.length ? mixed : basePool,
      mechanic: primary || secondary,
      secondaryMechanic: secondary,
      eliteChanceMul: index < 75 ? 1.35 : 1.55,
      remixArenaBoost: true,
      torchRadius: Math.max(4, (biome.torchRadius || 7) - (index < 75 ? 1 : 2)),
      wallPalette: biome.wallPalette,
      floorPalette: donor.floorPalette || biome.floorPalette
    };
  }
}
