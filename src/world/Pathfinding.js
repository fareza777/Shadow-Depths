/**
 * Pathfinding — A* with a per-turn cache.
 *
 * Each turn the engine should call `invalidate()` once. Within a turn the same
 * (start, goal) query (e.g. multiple enemies pathing to the player) returns
 * the cached node-set without re-running A*.
 *
 * Movement model: 4-directional (N/S/E/W). Diagonals were rejected because
 * vision math + UI feel cleaner on a strict grid and Hoplite-style clarity
 * is a Pillar 1 goal.
 *
 * `findPath(floor, start, goal, opts)` returns:
 *   - array of {x,y} from start (inclusive) to goal (inclusive), or
 *   - null if no path exists.
 *
 * `opts.canPassEntity(x,y)` — predicate to ignore enemy blockers (useful when
 * an enemy is plotting a path through space the player will vacate).
 * `opts.ignoreWalls` — Shadow Wraith pathing.
 */
export class Pathfinding {
  constructor() {
    /** @type {Map<string, {x:number,y:number}[]|null>} */
    this._cache = new Map();
  }

  invalidate() {
    this._cache.clear();
  }

  /**
   * @param {import('./Floor.js').Floor} floor
   * @param {{x:number,y:number}} start
   * @param {{x:number,y:number}} goal
   * @param {{ canPassEntity?: (x:number,y:number)=>boolean, ignoreWalls?: boolean }} [opts]
   */
  findPath(floor, start, goal, opts = {}) {
    const key = Pathfinding._cacheKey(start, goal, opts);
    if (this._cache.has(key)) return this._cache.get(key);
    const path = Pathfinding._astar(floor, start, goal, opts);
    this._cache.set(key, path);
    return path;
  }

  /** Manhattan distance. */
  static distance(a, b) {
    return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  }

  // --- internal -------------------------------------------------------
  static _cacheKey(s, g, opts) {
    return `${s.x},${s.y}->${g.x},${g.y}|${opts.ignoreWalls ? 'w' : ''}`;
  }

  static _astar(floor, start, goal, opts) {
    if (start.x === goal.x && start.y === goal.y) return [start];

    const w = floor.width;
    const h = floor.height;
    const total = w * h;
    const startIdx = start.y * w + start.x;
    const goalIdx  = goal.y  * w + goal.x;

    // Zero-GC reusable typed-array workspace (generation-stamped for O(1) reset).
    if (_wsSize < total) {
      _wsSize = total;
      _wsSeen = new Uint32Array(total);
      _wsG = new Int32Array(total);
      _wsParent = new Int32Array(total);
      _wsGen = 0;
    }
    _wsGen = (_wsGen + 1) >>> 0;
    if (_wsGen === 0) {
      _wsSeen.fill(0);
      _wsGen = 1;
    }
    const gen = _wsGen;
    _wsHeap.clear();
    _wsSeen[startIdx] = gen;
    _wsG[startIdx] = 0;
    _wsParent[startIdx] = -1;
    _wsHeap.push(startIdx, 0);

    const passEnt = opts.canPassEntity;
    const ignoreWalls = !!opts.ignoreWalls;
    const tiles = floor.tiles;
    const gx = goal.x;
    const gy = goal.y;

    const maxPops = Math.min(total * 2, 1600);
    let pops = 0;
    while (_wsHeap.size > 0 && pops < maxPops) {
      pops += 1;
      const currentIdx = _wsHeap.pop();
      if (currentIdx === goalIdx) {
        return Pathfinding._reconstructFlat(_wsParent, currentIdx, w, total);
      }
      const cx = currentIdx % w;
      const cy = (currentIdx - cx) / w;
      const currentG = _wsG[currentIdx];

      for (let dir = 0; dir < 4; dir++) {
        const nx = cx + DIRS[dir][0];
        const ny = cy + DIRS[dir][1];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;

        const tile = tiles[ny][nx];
        if (!ignoreWalls && tile.isBlocking()) continue;
        if (!ignoreWalls && !tile.isWalkable()) continue;

        const nIdx = ny * w + nx;
        if (nIdx !== goalIdx) {
          const ent = floor.entityAt(nx, ny);
          if (ent && (!passEnt || !passEnt(nx, ny))) continue;
        }

        const tentativeG = currentG + 1;
        if (_wsSeen[nIdx] !== gen || tentativeG < _wsG[nIdx]) {
          _wsSeen[nIdx] = gen;
          _wsG[nIdx] = tentativeG;
          _wsParent[nIdx] = currentIdx;
          const f = tentativeG + Math.abs(nx - gx) + Math.abs(ny - gy);
          _wsHeap.push(nIdx, f);
        }
      }
    }
    return null;
  }

  static _reconstructFlat(parent, currentIdx, w, maxSteps) {
    const path = [];
    let idx = currentIdx;
    let steps = 0;
    while (idx >= 0 && steps < maxSteps) {
      steps++;
      const x = idx % w;
      const y = (idx - x) / w;
      path.push({ x, y });
      idx = parent[idx];
    }
    path.reverse();
    return path;
  }
}

const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]];

/** Pre-allocated flat binary min-heap (zero per-push array allocations). */
class FlatMinHeap {
  constructor(cap = 2048) {
    this._val = new Int32Array(cap);
    this._pri = new Int32Array(cap);
    this.size = 0;
  }
  clear() { this.size = 0; }
  _grow() {
    const nextCap = this._val.length * 2;
    const nv = new Int32Array(nextCap);
    const np = new Int32Array(nextCap);
    nv.set(this._val);
    np.set(this._pri);
    this._val = nv;
    this._pri = np;
  }
  push(value, priority) {
    if (this.size >= this._val.length) this._grow();
    let i = this.size++;
    const val = this._val;
    const pri = this._pri;
    val[i] = value;
    pri[i] = priority;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (pri[p] <= pri[i]) break;
      const tv = val[p], tp = pri[p];
      val[p] = val[i]; pri[p] = pri[i];
      val[i] = tv; pri[i] = tp;
      i = p;
    }
  }
  pop() {
    if (this.size === 0) return -1;
    const val = this._val;
    const pri = this._pri;
    const top = val[0];
    const n = --this.size;
    if (n > 0) {
      val[0] = val[n];
      pri[0] = pri[n];
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let s = i;
        if (l < n && pri[l] < pri[s]) s = l;
        if (r < n && pri[r] < pri[s]) s = r;
        if (s === i) break;
        const tv = val[s], tp = pri[s];
        val[s] = val[i]; pri[s] = pri[i];
        val[i] = tv; pri[i] = tp;
        i = s;
      }
    }
    return top;
  }
}

let _wsSize = 0;
let _wsSeen = null;
let _wsG = null;
let _wsParent = null;
let _wsGen = 0;
const _wsHeap = new FlatMinHeap(2048);
