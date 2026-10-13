/**
 * Headless playthrough harness.
 *
 * Runs the real game — real floor generation, real enemy AI, real combat and
 * status effects — with a simple bot standing in for the player, so balance
 * failures that only show up deep in a run (the floor-24 freeze lock from a
 * Play Store review) can be reproduced and measured on every floor 1–100.
 *
 * Only presentation is stubbed: HUD, minimap, lighting UI and saves.
 * Lighting itself is real, because enemy behaviour depends on visibility.
 */
import { GameScene } from '../../src/core/GameScene.js';
import { EventBus } from '../../src/core/EventBus.js';
import { LightingSystem } from '../../src/rendering/LightingSystem.js';
import { StatusEffects } from '../../src/combat/StatusEffects.js';
import { Equipment } from '../../src/items/Equipment.js';
import { DEFAULT_BALANCE, mergeBalance } from '../../src/config/balance.js';
import { TILE } from '../../src/config/constants.js';
import { applyDescendTransition } from '../../src/core/DescendFlow.js';
import { rollRelicChoices, grantRelic } from '../../src/gameplay/relics.js';
import { loadSetDefs } from '../../src/items/Sets.js';
import { loadRecipes } from '../../src/items/Crafting.js';
import { repairItemDefStats } from '../../src/items/canonicalStats.js';
import itemsData from '../../data/items.json';
import enemiesData from '../../data/enemies.json';
import floorsData from '../../data/floors.json';
import balanceData from '../../data/balance.json';
import biomesData from '../../data/biomes.json';
import skillsData from '../../data/skills.json';
import setsData from '../../data/sets.json';
import materialsData from '../../data/materials.json';
import recipesData from '../../data/recipes.json';

let _content = null;
function content() {
  if (_content) return _content;
  loadSetDefs(setsData);
  loadRecipes(recipesData);
  const items = JSON.parse(JSON.stringify(itemsData));
  Object.assign(items, materialsData.materials || {});
  repairItemDefStats(items);
  _content = {
    items,
    enemies: enemiesData,
    floors: floorsData,
    balance: balanceData,
    biomes: biomesData,
    skills: skillsData,
    shop: {}, lore: {}, achievements: []
  };
  return _content;
}

export function makeScene(seed) {
  const bus = new EventBus();
  const balance = mergeBalance(balanceData) || DEFAULT_BALANCE;
  const noop = () => {};
  const scene = new GameScene({
    bus, balance, content: content(), seed,
    state: { state: { time: 0, meta: { settings: { showTutorial: false } } }, setRun: noop, patch: noop },
    lighting: new LightingSystem(balance),
    hud: { render: noop },
    minimap: { render: noop, toggle: noop },
    inventoryUI: { open: false, render: noop, hide: noop, toggle: noop, handleInput: () => false },
    mobileControls: { setContext: noop, renderBackground: noop, renderControls: noop },
    quickUseBar: { _pressed: -1, setContext: noop },
    saveManager: { saveRun: noop, saveMeta: noop }
  });
  scene._saveRun = noop;
  scene._flushRunSave = noop;
  return { scene, bus };
}

/** Move straight down to `floorIndex` through the real descend transition. */
export function warpTo(scene, floorIndex) {
  while (scene.dungeon.currentIndex < floorIndex) {
    const next = scene.dungeon.descend();
    if (applyDescendTransition(scene, next) !== 'ok') return false;
    scene._emitFloorEntered(scene.dungeon.currentIndex, scene.floor);
  }
  scene.lighting.compute(scene.floor, scene.player, scene.player.torchRadius || 5);
  return true;
}

/**
 * Give the stand-in the strength a reasonable player would bring to this
 * depth: the level the XP curve would deliver, and the best gear the item
 * table allows. The point is to measure fairness, not to punish a weak bot —
 * a death here should mean the floor is unfair, not that the bot is under-
 * geared.
 */
function outfit(scene, floorIndex) {
  const p = scene.player;
  const targetLevel = Math.min(p.maxLevel || 99, 1 + Math.floor(floorIndex * 0.55));
  while (p.level < targetLevel) p._levelUp();
  p.stats.hp = p.stats.hpMax;

  const floorNum = floorIndex + 1;
  const defs = content().items;
  const primary = { weapon: 'atk', armor: 'def', helm: 'def', legs: 'def' };
  for (const [slot, stat] of Object.entries(primary)) {
    let best = null;
    for (const d of Object.values(defs)) {
      if (d.slot !== slot || (d.floorMin ?? 1) > floorNum || d.spawnWeight === 0) continue;
      if (slot === 'weapon' && (d.stats?.attackRange ?? 1) > 1) continue;   // melee bot
      if (!best || (d.stats?.[stat] ?? 0) > (best.stats?.[stat] ?? 0)) best = d;
    }
    if (!best) continue;
    const item = scene.itemFactory.create(best.id, 1);
    if (!item || !p.inventory.add(item)) continue;
    const idx = p.inventory.findSlotOf(best.id);
    if (idx >= 0) Equipment.equipFromSlot(p, p.inventory, idx);
  }
  // A few healing potions, as any player at this depth would carry.
  const potion = Object.values(defs).find((d) => /heal/i.test(d.id) && d.type === 'consumable');
  if (potion) for (let i = 0; i < 3; i++) {
    const it = scene.itemFactory.create(potion.id, 1);
    if (it) p.inventory.add(it);
  }
}

/**
 * One relic per boss already behind the player (opt-in: SIM_RELICS=1, or
 * SIM_RELIC_ONLY=<id>). Granted before the warp, as in real play, so the
 * floor's enemies spawn seeing the relics the player carries.
 */
function grantSimRelics(scene, floorIndex) {
  const p = scene.player;
  if (process.env.SIM_RELIC_ONLY) grantRelic(p, process.env.SIM_RELIC_ONLY);
  else if (process.env.SIM_RELICS) {
    for (let boss = 9; boss < floorIndex; boss += 10) {
      // A real run spends Phoenix Feather once; a per-floor sim would hand
      // out a fresh extra life on every floor, so skip it there.
      const choices = rollRelicChoices(scene.seed, boss, p.relics).filter((id) => id !== 'phoenix_feather');
      if (choices.length) grantRelic(p, choices[0]);
    }
  }
}

const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]];

function adjacentEnemy(scene) {
  const { player: p, floor } = scene;
  for (const [dx, dy] of DIRS) {
    const e = floor.entityAt(p.x + dx, p.y + dy);
    if (e && e.kind === 'enemy' && !e.isDead) return { dx, dy };
  }
  return null;
}

function healSlot(p) {
  for (let i = 0; i < p.inventory.slots.length; i++) {
    const it = p.inventory.slots[i];
    if (it && !it.slot && /heal/i.test(it.id)) return i;
  }
  return -1;
}

function stepToward(scene, goal) {
  const { player: p, floor } = scene;
  const path = scene.pathfinding.findPath(floor, { x: p.x, y: p.y }, goal,
    { canPassEntity: (e) => e.kind === 'enemy' });
  if (!path || path.length < 2) return false;
  const next = path[1];
  scene.handleInput({ type: 'move', dx: next.x - p.x, dy: next.y - p.y });
  return true;
}

function nearestEnemy(scene) {
  const { player: p, floor } = scene;
  let best = null, bestD = Infinity;
  for (const e of floor.enemies()) {
    if (e.isDead) continue;
    const d = Math.abs(e.x - p.x) + Math.abs(e.y - p.y);
    if (d < bestD) { best = e; bestD = d; }
  }
  return best;
}

/**
 * Play one floor. The bot clears what it meets, heals when low, and heads for
 * the stairs. Returns per-floor measurements.
 */
export function playFloor({ seed, floorIndex, maxTurns = 500, clearFirst = true, bossOnly = false }) {
  const { scene, bus } = makeScene(seed);
  const damageBy = {};
  bus.on('entity:damaged', ({ entity, amount, source }) => {
    if (entity?.kind !== 'player' || !(amount > 0)) return;
    const key = typeof source === 'string' ? source : (source?.defId || source?.kind || 'other');
    damageBy[key] = (damageBy[key] || 0) + amount;
  });
  const report = {
    damageBy,
    seed, floor: floorIndex + 1, turns: 0, incapTurns: 0, maxIncapStreak: 0,
    died: false, killedBy: null, diedHelpless: false, reachedStairs: false,
    error: null, biome: null, enemies: 0,
    peakPoison: 0, poisonDamage: 0, hpMax: 0
  };
  try {
    scene._enterImpl();
    grantSimRelics(scene, floorIndex);
    if (floorIndex > 0 && !warpTo(scene, floorIndex)) {
      report.error = 'warp failed';
      return report;
    }
    outfit(scene, floorIndex);
    report.player = { lvl: scene.player.level, hp: scene.player.stats.hpMax,
      atk: scene.player.stats.atk + (scene.player.modifierAtk?.() || 0),
      def: scene.player.stats.def + (scene.player.modifierDef?.() || 0) };
    if (bossOnly) {
      // Duel: strip the floor down to its boss so the boss alone is measured.
      for (const e of scene.floor.enemies()) if (!/^(sub)?boss_/.test(e.defId)) scene.floor.removeEntity(e);
      const boss = scene.floor.enemies()[0];
      report.bossWon = false;
      if (boss) bus.on('entity:died', ({ entity }) => { if (entity === boss) report.bossWon = true; });
    }
    report.biome = scene.floor.definition?.biomeId || null;
    report.curse = scene.floor.definition?.curse || null;
    report.enemies = scene.floor.enemies().length;

    let streak = 0;
    const recentIncap = [];
    for (let t = 0; t < maxTurns; t++) {
      const p = scene.player;
      if (p.isDead) break;
      report.turns++;
      report.hpMax = p.stats.hpMax;
      const poison = p.statusEffects.find((e) => e.id === 'poison');
      if (poison) {
        report.peakPoison = Math.max(report.peakPoison, poison.value);
        report.poisonDamage += Math.min(poison.value, p.stats.hp);
      }

      const incap = StatusEffects.shouldSkipTurn(p);
      recentIncap.push(incap);
      if (recentIncap.length > 4) recentIncap.shift();

      if (incap) {
        report.incapTurns++;
        streak++;
        report.maxIncapStreak = Math.max(report.maxIncapStreak, streak);
        scene.handleInput({ type: 'wait' });
        continue;
      }
      streak = 0;

      const adj = adjacentEnemy(scene);
      if (p.stats.hp < p.stats.hpMax * 0.4) {
        const h = healSlot(p);
        if (h >= 0) { scene._playerUseSlot(h); continue; }
      }
      if (adj) { scene.handleInput({ type: 'move', ...adj }); continue; }

      const tile = scene.floor.tileAt(p.x, p.y);
      const enemiesLeft = scene.floor.enemies().filter((e) => !e.isDead).length;
      if (tile?.type === TILE.STAIRS_DOWN && (!clearFirst || enemiesLeft === 0)) {
        report.reachedStairs = true;
        break;
      }

      const target = clearFirst && enemiesLeft > 0 ? nearestEnemy(scene) : scene.floor.stairsDown;
      if (target && stepToward(scene, { x: target.x, y: target.y })) continue;
      if (scene.floor.stairsDown && stepToward(scene, scene.floor.stairsDown)) continue;
      scene.handleInput({ type: 'wait' });
    }
    // Why did a run end without dying or reaching the stairs?
    if (!scene.player.isDead && !report.reachedStairs) {
      const p = scene.player, st = scene.floor.stairsDown;
      const alive = scene.floor.enemies().filter((e) => !e.isDead);
      report.enemiesLeft = alive.map((e) => e.defId);
      report.hasStairs = !!st;
      report.stairsReachable = !!st && !!scene.pathfinding.findPath(scene.floor, { x: p.x, y: p.y },
        { x: st.x, y: st.y }, { canPassEntity: () => true });
      report.enemiesReachable = alive.map((e) => !!scene.pathfinding.findPath(scene.floor,
        { x: p.x, y: p.y }, { x: e.x, y: e.y }, { canPassEntity: () => true }));
      report.floorType = scene.floor.definition?.type || 'normal';
    }
    report.hpLeftPct = scene.player.isDead ? 0 : scene.player.stats.hp / scene.player.stats.hpMax;
    if (scene.player.isDead) {
      report.died = true;
      report.killedBy = scene.player.runStats?.killedBy || null;
      // Helpless: incapacitated for most of the turns leading to death.
      report.diedHelpless = recentIncap.filter(Boolean).length >= 3;
    }
  } catch (err) {
    report.error = String(err?.stack || err).split('\n').slice(0, 3).join(' | ');
  }
  return report;
}

/** Floors where a given enemy id can spawn, from the real spawn tables. */
export function enemyIds() {
  return Object.keys(enemiesData);
}
