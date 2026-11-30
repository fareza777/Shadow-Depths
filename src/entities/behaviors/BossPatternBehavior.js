/**
 * BossPatternBehavior — scripted boss phases with telegraphed slam.
 *
 * Patterns:
 *   slam (default) — wind-up + adjacent slam (Crypt Regent, Ash Titan, Iron Prior)
 *   oracle — ranged kite + periodic slam when closed
 *   phase_slam — phase pathing between slams (The Below, Veil Stalker, Void Seraph)
 *
 * Keeps previewIntent pure (no counter mutation).
 */
import { ChaseBehavior } from './ChaseBehavior.js';
import { RangedBehavior } from './RangedBehavior.js';
import { PhaseBehavior } from './PhaseBehavior.js';

const DIRS = [
  { dx: 1, dy: 0 }, { dx: -1, dy: 0 },
  { dx: 0, dy: 1 }, { dx: 0, dy: -1 }
];

export class BossPatternBehavior {
  /**
   * @param {{
   *   actEveryNTurns?:number,
   *   slamDamageBonus?:number,
   *   pattern?:'slam'|'oracle'|'phase_slam',
   *   preferredDistance?:number,
   *   range?:number
   * }} [params]
   */
  constructor(params = {}) {
    this.baseEvery = Math.max(1, params.actEveryNTurns ?? 2);
    this.slamBonus = params.slamDamageBonus ?? 2;
    this.pattern = params.pattern || 'slam';
    this._counter = 0;
    this._pendingSlam = false;
    this._pendingTiles = null;
    this._slamIndex = 0;
    this._inner = this.pattern === 'oracle'
      ? new RangedBehavior({
        preferredDistance: params.preferredDistance ?? 5,
        minDistance: params.minDistance ?? 3,
        range: params.range ?? 7
      })
      : this.pattern === 'phase_slam'
        ? new PhaseBehavior({ pathfindDistance: params.pathfindDistance ?? 7 })
        : new ChaseBehavior();
  }

  _phase(enemy) {
    const hp = enemy?.stats?.hp ?? 1;
    const max = Math.max(1, enemy?.stats?.hpMax ?? hp);
    const ratio = hp / max;
    if (ratio <= 0.3) return 3;
    if (ratio <= 0.6) return 2;
    return 1;
  }

  _every(phase) {
    if (phase >= 3) return 1;
    if (phase === 2) return Math.max(1, this.baseEvery - 1);
    return this.baseEvery;
  }

  decideAction(enemy, ctx) {
    const phase = this._phase(enemy);
    const every = this._every(phase);

    if (this._pendingSlam) {
      const tiles = this._pendingTiles;
      this._pendingSlam = false;
      this._pendingTiles = null;
      this._counter = 0;
      return this._slamOrFallback(enemy, ctx, phase, tiles);
    }

    this._counter += 1;
    const dist = this._manhattan(enemy, ctx.player);
    if (this._counter < every) {
      if (phase >= 2 && (dist === 1 || (dist <= 3 && this._slamIndex % 2 === 1))) {
        this._pendingSlam = true;
        this._pendingTiles = this._telegraphTiles(enemy, ctx, phase);
        return {
          type: 'wait',
          meta: {
            winding: true,
            slam: true,
            tiles: this._pendingTiles
          }
        };
      }
      return { type: 'wait', meta: { winding: true, phase } };
    }

    this._counter = 0;
    if (phase >= 2 && dist === 1) {
      return this._slamOrFallback(enemy, ctx, phase, null);
    }
    if (phase >= 2 && dist <= 3 && this._slamIndex % 2 === 1) {
      this._pendingSlam = true;
      this._pendingTiles = this._telegraphTiles(enemy, ctx, phase);
      return {
        type: 'wait',
        meta: {
          winding: true,
          slam: true,
          tiles: this._pendingTiles
        }
      };
    }
    this._slamIndex += 1;
    return this._inner.decideAction(enemy, ctx);
  }

  previewIntent(enemy, ctx) {
    const phase = this._phase(enemy);
    const every = this._every(phase);
    if (this._pendingSlam) {
      return {
        type: 'wait',
        meta: {
          winding: true,
          slam: true,
          tiles: this._pendingTiles || this._telegraphTiles(enemy, ctx, phase)
        }
      };
    }
    const next = this._counter + 1;
    const dist = this._manhattan(enemy, ctx.player);
    if (next < every) {
      if (phase >= 2 && (dist === 1 || (dist <= 3 && this._slamIndex % 2 === 1))) {
        return {
          type: 'wait',
          meta: {
            winding: true,
            slam: true,
            tiles: this._telegraphTiles(enemy, ctx, phase)
          }
        };
      }
      return { type: 'wait', meta: { winding: true, phase } };
    }
    if (phase >= 2 && dist === 1) {
      return {
        type: 'attack',
        target: { x: ctx.player.x, y: ctx.player.y },
        meta: { slam: true, phase }
      };
    }
    return this._inner.previewIntent?.(enemy, ctx)
      || this._inner.decideAction(enemy, ctx);
  }

  _slamOrFallback(enemy, ctx, phase, shockwaveTiles = null) {
    this._slamIndex += 1;
    if (shockwaveTiles && shockwaveTiles.length > 0) {
      return {
        type: 'attack',
        target: { x: ctx.player.x, y: ctx.player.y },
        meta: {
          slam: true,
          phase,
          shockwaveTiles,
          atkBonus: this.slamBonus + (phase >= 3 ? 2 : 1)
        }
      };
    }
    if (this._isAdjacent(enemy, ctx.player)) {
      return {
        type: 'attack',
        target: { x: ctx.player.x, y: ctx.player.y },
        meta: {
          slam: true,
          phase,
          atkBonus: this.slamBonus + (phase >= 3 ? 1 : 0)
        }
      };
    }
    return this._inner.decideAction(enemy, ctx);
  }

  _manhattan(enemy, player) {
    if (!enemy || !player) return 99;
    return Math.abs(enemy.x - player.x) + Math.abs(enemy.y - player.y);
  }

  /** Multi-pattern telegraphed tiles: 3-tile line shockwave, cross burst, or adjacent ring. */
  _telegraphTiles(enemy, ctx, phase) {
    const floor = ctx.floor;
    const player = ctx.player;
    if (!enemy || !floor) return [];
    const out = [];
    const add = (x, y) => {
      const t = floor.tileAt?.(x, y);
      const ok = t && (typeof t.isWalkable === 'function' ? t.isWalkable() : t.walkable);
      if (ok) out.push({ x, y });
    };
    if (this.pattern === 'phase_slam' && phase >= 2) {
      // 3×3 ring shockwave around the boss
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          add(enemy.x + dx, enemy.y + dy);
        }
      }
      return out;
    }
    if (this.pattern === 'oracle' && phase >= 2) {
      // Cardinal cross-beam (2 tiles each direction)
      for (const d of DIRS) {
        add(enemy.x + d.dx, enemy.y + d.dy);
        add(enemy.x + d.dx * 2, enemy.y + d.dy * 2);
      }
      return out;
    }
    // Slam pattern: 3-tile directional shockwave line toward player when > 1 tile away, else adjacent ring
    if (player && this._manhattan(enemy, player) > 1) {
      const dx = Math.abs(player.x - enemy.x) >= Math.abs(player.y - enemy.y)
        ? Math.sign(player.x - enemy.x) : 0;
      const dy = dx === 0 ? Math.sign(player.y - enemy.y) : 0;
      for (let step = 1; step <= 3; step++) add(enemy.x + dx * step, enemy.y + dy * step);
      if (out.length) return out;
    }
    return this._adjacentTiles(enemy, floor);
  }

  _isAdjacent(enemy, player) {
    if (!enemy || !player) return false;
    return Math.abs(enemy.x - player.x) + Math.abs(enemy.y - player.y) === 1;
  }

  _adjacentTiles(enemy, floor) {
    const out = [];
    if (!enemy) return out;
    for (const d of DIRS) {
      const x = enemy.x + d.dx;
      const y = enemy.y + d.dy;
      const t = floor?.tileAt?.(x, y);
      const ok = t && (typeof t.isWalkable === 'function' ? t.isWalkable() : t.walkable);
      if (ok) out.push({ x, y });
    }
    return out;
  }
}
