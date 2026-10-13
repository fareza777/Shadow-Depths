/**
 * EnemyFactory — spawn helpers extracted from GameScene.
 */
import { Enemy } from '../entities/Enemy.js';
import { ChaseBehavior } from '../entities/behaviors/ChaseBehavior.js';
import { RangedBehavior } from '../entities/behaviors/RangedBehavior.js';
import { ErraticBehavior } from '../entities/behaviors/ErraticBehavior.js';
import { HeavyBehavior } from '../entities/behaviors/HeavyBehavior.js';
import { PhaseBehavior } from '../entities/behaviors/PhaseBehavior.js';
import { BossPatternBehavior } from '../entities/behaviors/BossPatternBehavior.js';
import { rollEliteAffixes, forcedEliteAffixes, makeElite } from '../gameplay/eliteAffixes.js';
import { LOG } from '../config/constants.js';
import { curseOf, curseEliteOpts, curseEnemyAtkMul } from '../gameplay/depthCurses.js';

export const BEHAVIOR_MAP = {
  chase: ChaseBehavior,
  ranged: RangedBehavior,
  erratic: ErraticBehavior,
  heavy: HeavyBehavior,
  phase: PhaseBehavior,
  boss_pattern: BossPatternBehavior
};

/**
 * A boss that guards several floors can be tuned per floor (`byFloor` in its
 * behaviorParams, keyed by 1-based floor number): `actEveryNTurns` sets its
 * tempo, `atkMul` scales its attack. Without this, one stat block meant for
 * floor 100 also lands on floor 80, where the player is much weaker — the
 * fight was hardest at 80 and easiest at 100.
 * @param {object} def
 * @param {object} floor
 * @returns {{ actEveryNTurns?: number, atkMul?: number } | null}
 */
export function floorTuning(def, floor) {
  const index = floor?.definition?.index;
  if (typeof index !== 'number') return null;
  return def.behaviorParams?.byFloor?.[String(index + 1)] ?? null;
}

function behaviorParamsFor(def, tuning) {
  const tempo = tuning?.actEveryNTurns;
  return tempo == null ? def.behaviorParams : { ...def.behaviorParams, actEveryNTurns: tempo };
}

function applyAtkTuning(enemy, tuning) {
  if (typeof tuning?.atkMul !== 'number') return;
  enemy.stats.atk = Math.max(1, Math.round(enemy.stats.atk * tuning.atkMul));
}

/**
 * The deepest boss grows a little with every relic the player carries
 * (`atkPerRelic`), so a full relic set still helps but never trivialises the
 * finale — and a player with few relics still faces a winnable fight.
 */
function applyRelicScaling(enemy, def, relicCount) {
  const per = def.behaviorParams?.atkPerRelic;
  if (typeof per !== 'number' || !(relicCount > 0)) return;
  enemy.stats.atk = Math.max(1, Math.round(enemy.stats.atk * (1 + per * relicCount)));
}

/** Restless Dead: every enemy on the floor hits harder. */
function applyCurseAtk(enemy, floor) {
  const mul = curseEnemyAtkMul(curseOf(floor));
  if (mul !== 1) enemy.stats.atk = Math.max(1, Math.round(enemy.stats.atk * mul));
}

/**
 * @param {object} deps
 * @param {object} deps.content
 * @param {object} deps.itemFactory
 * @param {object} deps.rng
 * @param {Function} deps.enemyScale
 */
export function spawnFloorEntities(floor, spawns, deps) {
  const { content, itemFactory, rng, enemyScale } = deps;
  const relicCount = typeof deps.relicCount === 'function' ? deps.relicCount() : 0;
  const depthScale = floor.definition?.depthScale || 1;
  const diff = typeof enemyScale === 'function' ? enemyScale() : (enemyScale || 1);
  const depthIdx = floor.definition?.index ?? 0;
  const eliteOpts = curseEliteOpts(curseOf(floor), floor.definition?.eliteChanceMul || 1);
  const eliteRng = rng.fork(`elite:${depthIdx}`);
  const behaviors = deps.behaviors || BEHAVIOR_MAP;

  for (const s of spawns.enemies) {
    try {
      const def = content.enemies[s.defId];
      if (!def) { console.warn(LOG.ENTITY, `no enemy def "${s.defId}"`); continue; }
      const BehaviorCls = behaviors[def.behavior] || ChaseBehavior;
      const tuning = floorTuning(def, floor);
      const behavior = new BehaviorCls(behaviorParamsFor(def, tuning));
      const enemy = new Enemy(def, behavior, { x: s.x, y: s.y }, depthScale, diff);
      applyAtkTuning(enemy, tuning);
      applyRelicScaling(enemy, def, relicCount);
      applyCurseAtk(enemy, floor);
      if (!s.defId.startsWith('boss_') && !s.defId.startsWith('subboss_')) {
        let affixes = rollEliteAffixes(eliteRng, depthIdx, eliteOpts);
        if (!affixes.length && s.forceElite) affixes = forcedEliteAffixes(eliteRng, depthIdx);
        if (affixes.length) makeElite(enemy, affixes, depthIdx);
      }
      // The generator marks one spawn as the floor's keybearer; carry that
      // through so GameScene can drop the vault key where it dies.
      if (s.carriesKey) enemy.carriesKey = true;
      enemy.snapRender();
      floor.addEntity(enemy);
    } catch (err) {
      console.warn(LOG.ENTITY, `spawn failed for "${s.defId}":`, err);
    }
  }
  for (const s of spawns.items) {
    try {
      const stack = s.count ?? 1;
      const item = s.affixes
        ? itemFactory.createWithAffix(s.defId, s.affixes, stack)
        : itemFactory.create(s.defId, stack);
      if (item) floor.addItem(s.x, s.y, item);
    } catch (err) {
      console.warn(LOG.ITEM, `item spawn failed for "${s.defId}":`, err);
    }
  }
}

export function createEnemy(defId, pos, floor, deps) {
  const { content, enemyScale, behaviors } = deps;
  const relicCount = typeof deps.relicCount === 'function' ? deps.relicCount() : 0;
  const def = content.enemies[defId];
  if (!def) return null;
  const map = behaviors || BEHAVIOR_MAP;
  const BehaviorCls = map[def.behavior] || ChaseBehavior;
  const tuning = floorTuning(def, floor);
  const behavior = new BehaviorCls(behaviorParamsFor(def, tuning));
  const scale = typeof enemyScale === 'function' ? enemyScale() : (enemyScale || 1);
  const enemy = new Enemy(def, behavior, pos, floor.definition?.depthScale || 1, scale);
  applyAtkTuning(enemy, tuning);
  applyRelicScaling(enemy, def, relicCount);
  applyCurseAtk(enemy, floor);
  enemy.snapRender();
  return enemy;
}
