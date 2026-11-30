/**
 * MetaProgress — long-term player progression.
 *
 * Holds: highscore, runs_completed, runs_died, unlocks[], settings, and a
 * rolling run_history (last 10) for future analytics. All of it lives under
 * the single `meta` localStorage key, written through SaveManager.
 *
 * Scoring formula lives in `balance.json` so weekly tuning doesn't require
 * a rebuild (Section 10.3 of the brief).
 *
 * Unlock evaluation is intentionally idempotent — calling `recordRun()`
 * twice with the same summary won't double-add unlocks.
 */
import { LOG } from '../config/constants.js';

const HISTORY_LIMIT = 10;

const DEFAULT_META = Object.freeze({
  highscore: 0,
  runsCompleted: 0,
  runsDied: 0,
  unlocks: [],
  coins: 0,
  shopUpgrades: {},
  // Codex: ids of items and enemies the player has encountered across all
  // runs. Persists across deaths so the chronicle grows over time.
  discoveredItems: [],
  discoveredEnemies: [],
  discoveredBiomes: [],
  // Daily seed bookkeeping: { 'YYYY-MM-DD': bestScore }
  dailyScores: {},
  // Retention: 7-day daily login streak + offline Watchman's Cache timestamp.
  dailyReward: {
    lastClaimDate: null,
    streak: 0
  },
  // Hero Mastery XP per heroKind (ranks 1..10, 100 XP per rank) + Iron Seal ascension.
  heroMastery: {},
  bestFloorReached: 0,
  lastActiveAt: 0,
  settings: {
    volume: 0.6,
    vibration: true,
    ambient: true,
    showTutorial: true,
    orientation: 'portrait',
    locale: 'en',
    analyticsOptIn: false,
    reduceMotion: false,
    highContrastThreats: false,
    textScale: 1,
    graphicsQuality: 'high',
    theme: 'dark',
    ironSeal: 0,
    seenIntro: false
  },
  // Play Store one-time unlock. Pre-0.3.0 this meant "floors 11+ unlocked";
  // it now means "ads removed". Field names kept so old saves stay valid.
  premiumUnlocked: false,
  premiumUnlockedAt: null,
  premiumSource: null,
  runHistory: []
});

const COINS_PER_SCORE = 50;
export const DAILY_REWARD_COINS = Object.freeze([15, 25, 35, 50, 65, 80, 120]);
const OFFLINE_MIN_MS = 15 * 60 * 1000;       // 15 min minimum away
const OFFLINE_MAX_HOURS = 12;                 // cap at 12 hours
const OFFLINE_COINS_PER_HOUR = 4;             // up to 48 coins per return

function localDateKey(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function yesterdayDateKey(nowMs = Date.now()) {
  return localDateKey(nowMs - 24 * 60 * 60 * 1000);
}

export class MetaProgress {
  /**
   * @param {{ saveManager:object, balance:object, eventBus:object }} deps
   */
  constructor({ saveManager, balance, eventBus }) {
    this.save = saveManager;
    this.balance = balance;
    this.bus = eventBus;
    this._state = MetaProgress._clone(DEFAULT_META);
    this._wireDiscovery();
  }

  /**
   * Subscribe to gameplay events that drive codex progress. Discoveries
   * are appended idempotently — same id seen twice doesn't double-count.
   */
  _wireDiscovery() {
    if (!this.bus) return;
    this.bus.on('item:pickedUp', ({ item }) => {
      if (item?.id) this._discover('discoveredItems', item.id);
    });
    this.bus.on('entity:died', ({ entity }) => {
      if (entity?.kind === 'enemy' && entity.defId) {
        this._discover('discoveredEnemies', entity.defId);
      }
    });
    this.bus.on('floor:entered', ({ index: _i, name, biomeId }) => {
      // Map biome name → biome id by slug. Cheap; we want to know which
      // biomes the player has set foot in.
      if (biomeId) {
        this._discover('discoveredBiomes', biomeId);
      } else if (typeof name === 'string') {
        const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
        this._discover('discoveredBiomes', slug);
      }
    });
  }

  _discover(field, id) {
    if (!this._state[field]) this._state[field] = [];
    if (this._state[field].includes(id)) return;
    this._state[field].push(id);
    // Reward Codex curiosity with small immediate discovery coins.
    const bounty = field === 'discoveredBiomes' ? 10 : 3;
    this._state.coins = (this._state.coins || 0) + bounty;
    this.bus?.emit('codex:discovered', { field, id, bounty });
    this.bus?.emit('meta:coins', { earned: bounty, total: this._state.coins, source: 'codex' });
  }

  /** Mastery rank (1..10) & XP progress for a hero class. */
  heroMasteryInfo(heroKind = 'vigil') {
    const xp = Math.max(0, Number(this._state.heroMastery?.[heroKind] || 0));
    const rank = Math.min(10, 1 + Math.floor(xp / 100));
    const into = rank >= 10 ? 100 : (xp % 100);
    return {
      rank,
      xp,
      into,
      need: 100,
      hpBonus: (rank - 1) * 2,
      atkBonus: rank >= 4 ? 1 : 0,
      defBonus: rank >= 6 ? 1 : 0,
      cdReduction: rank >= 8 ? 1 : 0,
      torchBonus: rank >= 10 ? 1 : 0,
      critBonus: rank >= 10 ? 0.04 : 0
    };
  }

  maxUnlockedIronSeal() {
    const best = Number(this._state.bestFloorReached || 0);
    return Math.max(0, Math.min(5, Math.floor(best / 5)));
  }

  /** Load from storage. Returns the meta payload (also stored internally). */
  load() {
    const raw = this.save.loadMeta();
    if (!raw) return this._state;
    const migrated = this.save.migrate(raw).data || raw;
    this._state = MetaProgress._merge(DEFAULT_META, migrated);
    return this._state;
  }

  get state() { return this._state; }

  /**
   * Compute score from a run summary using balance.scoring.
   * @param {object} run summary { floorsCleared, enemiesDefeated, goldCollected, xpGained, turnsUsed, perfectFloors }
   */
  computeScore(run) {
    const s = this.balance.scoring;
    const efficiency = run.turnsUsed > 0 ? Math.floor(s.efficiencyNumerator / run.turnsUsed) : 0;
    return Math.max(0,
      (run.floorsCleared || 0) * s.perFloor
      + (run.enemiesDefeated || 0) * s.perEnemy
      + (run.goldCollected || 0)  * s.perGold
      + Math.floor((run.xpGained || 0) * s.perXP)
      + efficiency
      + (run.perfectFloors || 0)  * s.perfectFloorBonus
    );
  }

  /**
   * Persist a finished run (victory or death). Updates highscore, unlocks,
   * counts, history, and coin balance.
   * Emits 'meta:updated', 'meta:unlocked', 'meta:coins'.
   *
   * @param {object} runSummary
   * @returns {{ score:number, coinsEarned:number, isNewHighScore:boolean, unlocked:string[] }}
   */
  recordRun(runSummary) {
    const score = this.computeScore(runSummary);
    runSummary.score = score;
    runSummary.timestamp = Date.now();

    const wasHigh = score > this._state.highscore;
    if (wasHigh) this._state.highscore = score;

    const wasFirstRun = (this._state.runsCompleted || 0) + (this._state.runsDied || 0) === 0;
    if (runSummary.died) this._state.runsDied += 1;
    else this._state.runsCompleted += 1;

    // Coin reward — convert score to coins. Coin Magnet upgrade adds 20%.
    // First-run milestone bonus (+25) ensures a player can afford their first
    // Emporium upgrade immediately after Run 1.
    const magnetLevels = (this._state.shopUpgrades?.coin_magnet || 0);
    const activeSeal = Math.max(0, Math.min(5, Number(this._state.settings?.ironSeal || 0)));
    const coinMult = (1 + magnetLevels * 0.20) * (1 + activeSeal * 0.25);
    const baseCoins = Math.floor((score / COINS_PER_SCORE) * coinMult);
    const firstRunBonus = wasFirstRun ? 25 : 0;
    const coinsEarned = baseCoins + firstRunBonus;
    this._state.coins = (this._state.coins || 0) + coinsEarned;
    runSummary.coinsEarned = coinsEarned;
    if (firstRunBonus > 0) runSummary.firstRunBonus = firstRunBonus;
    this._state.lastActiveAt = Date.now();

    // Update Hero Mastery XP & deepest floor record (unlocks Iron Seals).
    const heroKind = runSummary.heroKind || this._state.settings?.lastHero || 'vigil';
    const masteryGain = Math.max(
      10,
      (runSummary.floorsCleared || 0) * 20
      + (runSummary.enemiesDefeated || 0) * 4
      + (!runSummary.died ? 120 : 0)
    );
    if (!this._state.heroMastery) this._state.heroMastery = {};
    this._state.heroMastery[heroKind] = (this._state.heroMastery[heroKind] || 0) + masteryGain;
    runSummary.masteryGain = masteryGain;
    const reached = Number(runSummary.floorReached || ((runSummary.floorsCleared || 0) + 1));
    if (reached > (this._state.bestFloorReached || 0)) {
      this._state.bestFloorReached = reached;
    }

    // Daily seed best score, if the run was a daily mode.
    if (runSummary.mode === 'daily') {
      const d = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      if (!this._state.dailyScores) this._state.dailyScores = {};
      const prev = this._state.dailyScores[key] || 0;
      if (score > prev) {
        this._state.dailyScores[key] = score;
        runSummary.dailyNewBest = true;
      }
    }

    // History (most recent first).
    this._state.runHistory.unshift({
      score,
      coinsEarned,
      died: !!runSummary.died,
      floorsCleared: runSummary.floorsCleared || 0,
      killedBy: runSummary.killedBy || null,
      timestamp: runSummary.timestamp
    });
    if (this._state.runHistory.length > HISTORY_LIMIT) {
      this._state.runHistory.length = HISTORY_LIMIT;
    }

    const newlyUnlocked = this._evaluateUnlocks(runSummary);

    this.save.saveMeta(this._state);
    this.bus?.emit('meta:updated', { meta: this._state, score, isNewHighScore: wasHigh });
    if (coinsEarned > 0) this.bus?.emit('meta:coins', { earned: coinsEarned, total: this._state.coins });
    for (const id of newlyUnlocked) this.bus?.emit('meta:unlocked', { id });

    return { score, coinsEarned, isNewHighScore: wasHigh, unlocked: newlyUnlocked };
  }

  // --- Daily Login Rewards (7-day streak) & Offline Watchman's Cache ---
  canClaimDailyReward(nowMs = Date.now()) {
    const last = this._state.dailyReward?.lastClaimDate || null;
    return last !== localDateKey(nowMs);
  }

  nextDailyRewardInfo(nowMs = Date.now()) {
    const dr = this._state.dailyReward || { lastClaimDate: null, streak: 0 };
    const today = localDateKey(nowMs);
    const claimedToday = dr.lastClaimDate === today;
    const continuing = dr.lastClaimDate === yesterdayDateKey(nowMs);
    const activeStreak = claimedToday ? (dr.streak || 1) : (continuing ? (dr.streak || 0) : 0);
    const dayIndex = claimedToday
      ? Math.max(0, (activeStreak - 1) % DAILY_REWARD_COINS.length)
      : (activeStreak % DAILY_REWARD_COINS.length);
    return {
      claimedToday,
      streak: activeStreak,
      dayNumber: dayIndex + 1,
      coins: DAILY_REWARD_COINS[dayIndex],
      schedule: DAILY_REWARD_COINS
    };
  }

  claimDailyReward(nowMs = Date.now()) {
    if (!this.canClaimDailyReward(nowMs)) return { ok: false, coins: 0 };
    const info = this.nextDailyRewardInfo(nowMs);
    const nextStreak = info.streak + 1;
    this._state.dailyReward = {
      lastClaimDate: localDateKey(nowMs),
      streak: nextStreak
    };
    this._state.coins = (this._state.coins || 0) + info.coins;
    this._state.lastActiveAt = nowMs;
    this.save.saveMeta(this._state);
    this.bus?.emit('meta:coins', { earned: info.coins, total: this._state.coins });
    this.bus?.emit('meta:updated', { meta: this._state });
    return { ok: true, coins: info.coins, dayNumber: info.dayNumber, streak: nextStreak };
  }

  pendingOfflineInfo(nowMs = Date.now()) {
    const last = Number(this._state.lastActiveAt || 0);
    if (!last || nowMs <= last) return { coins: 0, elapsedMs: 0, ready: false };
    const elapsedMs = Math.max(0, nowMs - last);
    if (elapsedMs < OFFLINE_MIN_MS) return { coins: 0, elapsedMs, ready: false };
    const hours = Math.min(OFFLINE_MAX_HOURS, elapsedMs / (60 * 60 * 1000));
    const coins = Math.max(2, Math.floor(hours * OFFLINE_COINS_PER_HOUR));
    return { coins, elapsedMs, ready: coins > 0 };
  }

  claimOfflineRewards(nowMs = Date.now()) {
    const info = this.pendingOfflineInfo(nowMs);
    if (!info.ready) return { ok: false, coins: 0 };
    this._state.coins = (this._state.coins || 0) + info.coins;
    this._state.lastActiveAt = nowMs;
    this.save.saveMeta(this._state);
    this.bus?.emit('meta:coins', { earned: info.coins, total: this._state.coins });
    this.bus?.emit('meta:updated', { meta: this._state });
    return { ok: true, coins: info.coins };
  }

  touchActive(nowMs = Date.now()) {
    if (!this._state.lastActiveAt) {
      this._state.lastActiveAt = nowMs;
      this.save.saveMeta(this._state);
    }
  }

  /**
   * Purchase a shop upgrade. Returns true if the purchase succeeded.
   * @param {object} upgradeDef entry from data/shop.json
   */
  purchaseUpgrade(upgradeDef) {
    if (!upgradeDef || !upgradeDef.id) return false;
    const currentLevel = this._state.shopUpgrades[upgradeDef.id] || 0;
    if (currentLevel >= (upgradeDef.maxLevel || 1)) return false;
    const cost = MetaProgress.nextUpgradeCost(upgradeDef, currentLevel);
    if (this._state.coins < cost) return false;
    this._state.coins -= cost;
    this._state.shopUpgrades[upgradeDef.id] = currentLevel + 1;
    this.save.saveMeta(this._state);
    this.bus?.emit('meta:purchased', { id: upgradeDef.id, level: currentLevel + 1, cost });
    return true;
  }

  /** Cost to buy the NEXT level of a tiered upgrade. */
  static nextUpgradeCost(upgradeDef, currentLevel = 0) {
    const base = upgradeDef.cost ?? 0;
    const growth = upgradeDef.costGrowth ?? 0;
    return base + growth * currentLevel;
  }

  upgradeLevel(id) {
    return this._state.shopUpgrades[id] || 0;
  }

  /**
   * Update a single settings key and persist.
   */
  setSetting(key, value) {
    this._state.settings[key] = value;
    this.save.saveMeta(this._state);
    this.bus?.emit('settings:changed', { key, value });
  }

  /** True when the one-time ad-free unlock is owned. */
  isPremium() {
    return !!this._state.premiumUnlocked;
  }

  /**
   * Persist premium entitlement after a successful Play purchase / restore.
   * @param {{ source?:string }} [opts]
   */
  unlockPremium(opts = {}) {
    if (this._state.premiumUnlocked) return false;
    this._state.premiumUnlocked = true;
    this._state.premiumUnlockedAt = Date.now();
    this._state.premiumSource = opts.source || 'purchase';
    this.save.saveMeta(this._state);
    this.bus?.emit('meta:premiumUnlocked', {
      source: this._state.premiumSource,
      at: this._state.premiumUnlockedAt
    });
    return true;
  }

  // --- unlocks --------------------------------------------------------
  isUnlocked(id) {
    return this._state.unlocks.includes(id);
  }

  _evaluateUnlocks(runSummary) {
    const newlyUnlocked = [];
    const list = this.balance.unlocks || [];
    for (const u of list) {
      if (this._state.unlocks.includes(u.id)) continue;
      const meetsScore = (u.threshold ?? Infinity) <= this._state.highscore;
      const meetsFloor = u.requireFloorCleared === undefined
        ? true
        : (runSummary.floorsCleared || 0) >= u.requireFloorCleared;
      if (meetsScore && meetsFloor) {
        this._state.unlocks.push(u.id);
        newlyUnlocked.push(u.id);
        console.log(LOG.SAVE, `unlocked "${u.id}"`);
      }
    }
    return newlyUnlocked;
  }

  // --- utility --------------------------------------------------------
  static _clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  /** Shallow-per-section merge with array replacement, similar to balance.js. */
  static _merge(defaults, override) {
    const out = MetaProgress._clone(defaults);
    if (!override || typeof override !== 'object') return out;
    for (const k of Object.keys(out)) {
      const o = override[k];
      if (o === undefined) continue;
      if (Array.isArray(out[k])) {
        out[k] = Array.isArray(o) ? o : out[k];
      } else if (out[k] && typeof out[k] === 'object') {
        out[k] = { ...out[k], ...o };
      } else {
        out[k] = o;
      }
    }
    return out;
  }
}
