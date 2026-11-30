/**
 * GameScene — in-game scene. Owns the turn engine + active dungeon.
 *
 * Lives in src/core/ because it's orchestration glue (it ties together
 * CombatSystem, Dungeon, Renderer, HUD) rather than UI or world data. The
 * brief lists scenes loosely; I picked core over a new src/scenes/ folder
 * to avoid expanding the mandated structure.
 *
 * Turn order (Section 7.1 of the brief):
 *   1. Player action validated + executed.
 *   2. Player status effects tick.
 *   3. Each enemy decides + acts (closest-first).
 *   4. Enemy status effects tick.
 *   5. Lighting recomputed; render next frame.
 *
 * Per-frame work is delegated to Renderer + ParticleSystem; this scene does
 * no per-tick simulation. Update() is empty by design.
 */
import {
  TILE, TILE_SIZE, LOG, COLOR, FONT_DISPLAY, FONT_BODY, FONT_MONO, uiSize
} from '../config/constants.js';
import { Layout, reduceMotionEnabled } from '../config/layoutMetrics.js';
import { enemyCombatScale } from '../config/balance.js';
import { Player } from '../entities/Player.js';
import { heroDef } from '../rendering/heroSprites.js';
import { chooseForgeOffers, craft, getRecipe, temperWeapon, socketWeaponCore } from '../items/Crafting.js';
import { compareToEquipped, salvageItem, salvageAllWeak, salvageValue } from '../items/LootAdvisor.js';
import { createFloorBounty, advanceFloorBounty } from '../gameplay/floorBounty.js';
import { Haptics } from '../platform/haptics.js';
import { identify } from '../items/Identification.js';
import {
  beginPlayerTurnPassives, effectiveTorchRadius, markHeroMoved, onHeroDescend,
  tickHeroPassivesEndOfTurn
} from '../gameplay/heroPassives.js';
import {
  resetFloorModifiers, EVENT_LABELS, INTERACT_EVENT_KINDS, isGuaranteedMerchantFloor
} from '../gameplay/floorEvents.js';
import {
  findInteractTarget, findInteractAt, findAdjacentInteract,
  buildEventPanelConfig, applyRestAlcove, applyMysteryChest,
  tryTriggerAmbush, tickAmbientHazard, revealRandomRoom, markInteractUsed
} from '../gameplay/floorEventRuntime.js';

/** Per-hero stat overrides (atk/def/dex/torchRadius) for new Player(). */
function heroStatOverrides(kind) {
  const def = heroDef(kind);
  return def ? { ...def.stats } : null;
}
import { HAZARDS, hazardDamage } from '../gameplay/hazards.js';
import { applyBiomeTurnTick, describeBiomeMechanic, getBiomeMechanic, applyBiomePressureStep } from '../gameplay/biomeMechanics.js';
import { DEPTH_CURSES, curseOf, curseBleedDamage } from '../gameplay/depthCurses.js';
import { RELICS, rollRelicChoices, grantRelic, onRelicDescend } from '../gameplay/relics.js';
import {
  RELIC_ALTAR_KIND, placeRelicAltar, relicPanelConfig, takeRelic
} from '../gameplay/relicAltar.js';
import { gateDescend, applyDescendTransition } from './DescendFlow.js';
import { StatusEffects } from '../combat/StatusEffects.js';
import { Inventory } from '../items/Inventory.js';
import { ItemFactory } from '../items/ItemFactory.js';
import { applyCanonicalItemStats } from '../items/canonicalStats.js';
import { Equipment } from '../items/Equipment.js';
import { findQuickUseSlots } from '../items/quickUse.js';
import { Dungeon } from '../world/Dungeon.js';
import { Pathfinding } from '../world/Pathfinding.js';
import { CombatSystem } from '../combat/CombatSystem.js';
import { SpellSystem } from '../combat/SpellSystem.js';
import { tickTriggerCooldowns } from '../combat/TriggerSystem.js';
import { RNG } from './RNG.js';
import { runEnemyTurns } from './EnemyTurnRunner.js';
import { RunPersistence } from './RunPersistence.js';
import { MobileControls } from '../ui/MobileControls.js';
import { QuickUseBar } from '../ui/QuickUseBar.js';
import { perfMeter } from '../debug/PerfMeter.js';

import { ChaseBehavior } from '../entities/behaviors/ChaseBehavior.js';
import { RangedBehavior, hasLineOfSight } from '../entities/behaviors/RangedBehavior.js';
import { ErraticBehavior } from '../entities/behaviors/ErraticBehavior.js';
import { HeavyBehavior } from '../entities/behaviors/HeavyBehavior.js';
import { PhaseBehavior } from '../entities/behaviors/PhaseBehavior.js';
import { BossPatternBehavior } from '../entities/behaviors/BossPatternBehavior.js';
import { createEnemy, spawnFloorEntities } from './EnemyFactory.js';
import { prewarmVectorEnemies } from '../rendering/enemySpritesVector.jsx';

const BEHAVIORS = {
  chase: ChaseBehavior,
  ranged: RangedBehavior,
  erratic: ErraticBehavior,
  heavy: HeavyBehavior,
  phase: PhaseBehavior,
  boss_pattern: BossPatternBehavior
};

/** Enemies farther than this (and not visible) skip AI for the turn. */
const ACTIVE_ENEMY_DISTANCE = 8;
/** Cap how many nearest enemies actually pathfind/act per player turn. */
const MAX_ACTING_ENEMIES = 8;

export class GameScene {
  /**
   * @param {{
   *   bus:object, state:object, content:object, balance:object,
   *   hud:object, minimap:object, inventoryUI:object, lighting:object,
   *   seed?:number
   * }} deps
   */
  constructor(deps) {
    this.bus = deps.bus;
    this.state = deps.state;
    this.content = deps.content;
    this.balance = deps.balance;
    this.hud = deps.hud;
    this.minimap = deps.minimap;
    this.inventoryUI = deps.inventoryUI;
    this.skillPicker = deps.skillPicker || null;
    this.skillsModal = deps.skillsModal || null;
    this.vigil = deps.vigilScreen || null;
    this.controls = deps.mobileControls || new MobileControls({ bus: this.bus });
    this.quickUse = deps.quickUseBar || new QuickUseBar({ bus: this.bus });
    this.pause = deps.pauseOverlay || null;
    this.crafting = deps.craftingPanel || null;
    this.floorEvents = deps.floorEventPanel || null;
    this.tutorial = deps.tutorial || null;
    this.meta = deps.metaProgress || null;
    this.billing = deps.billingService || null;
    this.paywall = deps.paywallOverlay || null;
    this.ads = deps.adService || null;
    this.reviveAfterReward = !!deps.reviveAfterReward;
    this.lighting = deps.lighting;
    this.renderer = deps.renderer || null; // optional; used for tap→tile
    this.save = deps.saveManager || null;
    this.resumeSnapshot = deps.resumeSnapshot || null;

    this.seed = this.resumeSnapshot?.seed ?? deps.seed ?? RNG.newSeed();
    this.mode = this.resumeSnapshot?.mode || deps.mode || 'normal'; // 'normal' | 'daily'
    this.heroKind = this.resumeSnapshot?.heroKind || deps.heroKind || 'vigil';
    this.rng = new RNG(this.seed, 'run');
    this.pathfinding = new Pathfinding();
    this.combat = new CombatSystem({
      bus: this.bus, balance: this.balance,
      rng: this.rng, pathfinding: this.pathfinding
    });
    this.spells = new SpellSystem({
      bus: this.bus,
      combat: this.combat,
      getPlayer: () => this.player,
      getFloor: () => this.floor,
      getFloorIndex: () => this.dungeon?.currentIndex ?? 0
    });

    this.itemFactory = new ItemFactory(this.content.items);
    this.dungeon = new Dungeon({
      balance: this.balance, rng: this.rng, content: this.content, mode: this.mode
    });

    this.player = null;
    this.floor = null;
    this._floorBanner = null;
    this._lootToast = null;
    this._inspectedEnemy = null;
    this._floorBounty = null;
    this._groundLootRects = null;
    this._walkTarget = null;
    this._walkTimer = null;
    this._forgeOffers = {};
    this._forgeUsed = {};
    this._processingTurn = false;
    this._skillOfferSavePending = false;
    this._runEnded = false;
    this._busHandlers = [];
    this.runPersistence = new RunPersistence(this);
    this._wireCommands();
    this._wireDeathCleanup();
    this._wirePresentationEvents();
    this._wireCraftingEvents();
    this._wireIdentification();
    this._wireHazards();
    this._listen('combat:detonateBarrel', ({ x, y }) => {
      this._detonateOilBarrelAt(x, y);
    });
    this._listen('entity:died', ({ entity, killer }) => {
      if (entity?.kind === 'enemy' && killer?.kind === 'player') this._advanceBounty('kill', 1);
    });
    this._listen('crate:broken', () => this._advanceBounty('prop', 1));
    this._listen('combat:parry', () => this._advanceBounty('parry', 1));
    this._listen('combat:wallSlam', () => this._advanceBounty('wallSlam', 1));
    this._listen('combat:hazardSlam', () => this._advanceBounty('hazardSlam', 1));
    this._listen('combat:streak', ({ streak }) => this._advanceBounty('streak', streak || 0));
  }

  exit() {
    this._stopWalkTo();
    if (!this._runEnded) this._flushRunSave();
    for (const { event, fn } of this._busHandlers) {
      this.bus.off(event, fn);
    }
    this._busHandlers.length = 0;
    this._processingTurn = false;
  }

  // --- scene contract -------------------------------------------------
  enter(_opts) {
    try {
      this._enterImpl(_opts);
    } catch (err) {
      console.error(LOG.CORE, 'GameScene.enter threw:', err);
      // SceneManager.switch wraps enter() in its own try/catch and would
      // swallow this. Re-raise via setTimeout so it reaches window.onerror
      // and shows up in the global runtime-error banner.
      setTimeout(() => { throw err; }, 0);
    }
  }

  _enterImpl(_opts) {
    this._resetBlockingUI();
    this._processingTurn = false;
    this._runEnded = false;
    if (this.resumeSnapshot) {
      this._enterFromSnapshot(this.resumeSnapshot);
      this.resumeSnapshot = null;
      return;
    }
    const inv = new Inventory(this.balance.player.inventorySlots);
    const { floor, spawns } = this.dungeon.getOrGenerate(0);
    this.player = new Player(this.balance, spawns.player, inv, { heroKind: this.heroKind, heroOverrides: heroStatOverrides(this.heroKind) });
    this.player.snapRender();
    floor.addEntity(this.player);

    this._spawnFloorEntities(floor, spawns);
    this._applyStarterLoadout();
    this._applyMetaUnlocks();

    this.floor = floor;
    this.lighting.compute(this.floor, this.player, effectiveTorchRadius(this.player));
    this.state.setRun({ seed: this.seed, floorIndex: 0, mode: this.mode });
    this._emitFloorEntered(0, floor);
    this._saveRun();
    if (this.tutorial && (this.mode === 'tutorial' || this.state.state.meta?.settings?.showTutorial !== false)) {
      this.tutorial.show(this.mode === 'tutorial' ? 'keeper' : true);
    }
  }

  _enterFromSnapshot(snapshot) {
    this.heroKind = snapshot.heroKind || this.heroKind || 'vigil';
    const floorIndex = Math.max(0, Math.min(this.dungeon.totalFloors - 1, snapshot.floorIndex || 0));
    for (let i = 0; i <= floorIndex; i++) this.dungeon.getOrGenerate(i);
    this.dungeon.currentIndex = floorIndex;
    const { floor, spawns } = this.dungeon.current();
    this.itemFactory = new ItemFactory(this.content.items);
    this._restoreFloorSnapshot(floor, snapshot.floor);

    const inv = new Inventory(snapshot.player?.inventorySize || this.balance.player.inventorySlots);
    inv.loadSnapshot(snapshot.player?.inventory || [], this.itemFactory);
    this.player = new Player(this.balance, snapshot.player?.pos || spawns.player, inv, {
      heroKind: this.heroKind,
      heroOverrides: heroStatOverrides(this.heroKind)
    });
    this._restorePlayerSnapshot(this.player, snapshot.player || {});
    if (this.reviveAfterReward) this._prepareRevivedPlayer();
    this._fixWornDaggerStats();
    this.player.snapRender();
    floor.addEntity(this.player);

    this.floor = floor;
    this.pathfinding.invalidate();
    this.lighting.compute(this.floor, this.player, effectiveTorchRadius(this.player));
    this.state.setRun({
      seed: this.seed,
      floorIndex,
      mode: this.mode,
      canContinue: true,
      level: this.player.level,
      hp: this.player.stats.hp,
      savedAt: snapshot.savedAt || Date.now()
    });
    this._emitFloorEntered(floorIndex, floor, { resume: true });
    this._saveRun();
  }

  /** Restore a pre-death save and clear lethal state before play resumes. */
  _prepareRevivedPlayer() {
    if (!this.player) return;
    this.player.isDead = false;
    this.player.statusEffects = [];
    this.player.runStats = {
      ...this.player.runStats,
      killedBy: null
    };
    this.player.stats.hp = Math.max(1, Math.ceil((this.player.stats.hpMax || 1) * 0.5));
    this.bus.emit('player:revived', { entity: this.player, source: 'rewarded_ad' });
  }

  /** Close singleton modals so a new run cannot inherit a soft-lock. */
  _resetBlockingUI() {
    this.skillPicker?.hide();
    this.pause?.hide();
    this.inventoryUI?.hide();
    this.vigil?.hide();
    this.floorEvents?.hide();
    this.paywall?.hide();
  }

  /**
   * Open the way out of the final arena once its boss is gone.
   *
   * Floor 100 is generated with no stairs, and the only thing that ends a run
   * in victory is descending from the last floor. Nothing ever opened that
   * exit, so killing the final boss left the player in an empty room with no
   * way to finish the game. Idempotent: runs on the boss's death and on every
   * floor entry, which covers a reload — the arena is rebuilt sealed from its
   * seed while the saved enemy list no longer holds the boss.
   */
  _ensureFinalExit() {
    const floor = this.floor;
    if (!floor?.definition?.isFinalFloor || floor.stairsDown || !floor.finalExit) return;
    const bossAlive = floor.finalBossId
      && floor.enemies().some((e) => !e.isDead && e.defId === floor.finalBossId);
    if (bossAlive) return;
    const { x, y } = floor.finalExit;
    floor.setTile(x, y, TILE.STAIRS_DOWN);
    floor.stairsDown = { x, y };
    floor.touchRender?.();
    this.pathfinding?.invalidate?.();
    this.bus.emit('log:message', {
      text: 'Where the throne stood, a stair opens into the dark. The descent is yours.',
      kind: 'good'
    });
  }

  /**
   * A fallen boss leaves a Relic Altar (floors 10–90; the final boss ends the
   * run instead). Choices are fixed by seed + floor so a reload offers the
   * same three. If no tile can hold the altar, the first relic is granted
   * outright — the reward is never lost.
   */
  _raiseRelicAltar(boss) {
    const floor = this.floor;
    if (!floor || !this.player || floor.definition?.isFinalFloor || this.mode === 'tutorial') return;
    const choices = rollRelicChoices(this.seed, floor.index, this.player.relics);
    if (!choices.length) return;
    const from = { x: this.player.x, y: this.player.y };
    const reachable = (x, y) => (x === from.x && y === from.y)
      || !!this.pathfinding.findPath(floor, from, { x, y }, { canPassEntity: () => true });
    if (placeRelicAltar(floor, boss.x, boss.y, choices, reachable)) {
      this.bus.emit('floor:event', { message: 'A Relic Altar rises where the boss fell. Choose one relic.' });
      return;
    }
    if (grantRelic(this.player, choices[0])) {
      this.bus.emit('floor:event', { message: `Relic gained: ${RELICS[choices[0]].name} — ${RELICS[choices[0]].detail}` });
    }
  }

  _emitFloorEntered(index, floor, { resume = false } = {}) {
    this._ensureFinalExit();
    const def = floor?.definition || {};
    // Re-derived on every entry and resume; the curse is never saved.
    if (this.player) this.player.depthCurse = curseOf(floor);
    this._floorBanner = this._buildFloorBanner(index, def);
    // Continue presents the existing floor without paying entry rewards or
    // erasing the saved shrine/curse modifiers a second time.
    if (resume) {
      if (def.type === 'forge') this._ensureForgeOffers(index);
      return;
    }
    resetFloorModifiers(this.player);
    const kinds = def.microEventKinds || (def.microEventKind ? [def.microEventKind] : []);
    if (kinds.length && (floor.microEvents?.length || floor.microEvent)) {
      const labels = kinds.map((k) => EVENT_LABELS[k] || k).join(', ');
      const hasMerchant = kinds.includes('merchant');
      const interactCount = (floor.microEvents || []).filter((e) => INTERACT_EVENT_KINDS.has(e.kind)).length;
      if (hasMerchant) {
        this.bus.emit('floor:event', {
          message: isGuaranteedMerchantFloor(index + 1, this.balance.dungeon)
            ? `Merchant + ${kinds.length - 1} more event(s): ${labels}. Gold dots on map.`
            : `Events this floor (${kinds.length}): ${labels}. Gold dots on map.`
        });
      } else if (interactCount > 0) {
        this.bus.emit('floor:event', {
          message: `Events this floor (${kinds.length}): ${labels}. Glowing rings on map.`
        });
      } else {
        this.bus.emit('floor:event', { message: `Events this floor (${kinds.length}): ${labels}.` });
      }
    }
    // Rest floors fully heal the player on entry — incentive to push deeper.
    if ((def.type === 'rest' || def.type === 'forge') && this.player && !this.player.isDead) {
      const missing = this.player.stats.hpMax - this.player.stats.hp;
      const pct = def.type === 'forge' ? 0.35 : 0.55;
      const restored = this.player.heal(Math.ceil(missing * pct));
      if (restored > 0) {
        this.bus.emit('entity:healed', { entity: this.player, amount: restored, source: 'rest_floor' });
      }
    }
    this.bus.emit('floor:entered', {
      index,
      name: def.name,
      biomeId: def.biomeId || null,
      specialEnemyId: def.specialEnemyId || null,
      type: def.type || null,
      floorNumber: index + 1
    });
    // Pre-warm ONLY the 3–5 enemy vector sprites spawned on this floor during the
    // entry banner so first-sight encounters on Android have 0ms SVG decode hitch!
    if (floor?.enemies) {
      prewarmVectorEnemies(floor.enemies().map((e) => e.defId), TILE_SIZE);
    }
    this._floorBounty = createFloorBounty(this.seed, index, def);
    // Last, so it is the newest line in the log when the floor opens.
    const curse = DEPTH_CURSES[curseOf(floor)];
    if (curse) {
      this.bus.emit('log:message', { text: `Cursed floor — ${curse.name}: ${curse.detail}`, kind: 'warn' });
    }
    if (def.type === 'forge') {
      this._grantForgeStipend(def.biomeId);
      this._ensureForgeOffers(index);
    }
  }

  _grantForgeStipend(biomeId) {
    if (!this.player) return;
    const stipends = {
      forgotten_crypts: [['scrap_iron', 2], ['crypt_dust', 2]],
      iron_stronghold: [['scrap_iron', 2], ['iron_chip', 1]],
      bone_garden: [['bone_shard', 2], ['scrap_iron', 1]],
      magma_foundry: [['ember_dust', 2], ['scrap_iron', 1]],
      frozen_halls: [['frost_thread', 2], ['bone_shard', 1]],
      void_sanctum: [['void_essence', 1], ['bone_shard', 2]],
      sunken_forest: [['verdant_sap', 2], ['bone_shard', 1]]
    };
    const packs = stipends[biomeId] || [['scrap_iron', 2], ['bone_shard', 1]];
    for (const [id, n] of packs) this.player.addMaterial(id, n);
    this.bus.emit('forge:stipend', { biomeId });
  }

  _wirePresentationEvents() {
    this._listen('skill:selectionChanged', ({ entity, deferSave }) => {
      if (entity !== this.player) return;
      if (deferSave) {
        // Initial offers can arrive inside an unfinished item/kill action.
        // The next settled world save flushes both its rewards and the offer.
        this._skillOfferSavePending = true;
        return;
      }
      // Standalone picks/rerolls have already finalized their entitlement.
      this._skillOfferSavePending = false;
      this._saveRun({ immediate: true });
    });
    this._listen('item:pickedUp', ({ item }) => {
      if (!item) return;
      this._lootToast = {
        item,
        startedAt: performance.now(),
        duration: 2100
      };
    });
    this._listen('entity:died', ({ entity }) => {
      const id = entity?.defId || '';
      if (id && id === this.floor?.finalBossId) this._ensureFinalExit();
      if (!id.startsWith('boss_') && !id.startsWith('subboss_')) return;
      const boss = id.startsWith('boss_');
      if (boss) this._raiseRelicAltar(entity);
      this._floorBanner = {
        startedAt: performance.now(),
        duration: boss ? 3400 : 2600,
        title: boss ? 'BOSS VANQUISHED' : 'GUARDIAN BROKEN',
        name: entity.name || 'The Depths Recoil',
        subtitle: boss
          ? 'The seal cracks. The way below answers.'
          : 'The lesser seal falls silent.',
        accent: boss ? COLOR.goldHi : '#c080ff',
        boss,
        subboss: !boss,
        victory: true
      };
    });
  }

  update(dt) {
    if (!this._autoExplore || !this.floor || !this.player || this.player.isDead) return;
    if (this.tutorial?.open || this.inventoryUI?.open || this.vigil?.open
        || this.skillPicker?.open || this.skillsModal?.open || this.pause?.open
        || this.crafting?.open || this.floorEvents?.open || this.paywall?.open) {
      this._stopAutoExplore();
      return;
    }
    this._autoExploreTimer = (this._autoExploreTimer || 0) + Math.min(dt || 0, 0.1);
    if (this._autoExploreTimer < 0.095) return;
    this._autoExploreTimer = 0;
    this._stepAutoExplore();
  }

  _stopAutoExplore() {
    this._autoExplore = false;
    this._autoExploreTimer = 0;
  }

  _toggleAutoExplore() {
    if (this._autoExplore) {
      this._stopAutoExplore();
      return;
    }
    if (this._hasVisibleEnemy()) {
      this.bus.emit('floor:event', { message: 'Foe in sight — auto-explore halted.' });
      return;
    }
    this._autoExplore = true;
    this._autoExploreTimer = 0.095;
    this._stepAutoExplore();
  }

  _hasVisibleEnemy() {
    if (!this.floor) return false;
    for (const e of this.floor.enemies()) {
      if (e.isDead) continue;
      const t = this.floor.tileAt(e.x, e.y);
      if (t?.visible) return true;
    }
    return false;
  }

  _stepAutoExplore() {
    if (!this.floor || !this.player || this.player.isDead) {
      this._stopAutoExplore();
      return;
    }
    if (this._hasVisibleEnemy()) {
      this._stopAutoExplore();
      return;
    }
    const step = this._findAutoExploreStep();
    if (!step) {
      this._stopAutoExplore();
      this.bus.emit('floor:event', { message: 'Floor explored.' });
      return;
    }
    const prevHp = this.player.stats.hp;
    this._playerMove(step.dx, step.dy, { fromAutoExplore: true });
    if (!this.player || this.player.isDead || this.player.stats.hp < prevHp) {
      this._stopAutoExplore();
      return;
    }
    if (this._hasVisibleEnemy()) {
      this._stopAutoExplore();
      return;
    }
    const itemsHere = this.floor.itemsAt?.(this.player.x, this.player.y) || [];
    const tileHere = this.floor.tileAt?.(this.player.x, this.player.y);
    const interactHere = findInteractTarget(this.floor, this.player.x, this.player.y);
    if (itemsHere.length > 0 || interactHere || tileHere?.isStairsDown?.()) {
      this._stopAutoExplore();
    }
  }

  /** BFS for the first cardinal step toward the nearest unexplored frontier or stairs. */
  _findAutoExploreStep() {
    const startX = this.player.x;
    const startY = this.player.y;
    const w = this.floor.width;
    const h = this.floor.height;
    const visited = new Uint8Array(w * h);
    const firstStep = new Int8Array(w * h * 2);
    const qx = [];
    const qy = [];
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    visited[startY * w + startX] = 1;
    let stairsStep = null;

    for (const [dx, dy] of dirs) {
      const nx = startX + dx;
      const ny = startY + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      if (!this.floor.isPassable(nx, ny)) continue;
      const t = this.floor.tileAt(nx, ny);
      if (!t || t.hazard) continue;
      const idx = ny * w + nx;
      visited[idx] = 1;
      firstStep[idx * 2] = dx;
      firstStep[idx * 2 + 1] = dy;
      qx.push(nx);
      qy.push(ny);
    }

    let head = 0;
    while (head < qx.length) {
      const cx = qx[head];
      const cy = qy[head];
      head += 1;
      const cIdx = cy * w + cx;
      const fdx = firstStep[cIdx * 2];
      const fdy = firstStep[cIdx * 2 + 1];
      const tile = this.floor.tileAt(cx, cy);

      // Priority 1: nearest tile that is unexplored OR borders an unexplored walkable tile.
      if (tile && !tile.explored) return { dx: fdx, dy: fdy };
      for (const [dx, dy] of dirs) {
        const ax = cx + dx;
        const ay = cy + dy;
        if (ax < 0 || ay < 0 || ax >= w || ay >= h) continue;
        const nt = this.floor.tileAt(ax, ay);
        if (nt && !nt.explored && nt.type !== 0 && nt.type !== 2) {
          return { dx: fdx, dy: fdy };
        }
      }

      if (!stairsStep && tile?.isStairsDown?.()) {
        stairsStep = { dx: fdx, dy: fdy };
      }

      for (const [dx, dy] of dirs) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const nIdx = ny * w + nx;
        if (visited[nIdx]) continue;
        if (!this.floor.isPassable(nx, ny)) continue;
        const nt = this.floor.tileAt(nx, ny);
        if (!nt || nt.hazard) continue;
        visited[nIdx] = 1;
        firstStep[nIdx * 2] = fdx;
        firstStep[nIdx * 2 + 1] = fdy;
        qx.push(nx);
        qy.push(ny);
      }
    }
    return stairsStep;
  }

  render(renderer) {
    this.renderWorld(renderer);
    this.renderUI(renderer);
  }

  renderWorld(renderer) {
    if (!this.floor || !this.player) return;
    if (!this.renderer) this.renderer = renderer;
    const now = performance.now();
    const dt = this._lastRenderTime ? Math.min((now - this._lastRenderTime) / 1000, 1 / 15) : 0;
    this._lastRenderTime = now;
    renderer.updateEntityPositions(this.floor, dt);
    renderer.setCameraFor(this.player.renderX, this.player.renderY);
    perfMeter.measure('worldFloor', () => renderer.drawFloor(this.floor, this.player));
    perfMeter.measure('groundItems', () => renderer.drawGroundItems(this.floor));
    perfMeter.measure('telegraphs', () => {
      const hi = !!this.state?.state?.meta?.settings?.highContrastThreats;
      renderer.drawTelegraphs(this.floor, this.player, { highContrast: hi });
    });
    renderer.drawEntities(this.floor, dt, this.player);
  }

  renderUI(renderer) {
    if (!this.floor || !this.player) return;
    if (!this.renderer) this.renderer = renderer;
    if (!this.controls) this.controls = new MobileControls({ bus: this.bus });
    if (!this.quickUse) this.quickUse = new QuickUseBar({ bus: this.bus });
    // Real Renderer supports drawCachedScreenRegionOnce: every HUD / control
    // strip caches its own tight screen rect (zero full-screen transparent
    // overdraw over the dungeon viewport and zero cache bust on button presses).
    // Minimal test renderers without region caching fall back to the full-layer slot.
    if (typeof renderer.drawCachedScreenRegionOnce === 'function') {
      this._renderUIBase(renderer);
    } else {
      const cacheKey = this._uiCacheKey();
      if (cacheKey && typeof renderer.drawCachedScreenLayerOnce === 'function') {
        renderer.drawCachedScreenLayerOnce('game-ui', cacheKey,
          () => this._renderUIBase(renderer));
      } else {
        this._renderUIBase(renderer);
      }
    }
    this._renderUIOverlays(renderer);
  }

  _renderUIUncached(renderer) {
    this._renderUIBase(renderer);
    this._renderUIOverlays(renderer);
  }

  _renderUIBase(renderer) {
    perfMeter.measure('uiHud', () => {
      try {
        this.hud.render(renderer, {
          player: this.player, floor: this.floor,
          floorIndex: this.dungeon.currentIndex,
          totalFloors: this.dungeon.totalFloors,
          mode: this.mode,
          suppressMessages: !!this._floorBanner
        });
      } catch (err) {
        console.error(LOG.CORE, 'HUD render failed:', err);
      }
    });

    if (this.controls && !this.crafting?.open && !this.floorEvents?.open) {
      // Tell the iron HUD what's actionable this frame so AIM / DOWN /
      // PICK render in their "ready" state (ember glow) vs disabled.
      const stairs = this.floor && this.player &&
        this.floor.tileAt &&
        this.floor.tileAt(this.player.x, this.player.y);
      const canDescend = !!(stairs && typeof stairs.isStairsDown === 'function'
        ? stairs.isStairsDown()
        : stairs && stairs.type === 4 /* TILE.STAIRS_DOWN */);
      const itemsHere = (this.floor?.itemsAt &&
        this.floor.itemsAt(this.player.x, this.player.y)) || [];
      const forgeHere = this._canOpenForgeHere();
      const interactHere = !!findInteractTarget(this.floor, this.player.x, this.player.y);
      const aimTarget = MobileControls.computeAimTarget(this.player, this.floor);
      const spellState = this._spellState();
      this.controls.setContext({
        aimTarget,
        autoExploring: !!this._autoExplore,
        castReady: spellState.ready,
        spell: spellState,
        canDescend,
        pickAvailable: itemsHere.length > 0 || forgeHere || interactHere
      });
      if (this.quickUse) {
        this.quickUse.setContext({
          pickAvailable: itemsHere.length > 0 || forgeHere || interactHere
        });
      }
      perfMeter.measure('uiControlsBg', () => this.controls.renderBackground(renderer));
      perfMeter.measure('uiMinimap', () => this._renderControlBandContent(renderer));
      perfMeter.measure('uiControls', () => this.controls.renderControls(renderer));
    }
  }

  _renderUIOverlays(renderer) {
    perfMeter.measure('uiOverlays', () => {
      this._renderZoomPill(renderer);
      this._renderBountyPill(renderer);
      this._renderBossBar(renderer);
      this._renderGroundLootCard(renderer);
      this._renderEnemyInspectCard(renderer);
      this._renderLootToast(renderer);
      this._renderDangerVignette(renderer);
      this._renderFloorBanner(renderer);
      this.inventoryUI.render(renderer, this.player);
      if (this.vigil) this.vigil.render(renderer, this.player);
      if (this.skillsModal) this.skillsModal.render(renderer, this.player);
      if (this.skillPicker) this.skillPicker.render(renderer);
      if (this.pause) this.pause.render(renderer);
      if (this.crafting) this.crafting.render(renderer);
      if (this.floorEvents) this.floorEvents.render(renderer);
      if (this.tutorial?.open) this.tutorial.render(renderer);
      if (this.paywall?.open) this.paywall.render(renderer);
    });
  }

  _advanceBounty(kind, value = 1) {
    if (!this._floorBounty || !this.player || this.player.isDead) return;
    if (!advanceFloorBounty(this._floorBounty, kind, value)) return;
    const b = this._floorBounty;
    const gold = this.mode === 'blitz' ? Math.round(b.rewardGold * 1.5) : b.rewardGold;
    this.player.gold += gold;
    this.player.runStats.goldCollected = (this.player.runStats.goldCollected || 0) + gold;
    this.player.runStats.bountiesCleared = (this.player.runStats.bountiesCleared || 0) + 1;
    if (b.rewardScrap > 0) this.player.addMaterial?.('scrap_iron', b.rewardScrap);
    Haptics.reward();
    this.bus.emit('log:message', {
      text: `BOUNTY COMPLETE (${b.title}): +${gold}g & +${b.rewardScrap} Scrap!`,
      kind: 'good'
    });
  }

  _renderBountyPill(r) {
    const b = this._floorBounty;
    if (!b || this._floorBanner || !r?.ctx || typeof r.ctx.save !== 'function') return;
    if (this.inventoryUI?.open || this.vigil?.open || this.pause?.open
      || this.crafting?.open || this.floorEvents?.open || this.skillPicker?.open) return;
    const txt = b.completed ? `✓ ${b.short} DONE` : `⚔ ${b.short} ${b.progress}/${b.target}`;
    const w = Math.max(88, 18 + txt.length * 6.5);
    const h = 24;
    const x = Layout.sideW + 8;
    const y = Layout.canvasH - Layout.control - h - 8;
    const ctx = r.ctx;
    ctx.save();
    ctx.globalAlpha = 0.88;
    r.drawRect(x, y, w, h, b.completed ? '#16281acc' : '#14101ccc');
    r.drawStrokedRect(x, y, w, h, b.completed ? '#6ad07c' : '#9a7e4a', 1);
    r.drawText(txt, x + w / 2, y + h / 2, {
      size: uiSize(8.5), bold: true, align: 'center', baseline: 'middle',
      family: FONT_MONO, color: b.completed ? '#9dffaa' : '#f1d49a'
    });
    ctx.restore();
  }

  /**
   * 1-Tap Ground Quick-Compare Card: whenever the player stands on equipment,
   * displays instant green/red stat diffs + EQUIP (works even if bag is FULL!),
   * MELT (salvage straight to Gold+Scrap!), and TAKE.
   */
  _renderGroundLootCard(r) {
    this._groundLootRects = null;
    if (!this.floor || !this.player || this._floorBanner || !r?.ctx || typeof r.ctx.save !== 'function') return;
    if (this.inventoryUI?.open || this.vigil?.open || this.pause?.open
      || this.crafting?.open || this.floorEvents?.open || this.skillPicker?.open) return;
    const stack = this.floor.itemsAt?.(this.player.x, this.player.y) || [];
    const item = stack.slice().reverse().find((it) => it && it.slot);
    if (!item) return;

    const cmp = compareToEquipped(this.player, item);
    const sv = salvageValue(item, this.floor.definition?.biomeId);
    const w = Math.min(Layout.canvasW - 24, 344);
    const h = 76;
    const x = Math.round((Layout.canvasW - w) / 2);
    const y = Layout.canvasH - Layout.control - h - 38;
    const rarityCol = GameScene._rarityColor(item.rarity);
    const ctx = r.ctx;
    ctx.save();
    r.drawRect(x - 2, y - 2, w + 4, h + 4, '#050308dd');
    r.drawRect(x, y, w, h, '#1b1524f4');
    r.drawStrokedRect(x, y, w, h, rarityCol, 1.6);

    const badge = cmp.isUpgrade ? '▲ UPGRADE' : '▼ WEAKER';
    r.drawText(item.name || item.id, x + 10, y + 6, {
      size: uiSize(11), bold: true, family: FONT_DISPLAY, color: rarityCol
    });
    r.drawText(badge, x + w - 10, y + 7, {
      size: uiSize(8.5), bold: true, align: 'right', family: FONT_MONO,
      color: cmp.isUpgrade ? '#7ae08c' : '#e08070'
    });

    const diffLine = cmp.deltas.length
      ? cmp.deltas.slice(0, 3).map((d) => `${d.good ? '▲' : '▼'}${d.text}`).join('  ')
      : (GameScene._itemStatLine(item) || 'Same power');
    r.drawText(diffLine, x + 10, y + 24, {
      size: uiSize(9), bold: true, family: FONT_MONO,
      color: cmp.isUpgrade ? '#b8f4c0' : COLOR.textMuted
    });

    // 3 crisp 1-tap action buttons
    const btnY = y + 43;
    const btnH = 26;
    const gap = 6;
    const bw = Math.floor((w - 20 - gap * 2) / 3);
    const b1 = { x: x + 10, y: btnY, w: bw, h: btnH, action: 'equip', item };
    const b2 = { x: x + 10 + bw + gap, y: btnY, w: bw, h: btnH, action: 'salvage', item };
    const b3 = { x: x + 10 + (bw + gap) * 2, y: btnY, w: bw, h: btnH, action: 'take', item };
    const drawBtn = (b, label, bg, border, col) => {
      r.drawRect(b.x, b.y, b.w, b.h, bg);
      r.drawStrokedRect(b.x, b.y, b.w, b.h, border, 1.2);
      r.drawText(label, b.x + b.w / 2, b.y + b.h / 2, {
        size: uiSize(8.5), bold: true, align: 'center', baseline: 'middle',
        family: FONT_MONO, color: col
      });
    };
    drawBtn(b1, 'EQUIP', cmp.isUpgrade ? '#24462c' : '#262030', cmp.isUpgrade ? '#7ae08c' : '#9a7e4a', '#fff5d0');
    drawBtn(b2, `MELT +${sv.gold}g`, '#342416', '#d4ac6c', '#ffe082');
    drawBtn(b3, 'BAG', '#1e1a28', '#7a7088', COLOR.textPrimary);
    ctx.restore();
    this._groundLootRects = [b1, b2, b3];
  }

  _handleGroundLootTap(cx, cy) {
    if (!this._groundLootRects || !this.player || !this.floor) return false;
    for (const b of this._groundLootRects) {
      if (cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h) {
        const item = b.item;
        if (b.action === 'equip') {
          this.floor.takeItemAt(this.player.x, this.player.y, item);
          const prev = this.player.equip(item);
          if (prev) {
            const added = this.player.inventory.add(prev);
            if (!added.added) this.floor.addItem(this.player.x, this.player.y, prev);
          }
          this.bus.emit('item:equipped', { item, by: this.player });
          this.bus.emit('log:message', { text: `Equipped ${item.name}!`, kind: 'good' });
          Haptics.reward();
          this._endPlayerTurn(true);
        } else if (b.action === 'salvage') {
          this.floor.takeItemAt(this.player.x, this.player.y, item);
          const res = salvageItem(this.player, item, this.floor.definition?.biomeId);
          this.bus.emit('log:message', {
            text: `Salvaged ${item.name}: +${res.gold}g${res.materialCount ? ` & +${res.materialCount} material` : ''}.`,
            kind: 'good'
          });
          Haptics.reward();
          this._saveRun();
        } else if (b.action === 'take') {
          this._playerPickup();
        }
        return true;
      }
    }
    return false;
  }

  _zoomPillRect() {
    const w = 52;
    const h = 24;
    // Tuck cleanly in bottom-right of viewport so it never overlaps MessageLog or Boss Bar!
    return {
      x: Layout.canvasW - Layout.sideW - w - 8,
      y: Layout.canvasH - Layout.control - h - 8,
      w,
      h
    };
  }

  _renderZoomPill(r) {
    if (!this.renderer || this._floorBanner || !r?.ctx || typeof r.ctx.save !== 'function') return;
    // Hide when a modal covers the screen.
    if (this.inventoryUI?.open || this.vigil?.open || this.pause?.open
      || this.crafting?.open || this.floorEvents?.open || this.skillPicker?.open) return;
    const rect = this._zoomPillRect();
    const y = rect.y;
    const ctx = r.ctx;
    ctx.save();
    ctx.globalAlpha = 0.86;
    r.drawRect(rect.x, y, rect.w, rect.h, '#14101ccc');
    r.drawStrokedRect(rect.x, y, rect.w, rect.h, '#9a7e4a', 1);
    r.drawText(`🔍${this.renderer.zoomLabel || '1.5×'}`, rect.x + rect.w / 2, y + rect.h / 2, {
      size: uiSize(9), bold: true, align: 'center', baseline: 'middle',
      family: FONT_MONO, color: '#f1d49a'
    });
    ctx.restore();
    this._lastZoomPillY = y;
  }

  _renderEnemyInspectCard(r) {
    const e = this._inspectedEnemy;
    if (!e || e.isDead || !this.floor || !r?.ctx || typeof r.ctx.save !== 'function') {
      if (!e || e.isDead) this._inspectedEnemy = null;
      return;
    }
    const tile = this.floor.tileAt?.(e.x, e.y);
    if (!tile?.visible) {
      this._inspectedEnemy = null;
      return;
    }
    const w = Math.min(Layout.canvasW - 32, 310);
    const h = 58;
    const x = Math.round((Layout.canvasW - w) / 2);
    const y = Layout.canvasH - Layout.control - h - 10;
    const isBoss = e.defId?.startsWith('boss_');
    const accent = isBoss ? COLOR.goldHi : e.elite ? (e.elite.color || '#ffaa44') : '#c87070';
    const intent = e.intent;
    const intentLabel = intent?.meta?.slam ? '⚡ SHOCKWAVE'
      : intent?.meta?.winding ? '⚡ WIND-UP'
      : intent?.type === 'attack' ? '⚔ STRIKE'
      : intent?.type === 'ranged' ? '🎯 RANGED'
      : '• STALKING';
    const pct = Math.max(0, Math.min(1, e.stats.hp / Math.max(1, e.stats.hpMax)));
    const ctx = r.ctx;
    ctx.save();
    r.drawRect(x - 2, y - 2, w + 4, h + 4, '#050308dd');
    r.drawRect(x, y, w, h, '#1b1524f2');
    r.drawStrokedRect(x, y, w, h, accent, 1.5);
    r.drawText(e.name || e.defId, x + 10, y + 6, {
      size: uiSize(11), bold: true, family: FONT_DISPLAY, color: COLOR.textPrimary
    });
    r.drawText(intentLabel, x + w - 10, y + 7, {
      size: uiSize(9), bold: true, align: 'right', family: FONT_MONO, color: accent
    });
    // HP bar
    r.drawRect(x + 10, y + 25, w - 20, 6, '#2b1218');
    r.drawRect(x + 10, y + 25, Math.round((w - 20) * pct), 6, accent);
    const statsLine = `HP ${e.stats.hp}/${e.stats.hpMax}   ATK ${e.stats.atk}   DEF ${e.stats.def || 0}`;
    const effs = (e.statusEffects || []).map((s) => s.id.toUpperCase()).slice(0, 2).join(' · ');
    r.drawText(effs ? `${statsLine}   [${effs}]` : statsLine, x + 10, y + 36, {
      size: uiSize(9), family: FONT_MONO, color: COLOR.textMuted
    });
    ctx.restore();
  }

  _uiCacheKey() {
    if (!this.floor || !this.player) return null;
    if (this.tutorial?.open || this.inventoryUI?.open || this.vigil?.open
        || this.skillPicker?.open || this.skillsModal?.open || this.pause?.open
        || this.crafting?.open || this.floorEvents?.open || this.paywall?.open) return null;
    // Button press flashes (~120ms) are time-based — stay uncached while one
    // is visible so the glow doesn't freeze mid-press.
    if (this.controls?.hasActivePress?.()) return null;
    if (this.quickUse && this.quickUse._pressed >= 0) return null;
    const p = this.player;
    const inv = p.inventory?.slots?.map((item) =>
      item ? `${item.id}:${item.count || 1}:${item.def?.affixes ? JSON.stringify(item.def.affixes) : ''}` : '-'
    ).join(',');
    const statuses = (p.statusEffects || [])
      .map((s) => `${s.id}:${s.value ?? ''}:${s.duration ?? ''}`).join(',');
    const equipment = ['weapon', 'armor', 'helm', 'legs', 'ring', 'necklace']
      .map(slot => {
        const item = p[slot];
        return item ? `${item.id}:${item.name}:${JSON.stringify(item.def?.affixes || null)}` : '-';
      }).join(',');
    const boss = this.floor.enemies?.().find((e) =>
      !e.isDead && (e.defId?.startsWith('boss_') || e.defId?.startsWith('subboss_')));
    const itemKeys = Array.from(this.floor.items?.keys?.() || []).join(';');
    // Message strip: alpha is flat 1 while a message is fresh, then fades over
    // its last ~1s. Only during that fade window do we need time in the key
    // (10 buckets/sec → 10 repaints/sec instead of 60, and only ~1s long).
    let msgKey = '0';
    const log = this.hud?.messageLog;
    if (log && log.entries.length) {
      const tail = log.entries.slice(-3);
      const nowT = log._t || 0;
      const fading = tail.some((e) => {
        const age = nowT - e.t;
        return age >= 4.0 && age < 5.2;
      });
      msgKey = `${log.entries.length}:${tail[tail.length - 1].t}${fading ? `:${Math.floor(nowT * 10)}` : ''}`;
    }
    return [
      Layout.canvasW, Layout.canvasH, Layout.hud, Layout.control, Layout.sideW,
      this.mode, this.dungeon.currentIndex, this.dungeon.totalFloors,
      p.x, p.y,
      p.stats.hp, p.stats.hpMax,
      p.xp, p.level, p.gold,
      p.rangedFocus, p.rangedFocusMax,
      p.reviveCharges, p.spellCooldown || 0,
      p.totalAtk(), p.totalDef(), p.totalDex(), p.critChance(),
      p.effectiveRange(), p.magicPower, p.torchRadius, p.skills.join(','), equipment,
      this.minimap?.visible !== false, !!this._forgeUsed[this.dungeon.currentIndex],
      this.floor.seed, this.floor.index, this.floor.visibilityRevision || 0,
      this.floor.renderRevision || 0, this.floor.entityRevision || 0,
      this.floor.definition?.type || '', this.floor.definition?.specialEnemyId || '',
      boss ? `${boss.defId}:${boss.stats.hp}:${boss.stats.hpMax}` : '',
      this.state?.state?.meta?.settings?.textScale || 1,
      statuses, inv, itemKeys, msgKey, !!this._floorBanner, !!this._autoExplore
    ].join('|');
  }

  _buildFloorBanner(index, def) {
    const specialId = def.specialEnemyId || null;
    const special = specialId ? this.content.enemies?.[specialId] : null;
    const isBoss = specialId?.startsWith('boss_');
    const isSubboss = specialId?.startsWith('subboss_');
    const mechanic = def.mechanic
      || getBiomeMechanic(def.biomeId, this.content.biomes);
    const mechanicBlurb = describeBiomeMechanic(mechanic);
    let subtitle = def.type === 'forge' ? 'A hidden forge answers. Choose one bargain.'
      : isBoss ? 'The dungeon seals behind you. Defeat the ruler below.'
      : isSubboss ? 'An elite guardian is awake. The path narrows.'
      : (def.atmosphere || `Depth ${index + 1} of ${this.dungeon.totalFloors}`);
    if (mechanicBlurb && def.type !== 'forge' && !isBoss && !isSubboss) {
      subtitle = mechanicBlurb;
    }
    const curse = DEPTH_CURSES[def.curse];
    if (curse) subtitle = `CURSE · ${curse.name}: ${curse.detail}`;
    return {
      startedAt: performance.now(),
      duration: isBoss ? 5200 : curse ? 5000 : isSubboss ? 4400 : mechanicBlurb ? 4200 : 3600,
      title: def.type === 'forge' ? 'THE VEILED SMITH'
        : isBoss ? 'BOSS FLOOR'
        : isSubboss ? 'SUBBOSS FLOOR'
        : `FLOOR ${index + 1}`,
      name: isBoss || isSubboss ? (special?.name || def.name) : def.name,
      subtitle,
      accent: isBoss ? '#d4be7a' : isSubboss ? '#c080ff' : curse ? '#ff6a8a' : COLOR.goldDim,
      boss: isBoss,
      subboss: isSubboss,
      mechanic: mechanic || null
    };
  }

  _renderFloorBanner(r) {
    if (!this._floorBanner) return;
    const b = this._floorBanner;
    const age = performance.now() - b.startedAt;
    if (age > b.duration) {
      this._floorBanner = null;
      return;
    }
    const fadeIn = Math.min(1, age / 260);
    const fadeOut = Math.min(1, (b.duration - age) / 480);
    const alpha = Math.max(0, Math.min(fadeIn, fadeOut));
    const ctx = r.ctx;
    const w = b.boss ? Layout.canvasW - 34 : Layout.canvasW - 74;
    const h = b.boss ? 94 : 76;
    const x = (Layout.canvasW - w) / 2;
    const y = Layout.hud + 18;
    ctx.save();
    ctx.globalAlpha = alpha;
    r.drawRect(x - 6, y - 6, w + 12, h + 12, '#050308dd');
    r.drawRect(x, y, w, h, '#1d1724ee');
    r.drawStrokedRect(x, y, w, h, b.accent, b.boss ? 3 : 2);
    r.drawRect(x + 6, y + 6, w - 12, 2, '#ffffff1a');
    r.drawText(b.title, Layout.canvasW / 2, y + 12, {
      size: uiSize(10), bold: true, align: 'center',
      family: FONT_MONO, color: b.accent
    });
    this._drawFittedBannerText(r, b.name, Layout.canvasW / 2, y + 31, w - 34, {
      size: uiSize(b.boss ? 18 : 15), minSize: uiSize(12), bold: true,
      align: 'center', family: FONT_DISPLAY, color: b.boss ? COLOR.goldHi : COLOR.gold
    });
    this._drawFittedBannerText(r, b.subtitle, Layout.canvasW / 2, y + h - 22, w - 34, {
      size: uiSize(11), minSize: uiSize(8), align: 'center',
      family: FONT_BODY, color: COLOR.textMuted
    });
    if (b.boss || b.subboss) {
      const pulse = reduceMotionEnabled() ? 0.55 : 0.55 + Math.sin(age * 0.012) * 0.25;
      ctx.globalAlpha = alpha * pulse;
      ctx.strokeStyle = b.accent;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + 18, y + h / 2);
      ctx.lineTo(x + 48, y + h / 2);
      ctx.moveTo(x + w - 18, y + h / 2);
      ctx.lineTo(x + w - 48, y + h / 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  _renderBossBar(r) {
    const boss = this.floor?.enemies?.().find((e) =>
      !e.isDead && (e.defId?.startsWith('boss_') || e.defId?.startsWith('subboss_')));
    if (!boss || this._floorBanner) return;
    const isBoss = boss.defId.startsWith('boss_');
    const w = isBoss ? Layout.canvasW - 36 : Layout.canvasW - 76;
    const h = isBoss ? 32 : 24;
    const x = (Layout.canvasW - w) / 2;
    const y = Layout.hud + 6;
    const pct = Math.max(0, Math.min(1, boss.stats.hp / Math.max(1, boss.stats.hpMax)));
    const accent = isBoss ? COLOR.goldHi : '#c080ff';
    const intent = boss.intent;
    const intentBadge = intent?.meta?.slam ? '⚡ SLAM'
      : intent?.meta?.winding ? '⚡ CHARGE'
      : intent?.type === 'ranged' ? '🎯 SHOT'
      : intent?.type === 'attack' ? '⚔ HIT' : '';
    const ctx = r.ctx;
    ctx.save();
    ctx.globalAlpha = 0.95;
    r.drawRect(x - 4, y - 4, w + 8, h + 8, '#050307e0');
    r.drawRect(x, y, w, h, '#1b1420f4');
    r.drawStrokedRect(x, y, w, h, accent, isBoss ? 2 : 1.2);
    // Corner brass rivets
    r.drawRect(x + 2, y + 2, 3, 3, accent);
    r.drawRect(x + w - 5, y + 2, 3, 3, accent);
    // Full-width ornate HP gauge with Phase 2 (66%) & Phase 3 (33%) notches!
    const barX = x + 6;
    const barY = y + h - 10;
    const barW = w - 12;
    const barH = isBoss ? 7 : 5;
    r.drawRect(barX, barY, barW, barH, '#2a1018');
    r.drawRect(barX, barY, Math.round(barW * pct), barH, isBoss ? '#c84236' : '#8a60d0');
    r.drawRect(barX, barY, Math.round(barW * pct), 2, isBoss ? '#ff7c5c' : '#b894ff');
    if (isBoss) {
      // Phase boundary notches (66% and 33%)
      r.drawRect(barX + Math.round(barW * 0.33), barY - 1, 2, barH + 2, '#f1d49a');
      r.drawRect(barX + Math.round(barW * 0.66), barY - 1, 2, barH + 2, '#f1d49a');
    }
    r.drawText(intentBadge || (isBoss ? 'BOSS' : 'GUARDIAN'), x + 10, y + 6, {
      size: uiSize(8), bold: true, family: FONT_MONO, color: intent?.meta?.slam ? '#ff8844' : accent
    });
    r.drawText(boss.name || boss.defId, x + w / 2, y + 5, {
      size: uiSize(isBoss ? 12 : 10), bold: true, align: 'center',
      family: FONT_DISPLAY, color: COLOR.textPrimary
    });
    r.drawText(`${boss.stats.hp}/${boss.stats.hpMax}`, x + w - 10, y + 6, {
      size: uiSize(8), bold: true, align: 'right', family: FONT_MONO, color: COLOR.textMuted
    });
    ctx.restore();
  }

  _renderLootToast(r) {
    if (!this._lootToast) return;
    const age = performance.now() - this._lootToast.startedAt;
    if (age > this._lootToast.duration) {
      this._lootToast = null;
      return;
    }
    const item = this._lootToast.item;
    const alpha = Math.min(1, age / 180, (this._lootToast.duration - age) / 260);
    const bob = reduceMotionEnabled() ? 0 : Math.sin(age * 0.006) * 2;
    const y = Math.round(Layout.hud + 26 + bob);
    const w = Math.min(Layout.canvasW - 44, 330);
    const h = 62;
    const x = (Layout.canvasW - w) / 2;
    const rarity = GameScene._rarityColor(item.rarity);
    const ctx = r.ctx;
    ctx.save();
    ctx.globalAlpha = alpha;
    r.drawRect(x - 4, y - 4, w + 8, h + 8, '#050307cc');
    r.drawRect(x, y, w, h, '#231c2aee');
    r.drawStrokedRect(x, y, w, h, rarity, 2);
    r.drawRect(x + 7, y + 7, 48, 48, '#100c16');
    r.drawStrokedRect(x + 7, y + 7, 48, 48, COLOR.borderSoft, 1);
    if (r.sprites) r.sprites.draw(item.spriteKey, r.ctx, x + 11, y + 11, { size: 40 });
    r.drawText('RELIC FOUND', x + 66, y + 8, {
      size: uiSize(8), bold: true, family: FONT_MONO, color: rarity
    });
    this._drawFittedBannerText(r, item.name || item.id, x + 66, y + 22, w - 78, {
      size: uiSize(13), minSize: uiSize(9), bold: true,
      family: FONT_DISPLAY, color: COLOR.textPrimary
    });
    const hint = GameScene._itemStatLine(item) || (item.lore || '').replace(/[“”"]/g, '');
    this._drawFittedBannerText(r, hint, x + 66, y + 43, w - 78, {
      size: uiSize(9), minSize: uiSize(8), italic: true,
      family: FONT_BODY, color: COLOR.textMuted
    });
    ctx.restore();
  }

  _renderDangerVignette(r) {
    const hpPct = this.player?.stats?.hpMax ? this.player.stats.hp / this.player.stats.hpMax : 1;
    if (hpPct > 0.35) return;
    const pulse = reduceMotionEnabled() ? 0.38 : 0.38 + Math.sin(performance.now() * 0.012) * 0.12;
    const alpha = (0.35 - hpPct) * 0.9 + pulse * 0.18;
    const ctx = r.ctx;
    ctx.save();
    ctx.globalAlpha = Math.max(0.08, Math.min(0.34, alpha));
    ctx.strokeStyle = '#b83838';
    ctx.lineWidth = 10;
    ctx.strokeRect(5, 5, Layout.canvasW - 10, Layout.canvasH - 10);
    const cache = this._dangerGradientCache;
    if (!cache || cache.ctx !== ctx || cache.w !== Layout.canvasW || cache.h !== Layout.canvasH) {
      const gradient = ctx.createRadialGradient(
        Layout.canvasW / 2, Layout.canvasH / 2, Layout.canvasW * 0.24,
        Layout.canvasW / 2, Layout.canvasH / 2, Layout.canvasW * 0.76
      );
      gradient.addColorStop(0, 'transparent');
      gradient.addColorStop(1, '#8a1010');
      this._dangerGradientCache = { ctx, w: Layout.canvasW, h: Layout.canvasH, gradient };
    }
    ctx.fillStyle = this._dangerGradientCache.gradient;
    ctx.fillRect(0, 0, Layout.canvasW, Layout.canvasH);
    ctx.restore();
  }

  _drawFittedBannerText(r, text, x, y, maxW, opts) {
    let size = opts.size || uiSize(11);
    const minSize = opts.minSize || uiSize(8);
    while (size > minSize && r.measureText(text, { ...opts, size }) > maxW) {
      size -= 1;
    }
    r.drawText(text, x, y, { ...opts, size });
  }

  _renderControlBandContent(renderer) {
    try {
      this.minimap.render(renderer, { floor: this.floor, player: this.player });
    } catch (err) {
      console.error(LOG.CORE, 'minimap render failed:', err);
    }
    try {
      if (this.quickUse) this.quickUse.render(renderer, this.player);
    } catch (err) {
      console.error(LOG.CORE, 'quick-use render failed:', err);
    }
  }

  // --- input ----------------------------------------------------------
  handleInput(action) {
    if (!action || this.player.isDead) return;

    if (this.paywall?.open) {
      if (action.type === 'pointer') {
        this.paywall.handleTap(action.x, action.y);
        return;
      }
      if (this.paywall.handleInput(action)) return;
    }

    if (this.tutorial?.open) {
      const consumed = this.tutorial.handleInput(action);
      if (consumed) return;
    }

    if (this.floorEvents?.open) {
      if (action.type === 'pointer') {
        if (this.floorEvents.handleTap(action.x, action.y)) return;
        return;
      }
      if (action.type === 'escape' || action.type === 'menu') {
        this.floorEvents.hide();
        return;
      }
    }

    // Crafting modal blocks all input below it.
    if (this.crafting?.open) {
      if (action.type === 'pointer') {
        if (this.crafting.handleTap(action.x, action.y)) return;
        return;
      }
      if (action.type === 'escape' || action.type === 'menu') {
        this.crafting.hide();
        return;
      }
    }

    if (this.pause?.open) {
      if (action.type === 'pointer') {
        const idx = this.pause.hitTest(action.x, action.y);
        if (idx >= 0) {
          this.pause.handleInput({ type: 'tap', buttonIndex: idx });
        }
        return;
      }
      if (this.pause.handleInput(action)) return;
    }

    // Skill picker modal takes highest priority — it pops on level-up and
    // must resolve before any other input.
    if (this.skillPicker?.open) {
      if (action.type === 'pointer') {
        this.skillPicker.handleCanvasTap(action.x, action.y);
        return;
      }
      if (this.skillPicker.handleInput(action)) return;
      return;
    }

    // Skills modal — full-canvas overlay; any input dismisses it.
    if (this.skillsModal?.open) {
      if (this.skillsModal.handleInput(action)) return;
    }

    // Vigil (character) screen — full-canvas modal.
    if (this.vigil?.open) {
      if (action.type === 'pointer') {
        this.vigil.handleCanvasTap(action.x, action.y, this.player);
        return;
      }
      if (action.type === 'tapTile') return;
      if (this.vigil.handleInput(this.player, action)) return;
    }

    // Inventory modal — handle canvas taps first (mobile-critical), then
    // route every other semantic action through its handler. Both swallow.
    if (this.inventoryUI.open) {
      if (action.type === 'pointer') {
        this.inventoryUI.handleCanvasTap(action.x, action.y, this.player);
        return;
      }
      if (action.type === 'tapTile') return; // suppress tile interpretation
      if (this.inventoryUI.handleInput(this.player, action)) return;
    }

    switch (action.type) {
      case 'move':       return this._playerMove(action.dx, action.dy);
      case 'wait':
        // Tactical Guard / Parry Stance: braces shield for the upcoming enemy turn!
        this._stopAutoExplore();
        if (this.player) {
          this.player._guardActive = true;
          this.bus.emit('combat:guard', { entity: this.player });
        }
        return this._endPlayerTurn(true);
      case 'pickup':     return this._playerPickup();
      case 'descend':    return this._requestDescend();
      case 'inventory':  return this.inventoryUI.toggle();
      case 'vigil':
        if (this.vigil) {
          if (this.vigil.open) this.vigil.hide();
          else {
            this.inventoryUI.hide();
            this.vigil.show();
          }
        }
        return;
      case 'menu':
        if (this.pause) this.pause.show();
        return;
      case 'aim':
        // Iron HUD AIM button: auto-attack nearest visible enemy in range.
        this._stopAutoExplore();
        return this._playerAimAttack();
      case 'explore':
        return this._toggleAutoExplore();
      case 'cast':
        this._stopAutoExplore();
        return this._playerCastSpell();
      case 'minimap':    return this.minimap.toggle();
      case 'skills':
        if (this.skillsModal) {
          if (this.skillsModal.open) this.skillsModal.hide();
          else { this.inventoryUI.hide(); this.vigil?.hide(); this.skillsModal.show(); }
        }
        return;
      case 'quickUse':   return this._playerQuickUse(action.index);
      case 'useSlot':    return this._playerUseSlot(action.index);
      case 'pointer': {
        // Canvas tap dispatch order:
        //   1. Control band buttons (D-pad / actions) — they're painted
        //      INSIDE the canvas now, so hit-tests are pixel-perfect.
        //   2. World viewport → tap-to-walk via Renderer.canvasToTile.
        //   3. HUD area taps fall through (no behavior).
        if (this.quickUse) {
          const quickHit = this.quickUse.hitTest(
            action.x, action.y, this.state.state.time, this.player?.inventory
          );
          if (typeof quickHit === 'number' && quickHit >= 0) {
            this._playerQuickUse(quickHit);
            return;
          }
          if (quickHit && typeof quickHit.type === 'string') {
            this.handleInput({ type: quickHit.type });
            return;
          }
        }
        if (this.controls && this.controls.handleTap(action.x, action.y, this.state.state.time)) return;
        if (!this.renderer) return;
        if (this._handleGroundLootTap(action.x, action.y)) return;
        // Zoom preset toggle pill in bottom-right corner of viewport.
        const zp = this._zoomPillRect();
        const zpy = this._lastZoomPillY ?? zp.y;
        if (action.x >= zp.x - 4 && action.x <= zp.x + zp.w + 4
          && action.y >= zpy - 4 && action.y <= zpy + zp.h + 4) {
          const preset = this.renderer.cycleZoom?.();
          if (preset) {
            this.bus.emit('log:message', { text: `Camera zoom: ${preset.label}`, kind: 'info' });
          }
          return;
        }
        if (this._tryTapAttackAdjacent(action.x, action.y)) return;
        const tile = this.renderer.canvasToTile(action.x, action.y);
        if (!tile) return;
        return this._playerTapTile(tile.x, tile.y);
      }
      case 'tapTile':    return; // legacy; pointer is preferred
      case 'escape':
        if (this.inventoryUI.open) return this.inventoryUI.hide();
        if (this.vigil?.open) { this.vigil.hide(); return; }
        if (this.pause) { this.pause.toggle(); return; }
        return;
      default: break;
    }
  }

  /**
   * Subscribe to entity:died so dead enemies are removed from the floor
   * immediately. Without this they persisted in the spatial index and
   * blocked movement on their tile (the "invisible corpse" bug).
   */
  _listen(event, fn) {
    this.bus.on(event, fn);
    this._busHandlers.push({ event, fn });
  }

  _wireDeathCleanup() {
    this._listen('entity:died', ({ entity }) => {
      if (!this.floor) return;
      if (entity?.kind === 'enemy') {
        this._maybeDropMaterial(entity);
        this._dropVaultKey(entity);
        this.floor.removeEntity(entity);
      }
    });
  }

  /** Traps: any entity stepping onto an armed hazard springs it. */
  _wireHazards() {
    this._listen('entity:moved', ({ entity, to }) => {
      if (!entity || !to) return;
      this._springHazard(entity, to.x, to.y);
    });
  }

  _springHazard(entity, x, y) {
    const t = this.floor?.tileAt(x, y);
    // Biome pressure tiles (soft, re-usable) — players only.
    if (entity?.kind === 'player' && t?.pressure) {
      applyBiomePressureStep(entity, t, this.bus);
    }
    const hz = t?.hazard;
    if (!hz || !hz.armed || entity.isDead) return;
    hz.armed = false;
    hz.revealed = true;
    this.floor.touchRender?.();
    const meta = HAZARDS[hz.type] || HAZARDS.spike;
    const depth = this.floor.definition?.index ?? 0;
    const base = this.balance.dungeon?.hazardBaseDamage ?? 4;
    const dealt = entity.takeDamage(hazardDamage(hz.type, depth, base));
    this.bus.emit('entity:damaged', {
      entity, amount: dealt, source: { name: meta.label, kind: 'hazard' }, isCrit: false
    });
    this.bus.emit('floor:hazardSprung', { entity, hazard: hz, x, y, label: meta.label });
    if (meta.status && !entity.isDead) StatusEffects.apply(entity, meta.status, this.bus);
    if (entity.isDead) {
      this.combat._handleDeath(entity, { name: meta.label, kind: 'hazard' }, {
        floor: this.floor, floorIndex: depth
      });
    }
  }

  /** Reveal adjacent traps + secret walls so they become a choice. */
  _revealNearbyHazards() {
    if (!this.floor || !this.player) return;
    const { x, y } = this.player;
    let changed = false;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const t = this.floor.tileAt(x + dx, y + dy);
        if (!t) continue;
        if (t.hazard?.armed && t.visible && !t.hazard.revealed) {
          t.hazard.revealed = true;
          changed = true;
        }
        // Found a secret wall — it opens into a hidden cache.
        if (t.secret && !t.secret.revealed) {
          t.secret.revealed = true;
          t.type = TILE.DOOR;
          t.explored = true;
          changed = true;
          this.pathfinding?.invalidate?.();
          this.bus.emit('floor:secretFound', { x: x + dx, y: y + dy });
        }
      }
    }
    if (changed) this.floor.touchRender?.();
  }

  _wireIdentification() {
    const meta = this.state?.state?.meta;
    if (!meta) return;
    // Equipping or using an item auto-identifies its base id.
    const reveal = ({ item }) => {
      if (!item?.id) return;
      if (identify(item.id, meta)) {
        this.bus.emit('item:identified', { item });
      }
    };
    this._listen('item:used', reveal);
    this._listen('item:equipped', reveal);
  }

  _wireCraftingEvents() {
    this._listen('request:openSkills', () => {
      if (this.skillsModal) { this.inventoryUI.hide(); this.vigil?.hide(); this.skillsModal.show(); }
    });
    this._listen('request:openCrafting', () => {
      if (this.crafting && this.player) {
        if (this.floor?.definition?.type !== 'forge') {
          this.bus.emit('forge:unavailable', {});
          return;
        }
        if (this._forgeUsed[this.dungeon.currentIndex]) {
          this.bus.emit('forge:spent', {});
          return;
        }
        const offers = this._ensureForgeOffers(this.dungeon.currentIndex);
        this.crafting.player = this.player;
        this.crafting.show(offers);
      }
    });
    this._listen('craft:request', ({ recipeId, target }) => {
      if (!this.crafting || !this.player) return;
      const recipe = getRecipe(recipeId);
      if (!recipe) return;
      const targetItem = this._resolveCraftTarget(target);
      const result = craft(this.player, recipe, {
        itemDefs: this.content.items,
        rng: this.rng.fork('craft'),
        floorLevel: (this.dungeon?.currentIndex ?? 0) + 1,
        targetItem
      });
      if (result.ok && result.item) {
        if (result.overflow > 0) {
          this.floor.addItem(this.player.x, this.player.y, result.item.clone(result.overflow));
        }
        this.bus.emit('item:crafted', { item: result.item });
        this._forgeUsed[this.dungeon.currentIndex] = true;
        this.crafting.hide();
        this._lootToast = {
          item: result.item,
          startedAt: performance.now(),
          duration: 2100
        };
        this._saveRun();
      }
    });
    this._listen('forge:temper', () => {
      if (!this.player) return;
      const res = temperWeapon(this.player, this.player.weapon);
      if (res.ok) {
        Haptics.reward();
        this.bus.emit('log:message', {
          text: `Tempered ${res.weapon.name} (+1 ATK, +2% CRIT)!`,
          kind: 'good'
        });
        this._saveRun();
      } else if (res.reason) {
        this.bus.emit('log:message', { text: res.reason, kind: 'warn' });
      }
    });
    this._listen('forge:socketCore', ({ coreId }) => {
      if (!this.player) return;
      const res = socketWeaponCore(this.player, coreId, this.player.weapon);
      if (res.ok) {
        Haptics.reward();
        this.bus.emit('log:message', {
          text: `Socketed ${res.core.name} into ${res.weapon.name}!`,
          kind: 'good'
        });
        this._saveRun();
      } else if (res.reason) {
        this.bus.emit('log:message', { text: res.reason, kind: 'warn' });
      }
    });
  }

  _ensureForgeOffers(index) {
    if (!this._forgeOffers[index]) {
      this._forgeOffers[index] = chooseForgeOffers(
        this.rng.fork(`forge:${index}`),
        index + 1,
        3,
        { player: this.player, biomeId: this.floor?.definition?.biomeId }
      );
    }
    return this._forgeOffers[index];
  }

  _canOpenForgeHere() {
    if (this.floor?.definition?.type !== 'forge') return false;
    if (this._forgeUsed[this.dungeon?.currentIndex]) return false;
    // Must stand beside the anvil structure. If for some reason no anvil was
    // placed, fall back to the old floor-wide behaviour so forge never breaks.
    const a = this.floor.forgeAnvil;
    if (!a || !this.player) return true;
    return Math.abs(a.x - this.player.x) + Math.abs(a.y - this.player.y) === 1;
  }

  _eventCtx() {
    return {
      player: this.player,
      floor: this.floor,
      bus: this.bus,
      rng: this.rng.fork('floor-event'),
      itemFactory: this.itemFactory,
      itemDefs: this.content.items,
      materialDefs: this.content.materials?.materials || {},
      meta: this.state?.state?.meta,
      revealRandomRoom: () => revealRandomRoom(this.floor)
    };
  }

  _useFloorInteract(x, y, tile) {
    if (this._consumeIncapacitatedTurn()) return;
    const interact = tile?.interact;
    if (!interact || interact.used) return;
    const kind = interact.kind;
    if (kind === 'forge') {
      // The anvil is a permanent structure — open the smith, never mark used.
      this.bus.emit('request:openCrafting', {});
      return;
    }
    if (kind === 'keeper') {
      this.tutorial?.show?.('keeper');
      this.bus.emit('floor:event', {
        message: interact.label || 'The Keeper raises a lantern: move, fight, loot, then use stairs.'
      });
      return;
    }
    if (kind === RELIC_ALTAR_KIND) {
      if (!this.floorEvents) return;
      this.floorEvents.show({
        ...relicPanelConfig(interact, this.player),
        onPick: (id) => {
          if (!takeRelic(this.player, id, interact.relicChoices)) return;
          markInteractUsed(this.floor, x, y);
          this.bus.emit('floor:event', { message: `Relic gained: ${RELICS[id].name} — ${RELICS[id].detail}` });
          this.lighting.compute(this.floor, this.player, effectiveTorchRadius(this.player));
          this._saveRun({ immediate: true });
        }
      });
      return;
    }
    if (kind === 'rest_alcove') {
      applyRestAlcove(this.player, this.bus);
      markInteractUsed(this.floor, x, y);
      this._endPlayerTurn(true);
      return;
    }
    if (kind === 'mystery_chest') {
      applyMysteryChest(this._eventCtx());
      markInteractUsed(this.floor, x, y);
      this._endPlayerTurn(true);
      return;
    }
    if (kind === 'lore_omen' && interact.omenId === 'hazard_warning') {
      markInteractUsed(this.floor, x, y);
      this.bus.emit('floor:event', { message: interact.label || 'You tread carefully.' });
      this._endPlayerTurn(true);
      return;
    }
    const cfg = buildEventPanelConfig(kind, interact, this._eventCtx());
    if (!cfg || !this.floorEvents) return;
    this.floorEvents.show({
      ...cfg,
      onPick: (id) => {
        if (cfg.onPick?.(id) === false) return;
        if (this.player.isDead) {
          const label = cfg.options?.find(option => option.id === id)?.label || EVENT_LABELS[kind] || kind;
          this.combat._handleDeath(this.player, { name: label, kind: 'offering' }, {
            floor: this.floor, floorIndex: this.dungeon.currentIndex
          });
        }
        markInteractUsed(this.floor, x, y);
        this._saveRun();
        this._endPlayerTurn(true);
      }
    });
  }

  _resolveCraftTarget(target) {
    if (!target || !this.player) return null;
    if (target.kind === 'equipment' && target.slot) return this.player[target.slot] || null;
    if (target.kind === 'inventory' && Number.isInteger(target.index)) {
      return this.player.inventory?.getSlot(target.index) || null;
    }
    return null;
  }

  /**
   * ~12% chance per kill to drop a crafting material matching the current
   * biome. Materials live in the same item registry as everything else,
   * so the existing pickup path picks them up automatically.
   */
  _maybeDropMaterial(enemy) {
    if (!this.floor || !this.rng) return;
    if (!this.rng.fork('material').chance(0.18)) return;
    const biomeId = this.floor.definition?.biomeId;
    if (!biomeId) return;
    const candidates = Object.values(this.content.items).filter(
      (d) => d.type === 'material' && Array.isArray(d.biomes) && d.biomes.includes(biomeId)
    );
    if (candidates.length === 0) return;
    const matDef = this.rng.fork('material').pick(candidates);
    const item = this.itemFactory.create(matDef.id, 1);
    if (item) this.floor.addItem(enemy.x, enemy.y, item);
  }

  /**
   * The floor's keybearer drops its key where it falls. Guaranteed rather
   * than rolled: the vault is sealed behind a locked door, so a missed drop
   * would leave loot visible on the minimap and permanently unreachable.
   */
  _dropVaultKey(enemy) {
    if (!enemy?.carriesKey || !this.floor || !this.itemFactory) return;
    enemy.carriesKey = false;
    const key = this.itemFactory.create('vault_key', 1);
    if (!key) return;
    this.floor.addItem(enemy.x, enemy.y, key);
    this.bus.emit('floor:keyDropped', { x: enemy.x, y: enemy.y, from: enemy.name });
  }

  /**
   * Bump a locked door. Spends one Vault Key and a turn; without a key the
   * step is refused and the player is told why rather than silently blocked.
   * @returns {boolean} true when the bump was consumed by the door
   */
  _tryOpenLockedDoor(x, y) {
    const tile = this.floor?.tileAt(x, y);
    if (!tile?.isLockedDoor?.()) return false;
    const slot = this.player.inventory.findSlotOf('vault_key');
    const hasPocketKey = (this.player.vaultKeys || 0) > 0;
    if (!hasPocketKey && slot < 0) {
      this.bus.emit('log:message', {
        text: 'The lock holds. Something on this floor carries its key.',
        kind: 'warn'
      });
      return true;
    }
    if (hasPocketKey) this.player.vaultKeys -= 1;
    else this.player.inventory.takeOne(slot);
    tile.door.locked = false;
    this.floor.touchRender?.();
    this.pathfinding?.invalidate?.();
    this.bus.emit('floor:vaultOpened', { x, y });
    this.bus.emit('log:message', { text: 'The key turns. The vault gives.', kind: 'good' });
    this._endPlayerTurn(true);
    return true;
  }

  // --- player actions -------------------------------------------------
  _playerMove(dx, dy, opts = {}) {
    if (!opts.fromAutoExplore) this._stopAutoExplore();
    if (!opts.fromWalkTo) this._stopWalkTo();
    this._inspectedEnemy = null;
    if (this._consumeIncapacitatedTurn()) return;
    markHeroMoved(this.player);
    const nx = this.player.x + dx, ny = this.player.y + dy;
    const target = this.floor.entityAt(nx, ny);
    if (target && target.kind === 'enemy' && !target.isDead) {
      this._attackEnemyAt(nx, ny);
      return;
    }
    // Spear / Halberd 2-tile Reach Thrust when bumping toward a foe 2 tiles away!
    if (typeof this.player.weaponArchetype === 'function'
      && this.player.weaponArchetype() === 'spear'
      && this.floor.isPassable(nx, ny)) {
      const far = this.floor.entityAt(nx + dx, ny + dy);
      if (far && far.kind === 'enemy' && !far.isDead) {
        this._attackEnemyAt(nx + dx, ny + dy);
        return;
      }
    }
    if (this._tryOpenLockedDoor(nx, ny)) return;
    if (this._tryBreakPropAt(nx, ny)) return;
    if (this.floor.isPassable(nx, ny)) {
      this.combat.execute({ type: 'move', to: { x: nx, y: ny } },
        this.player, { floor: this.floor, player: this.player });
      // Auto-collect crafting materials on step (they live in the unlimited pouch).
      this._autoCollectMaterialsAt(nx, ny);
      tryTriggerAmbush(this);
      this._endPlayerTurn(true);
    }
  }

  /**
   * Detonate an explosive oil barrel with Domino Chain Reactions!
   * Any other oil barrel within Chebyshev distance 2 ignites immediately in sequence.
   */
  _detonateOilBarrelAt(x, y, visited = new Set()) {
    const key = `${x},${y}`;
    if (visited.has(key) || !this.floor) return 0;
    visited.add(key);
    const tile = this.floor.tileAt?.(x, y);
    if (!tile || tile.prop?.kind !== 'oil_barrel') return 0;
    tile.prop = null;
    this.floor.touchRender?.();
    this.bus.emit('crate:broken', { x, y, kind: 'oil_barrel' });

    const blastDmg = 6 + (this.dungeon?.currentIndex || 0);
    let hits = 0;
    for (const e of [...this.floor.enemies()]) {
      if (e.isDead) continue;
      if (Math.max(Math.abs(e.x - x), Math.abs(e.y - y)) <= 1) {
        hits++;
        const dealt = e.takeDamage(blastDmg);
        this.bus.emit('entity:damaged', { entity: e, amount: dealt, source: 'oil_barrel', isCrit: true });
        StatusEffects.apply(e, { status: 'burn', value: 2, duration: 3 }, this.bus);
        if (e.isDead) {
          this.combat._handleDeath(e, this.player, { floor: this.floor, floorIndex: this.dungeon.currentIndex });
        }
      }
    }
    // Domino chain-reaction: ignite any neighboring oil barrels within 2 tiles!
    let chained = 0;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nt = this.floor.tileAt?.(x + dx, y + dy);
        if (nt?.prop?.kind === 'oil_barrel' && !visited.has(`${x + dx},${y + dy}`)) {
          chained += 1;
          hits += this._detonateOilBarrelAt(x + dx, y + dy, visited);
        }
      }
    }
    if (visited.size === 1 || chained > 0) {
      const chainTxt = chained > 0 ? ` Chain reaction (+${chained} barrel${chained > 1 ? 's' : ''})!` : '';
      this.bus.emit('log:message', {
        text: hits > 0
          ? `The oil cask erupts — scorching ${hits} nearby foe${hits > 1 ? 's' : ''}!${chainTxt}`
          : `The oil cask bursts into flame.${chainTxt}`,
        kind: hits > 0 ? 'good' : 'info'
      });
    }
    return hits;
  }

  /** Smash a supply crate (gold + material) or detonate an oil barrel (AOE chain blast!). */
  _tryBreakPropAt(x, y) {
    const tile = this.floor?.tileAt?.(x, y);
    if (!tile?.prop) return false;
    const kind = tile.prop.kind;
    if (kind === 'oil_barrel') {
      this._detonateOilBarrelAt(x, y);
    } else {
      tile.prop = null;
      this.floor.touchRender?.();
      this.bus.emit('crate:broken', { x, y, kind });
      const baseGold = this.rng.randInt(6, 14);
      const bonus = this.player?.relics?.includes('gilded_skull') ? Math.ceil(baseGold * 0.5) : 0;
      const gold = baseGold + bonus;
      this.player.gold += gold;
      this.player.runStats.goldCollected = (this.player.runStats.goldCollected || 0) + gold;
      const matIds = Object.keys(this.content?.materials?.materials || {});
      let matMsg = '';
      if (matIds.length > 0) {
        const mid = this.rng.pick(matIds);
        this.player.addMaterial(mid, 1);
        matMsg = ` & 1 ${this.content.materials.materials[mid]?.name || mid}`;
      }
      this.bus.emit('log:message', {
        text: `Smashed supply crate: +${gold} gold${matMsg}.`,
        kind: 'good'
      });
    }
    this._endPlayerTurn(true);
    return true;
  }

  _autoCollectMaterialsAt(x, y) {
    const stack = this.floor?.itemsAt?.(x, y);
    if (!stack || stack.length === 0) return;
    for (let i = stack.length - 1; i >= 0; i--) {
      const item = stack[i];
      if (!item) continue;
      if (item.type === 'material') {
        stack.splice(i, 1);
        this.player.addMaterial(item.id, item.count || 1);
        this.bus.emit('item:pickedUp', { by: this.player, item, material: true });
      } else if (item.id === 'vault_key') {
        stack.splice(i, 1);
        this.player.vaultKeys = (this.player.vaultKeys || 0) + (item.count || 1);
        this.bus.emit('item:pickedUp', { by: this.player, item });
        this.bus.emit('log:message', { text: 'Vault Key tucked into key pocket.', kind: 'good' });
      } else if (item.stackable && !item.slot && this.player.inventory.findSlotOf(item.id) >= 0) {
        const res = this.player.inventory.add(item);
        if (res.added && res.overflow === 0) {
          stack.splice(i, 1);
          this.bus.emit('item:pickedUp', { by: this.player, item });
        } else if (res.added && res.overflow > 0) {
          item.count = res.overflow;
        }
      }
    }
    if (stack.length === 0) this.floor.items.delete(`${x},${y}`);
  }

  _attackEnemyAt(tx, ty) {
    if (this._consumeIncapacitatedTurn()) return;
    const ent = this.floor.entityAt(tx, ty);
    if (!ent || ent.kind !== 'enemy' || ent.isDead) return;
    this.combat.execute(
      { type: 'attack', target: { x: tx, y: ty } },
      this.player,
      { floor: this.floor, player: this.player }
    );
    this._endPlayerTurn(true);
  }

  /**
   * AIM button — execute a ranged attack against the nearest visible
   * enemy in range with line of sight. No-op if no valid target.
   */
  _playerAimAttack() {
    if (this._consumeIncapacitatedTurn()) return;
    const target = MobileControls.computeAimTarget(this.player, this.floor);
    if (!target) return;
    const range = typeof this.player.effectiveRange === 'function'
      ? this.player.effectiveRange() : 1;
    if (range <= 1) {
      // No ranged weapon — fall back to melee if adjacent.
      const dist = Math.abs(target.x - this.player.x) + Math.abs(target.y - this.player.y);
      if (dist === 1) this._attackEnemyAt(target.x, target.y);
      return;
    }
    const dist = Math.abs(target.x - this.player.x) + Math.abs(target.y - this.player.y);
    if (!this._canUseRanged(dist)) return;
    this.combat.execute(
      { type: 'ranged', target: { x: target.x, y: target.y } },
      this.player,
      { floor: this.floor, player: this.player }
    );
    this._endPlayerTurn(true);
  }

  _spellState() {
    return this.spells.getState(this.heroKind);
  }

  _playerCastSpell() {
    if (this._consumeIncapacitatedTurn()) return;
    if (this.spells.cast(this.heroKind)) this._endPlayerTurn(true);
  }

  _nearestVisibleEnemy(range, requireLineOfSight = false) {
    let best = null;
    let bestDist = Infinity;
    for (const e of this.floor.enemies()) {
      if (e.isDead) continue;
      const t = this.floor.tileAt(e.x, e.y);
      if (!t || !t.visible) continue;
      const dist = Math.abs(e.x - this.player.x) + Math.abs(e.y - this.player.y);
      if (dist > range || dist >= bestDist) continue;
      if (requireLineOfSight && !hasLineOfSight(this.floor, this.player, e)) continue;
      best = e;
      bestDist = dist;
    }
    return best;
  }

  _damageEnemiesInRadius(cx, cy, radius, amount, spellName) {
    let total = 0;
    for (const e of [...this.floor.enemies()]) {
      if (e.isDead) continue;
      const dist = Math.abs(e.x - cx) + Math.abs(e.y - cy);
      if (dist > radius) continue;
      const dealt = this._dealSpellDamage(e, amount, spellName);
      total += dealt;
    }
    if (total > 0 && this.player.spellLifesteal > 0) {
      const healed = this.player.heal(Math.ceil(total * this.player.spellLifesteal));
      if (healed > 0) this.bus.emit('entity:healed', { entity: this.player, amount: healed, source: 'spell' });
    }
    return total;
  }

  _dealSpellDamage(target, amount, spellName) {
    const dealt = target.takeDamage(amount);
    this.bus.emit('entity:attacked', {
      attacker: this.player, target, damage: dealt,
      isCrit: false, isMiss: false, kind: 'magic'
    });
    this.bus.emit('entity:damaged', { entity: target, amount: dealt, source: spellName, isCrit: false });
    if (target.isDead) {
      this.combat._handleDeath(target, this.player, { floor: this.floor, floorIndex: this.dungeon.currentIndex });
    }
    return dealt;
  }

  _revealAround(cx, cy, radius) {
    for (let y = cy - radius; y <= cy + radius; y++) {
      for (let x = cx - radius; x <= cx + radius; x++) {
        if (Math.abs(x - cx) + Math.abs(y - cy) > radius) continue;
        const tile = this.floor.tileAt(x, y);
        if (tile) tile.explored = true;
      }
    }
    this.floor.touchRender?.();
  }

  /** Generous tap hit on adjacent foe (zoom-aware, sprite larger than one tile). */
  _tryTapAttackAdjacent(canvasX, canvasY) {
    const adj = this._adjacentEnemy();
    if (!adj || !this.renderer) return false;
    const cam = this.renderer.camera;
    const z = cam.zoom || 1;
    const cx = (adj.renderX + 0.5) * TILE_SIZE * z + cam.x;
    const cy = (adj.renderY + 0.5) * TILE_SIZE * z + cam.y;
    if (Math.hypot(canvasX - cx, canvasY - cy) <= TILE_SIZE * z * 0.65) {
      this._attackEnemyAt(adj.x, adj.y);
      return true;
    }
    return false;
  }

  _playerPickup() {
    if (this._consumeIncapacitatedTurn()) return;
    const stack = this.floor.itemsAt(this.player.x, this.player.y);
    if (stack.length === 0) {
      const interact = findInteractAt(this.floor, this.player.x, this.player.y)
        || findAdjacentInteract(this.floor, this.player.x, this.player.y);
      if (interact) {
        this._useFloorInteract(interact.x, interact.y, interact.tile);
        return;
      }
      if (this._canOpenForgeHere()) this.bus.emit('request:openCrafting', {});
      return;
    }
    const item = stack[stack.length - 1];
    if (item.type === 'material') {
      this.player.addMaterial(item.id, item.count || 1);
      this.floor.takeItemAt(this.player.x, this.player.y, item);
      this.bus.emit('item:pickedUp', { item, by: this.player, material: true });
      this._endPlayerTurn(true);
      return;
    }
    const { added, overflow } = this.player.inventory.add(item);
    const pickedUp = added && overflow > 0 ? item.clone(item.count - overflow) : item;
    if (!added || overflow > 0) {
      if (!added) { this.bus.emit('inventory:full'); return; }
      item.count = overflow; // leave the rest on the ground
    } else {
      this.floor.takeItemAt(this.player.x, this.player.y, item);
    }
    this.bus.emit('item:pickedUp', { item: pickedUp, by: this.player });
    this._endPlayerTurn(true);
  }

  /**
   * Interactive stairs descent: presents 3 strategic Branching Path cards
   * (Armory Wing / Field Camp / High-Risk Depths) before descending on normal
   * floors. Direct `_playerDescend()` calls still descend immediately.
   */
  _requestDescend() {
    if (this._consumeIncapacitatedTurn()) return;
    const t = this.floor.tileAt(this.player.x, this.player.y);
    if (!t || t.type !== TILE.STAIRS_DOWN) return;
    const isTutorial = !!this.floor?.definition?.tutorial;
    const hasNext = this.dungeon.currentIndex + 1 < this.dungeon.totalFloors;
    if (!isTutorial && hasNext && this.floorEvents && typeof this.floorEvents.show === 'function') {
      const nextNum = this.dungeon.currentIndex + 2;
      this.floorEvents.show({
        title: `CHOOSE PATH · FLOOR ${nextNum}`,
        subtitle: 'Each corridor carries a distinct risk and reward',
        options: [
          {
            id: 'armory',
            label: 'Armory Wing',
            detail: '+10% ATK this floor · +1 bonus gear cache',
            enabled: true
          },
          {
            id: 'camp',
            label: 'Field Camp',
            detail: 'Mend +22% HP · +2 crafting materials',
            enabled: true
          },
          {
            id: 'depths',
            label: 'High-Risk Depths',
            detail: '+35% gold bounty · +1 torch radius · fierce foes',
            enabled: true
          }
        ],
        onPick: (pathId) => {
          this._playerDescend(pathId);
        }
      });
      return;
    }
    this._playerDescend();
  }

  _playerDescend(pathChoice = null) {
    if (this._consumeIncapacitatedTurn()) return;
    const t = this.floor.tileAt(this.player.x, this.player.y);
    if (!t || t.type !== TILE.STAIRS_DOWN) return;

    const gate = gateDescend(
      { billing: this.billing, paywall: this.paywall, bus: this.bus },
      this.dungeon.currentIndex,
      this.mode
    );
    if (gate.blocked) return;

    // Floor cleared bookkeeping.
    this.player.runStats.floorsCleared += 1;
    if (this.floor.clearedWithoutDamage) this.player.runStats.perfectFloors += 1;

    onHeroDescend(this.player);
    const relicHeal = onRelicDescend(this.player);
    if (relicHeal > 0) this.bus.emit('entity:healed', { entity: this.player, amount: relicHeal, source: 'relic' });
    const next = this.dungeon.descend();
    const result = applyDescendTransition(this, next);
    if (result !== 'ok') return;

    // Apply chosen branching path modifier cleanly on the new floor.
    if (pathChoice) this._applyDescendPathBonus(pathChoice);

    this.lighting.compute(this.floor, this.player, effectiveTorchRadius(this.player));
    this._checkBossIntroReveal();
    this.state.patch('run.floorIndex', this.dungeon.currentIndex);
    this._emitFloorEntered(this.dungeon.currentIndex, this.floor);
    this._saveRun();
    // Interstitial goes last: the run is saved and the new floor is fully
    // built, so a player who kills the app during the ad loses nothing.
    // Fire-and-forget — a failed ad must never stall the descent.
    this.ads?.onDescend?.(this.dungeon.currentIndex);
  }

  _applyDescendPathBonus(pathId) {
    const p = this.player;
    if (!p) return;
    p.floorModifiers = p.floorModifiers || { atkPct: 0, defPenalty: 0, torchBonus: 0, critBonus: 0 };
    if (pathId === 'armory') {
      p.floorModifiers.atkPct = (p.floorModifiers.atkPct || 0) + 0.10;
      const pool = Object.values(this.content.items || {}).filter((d) =>
        d && (d.type === 'weapon' || d.type === 'armor' || d.type === 'potion')
      );
      if (pool.length && this.itemFactory) {
        const pick = this.rng.pick(pool);
        const item = this.itemFactory.create(pick.id, 1);
        if (item) this.floor.addItem(p.x, p.y, item);
      }
      this.bus.emit('log:message', { text: 'Armory Wing: +10% ATK this floor & spare gear ahead.', kind: 'good' });
    } else if (pathId === 'camp') {
      const heal = Math.max(4, Math.round(p.stats.hpMax * 0.22));
      const got = p.heal(heal);
      if (got > 0) this.bus.emit('entity:healed', { entity: p, amount: got, source: 'camp' });
      const matIds = Object.keys(this.content?.materials?.materials || {});
      if (matIds.length) p.addMaterial(this.rng.pick(matIds), 2);
      this.bus.emit('log:message', { text: `Field Camp: recovered ${got} HP & gathered 2 materials.`, kind: 'good' });
    } else if (pathId === 'depths') {
      p.floorModifiers.torchBonus = (p.floorModifiers.torchBonus || 0) + 1;
      const bonusGold = 12 + this.dungeon.currentIndex * 3;
      p.gold += bonusGold;
      p.runStats.goldCollected = (p.runStats.goldCollected || 0) + bonusGold;
      for (const e of this.floor.enemies()) {
        if (!e.isDead) e.stats.atk = Math.max(1, Math.round(e.stats.atk * 1.1));
      }
      this.bus.emit('log:message', { text: `High-Risk Depths: +${bonusGold}g bounty & brighter torch.`, kind: 'warn' });
    }
  }

  _checkBossIntroReveal() {
    if (!this.floor || this.floor._bossIntroShown) return;
    for (const e of this.floor.enemies()) {
      if (e.isDead) continue;
      const isBoss = e.defId?.startsWith('boss_') || e.defId?.startsWith('subboss_');
      if (!isBoss) continue;
      const t = this.floor.tileAt?.(e.x, e.y);
      if (t?.visible) {
        this.floor._bossIntroShown = true;
        this.bus.emit('boss:intro', {
          name: e.name || e.defId,
          subtitle: e.defId.startsWith('boss_')
            ? 'Ruler of the Depth — Watch the Ground Telegraphs'
            : 'Elite Floor Guardian Awakens',
          accent: e.defId.startsWith('boss_') ? '#d4be7a' : '#c080ff'
        });
        return;
      }
    }
  }

  /** Use quick bar slot 0–2 (first consumables / throwables in bag order). */
  _playerQuickUse(quickIndex) {
    const slots = findQuickUseSlots(this.player.inventory);
    const invIdx = slots[quickIndex];
    if (invIdx === undefined) return;
    this._playerUseSlot(invIdx);
  }

  _playerUseSlot(index) {
    if (this._consumeIncapacitatedTurn()) return;
    const item = this.player.inventory.getSlot(index);
    if (!item) return;
    // Equip is a free action.
    if (item.slot) {
      const result = Equipment.equipFromSlot(this.player, this.player.inventory, index);
      if (result.ok) this.bus.emit('player:equipped', { item: result.equipped });
      return;
    }
    // Throwables need a target — for v0.1, auto-target the nearest visible enemy in range.
    let throwTarget = null;
    if (item.target === 'tile') {
      throwTarget = this._autoTarget(item.range || 4);
      if (!throwTarget) {
        this.bus.emit('inventory:noTarget');
        return;
      }
    }
    const used = this.combat.useItemSlot({
      player: this.player, floor: this.floor,
      inventory: this.player.inventory, throwTarget
    }, index);
    if (used) this._endPlayerTurn(true);
  }

  _playerTapTile(tx, ty) {
    if (this._consumeIncapacitatedTurn()) return;
    const dxRaw = tx - this.player.x;
    const dyRaw = ty - this.player.y;
    const targetEnemy = this.floor.entityAt(tx, ty);
    const distToTarget = Math.abs(dxRaw) + Math.abs(dyRaw);

    if (targetEnemy && targetEnemy.kind === 'enemy' && distToTarget === 1) {
      this._attackEnemyAt(tx, ty);
      return;
    }

    if (dxRaw === 0 && dyRaw === 0) {
      const adj = this._adjacentEnemy();
      if (adj) {
        this._attackEnemyAt(adj.x, adj.y);
        return;
      }
      const stack = this.floor.itemsAt(tx, ty);
      if (stack.length > 0) {
        this._playerPickup();
        return;
      }
      const tapTile = this.floor.tileAt(tx, ty);
      if (tapTile?.interact && !tapTile.interact.used) {
        this._useFloorInteract(tx, ty, tapTile);
        return;
      }
      this._endPlayerTurn(true);
      return;
    }

    const tapTile = this.floor.tileAt(tx, ty);
    const itemsOnTap = this.floor.itemsAt(tx, ty);
    if (itemsOnTap.length > 0 && distToTarget === 1) {
      this._playerMove(Math.sign(dxRaw), Math.sign(dyRaw));
      return;
    }
    if (tapTile?.interact && !tapTile.interact.used && distToTarget <= 1) {
      this._useFloorInteract(tx, ty, tapTile);
      return;
    }

    if (targetEnemy && targetEnemy.kind === 'enemy') {
      // Spear 2-tile straight-line Reach Thrust on tap!
      if (typeof this.player.weaponArchetype === 'function'
        && this.player.weaponArchetype() === 'spear'
        && distToTarget === 2 && (dxRaw === 0 || dyRaw === 0)) {
        const mx = this.player.x + Math.sign(dxRaw);
        const my = this.player.y + Math.sign(dyRaw);
        if (this.floor.isPassable(mx, my)) {
          this._attackEnemyAt(tx, ty);
          return;
        }
      }
      const range = this.player.effectiveRange();
      if (range > 1 && distToTarget <= range &&
          hasLineOfSight(this.floor, this.player, targetEnemy)) {
        if (!this._canUseRanged(distToTarget)) return;
        this.combat.execute(
          { type: 'ranged', target: { x: tx, y: ty } },
          this.player,
          { floor: this.floor, player: this.player }
        );
        this._endPlayerTurn(true);
        return;
      }
      // Non-adjacent visible enemy tapped with melee weapon: show Tactical Inspect Card!
      if (tapTile?.visible) {
        this._inspectedEnemy = (this._inspectedEnemy === targetEnemy) ? null : targetEnemy;
        return;
      }
    }
    this._inspectedEnemy = null;

    // Smart Multi-Step Tap-to-Walk when tapping an explored tile >= 2 steps away
    // with no visible enemies threatening you!
    if (distToTarget >= 2 && tapTile?.explored && tapTile.isWalkable?.() && !this._hasVisibleEnemy()) {
      this._startWalkTo(tx, ty);
      return;
    }

    // Cardinal tap-to-walk (4-directional, dominant-axis step).
    let dx = 0, dy = 0;
    if (Math.abs(dxRaw) >= Math.abs(dyRaw)) dx = Math.sign(dxRaw);
    else dy = Math.sign(dyRaw);
    this._playerMove(dx, dy);
  }

  _startWalkTo(tx, ty) {
    this._stopWalkTo();
    this._stopAutoExplore();
    this._walkTarget = { x: tx, y: ty };
    this._stepWalkTo();
    if (this._walkTarget && typeof setInterval === 'function') {
      this._walkTimer = setInterval(() => this._stepWalkTo(), 105);
    }
  }

  _stopWalkTo() {
    this._walkTarget = null;
    if (this._walkTimer) {
      clearInterval(this._walkTimer);
      this._walkTimer = null;
    }
  }

  _stepWalkTo() {
    const tgt = this._walkTarget;
    if (!tgt || !this.player || this.player.isDead || !this.floor || this._runEnded) {
      this._stopWalkTo();
      return;
    }
    if (this.player.x === tgt.x && this.player.y === tgt.y) {
      this._stopWalkTo();
      return;
    }
    if (this._hasVisibleEnemy()) {
      this._stopWalkTo();
      return;
    }
    const next = this.pathfinding.nextStep(this.floor, this.player, tgt);
    if (!next) {
      this._stopWalkTo();
      return;
    }
    const prevHp = this.player.stats.hp;
    this._playerMove(next.x - this.player.x, next.y - this.player.y, { fromWalkTo: true });
    if (!this.player || this.player.isDead || this.player.stats.hp < prevHp || this._hasVisibleEnemy()) {
      this._stopWalkTo();
      return;
    }
    if (this.player.x === tgt.x && this.player.y === tgt.y) {
      this._stopWalkTo();
    }
  }

  _canUseRanged(dist) {
    if (dist <= 1) {
      this.bus.emit('ranged:blocked', { reason: 'too_close' });
      return false;
    }
    if ((this.player.rangedFocus || 0) <= 0) {
      this.bus.emit('ranged:blocked', { reason: 'no_focus' });
      return false;
    }
    return true;
  }

  /** @returns {import('../entities/Enemy.js').Enemy|null} */
  _adjacentEnemy() {
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (const [dx, dy] of dirs) {
      const ent = this.floor.entityAt(this.player.x + dx, this.player.y + dy);
      if (ent && ent.kind === 'enemy' && !ent.isDead) return ent;
    }
    return null;
  }

  // --- turn management -----------------------------------------------
  _consumeIncapacitatedTurn() {
    if (!StatusEffects.shouldSkipTurn(this.player)) return false;
    this._endPlayerTurn(true);
    return true;
  }

  _endPlayerTurn(actionTaken) {
    if (!actionTaken) return;
    if (this._processingTurn) return;
    this._processingTurn = true;
    try {
      this._resolvePlayerTurn();
    } catch (err) {
      console.error(LOG.CORE, 'turn resolution failed:', err);
    } finally {
      this._processingTurn = false;
    }
  }

  _resolvePlayerTurn() {
    this.player.runStats.turnsUsed += 1;
    tickHeroPassivesEndOfTurn(this.player);
    tickTriggerCooldowns(this.player);
    // Passive skill tick (Second Wind regen, future passives).
    if (typeof this.player.passiveTurnTick === 'function') this.player.passiveTurnTick();
    const wasDisabled = StatusEffects.isDisabled(this.player);
    this.combat.tickEntity(this.player, { floor: this.floor, floorIndex: this.dungeon.currentIndex });
    if (this.player.isDead) { this._endRun(false); return; }
    if (wasDisabled && !StatusEffects.isDisabled(this.player)
        && this.player.statusEffects.some((e) => e.id === 'steadfast')) {
      this.bus.emit('log:message', {
        text: 'You shake it off. Steadfast — nothing can freeze or stun you for a few turns.',
        kind: 'good'
      });
    }
    applyBiomeTurnTick(this.player, this.floor, this.bus);
    if (this.player.isDead) { this._endRun(false); return; }
    this._tickDepthCurse();
    perfMeter.measure('enemyTurn', () => this._runEnemyTurns());
    // Clear 1-turn Guard stance once enemies have acted.
    if (this.player) {
      this.player._guardActive = false;
      // Gently cool down combat Momentum Streak if player idles 8 turns out of combat.
      if ((this.player.comboStreak || 0) > 0) {
        this.player._turnsSinceCombat = (this.player._turnsSinceCombat || 0) + 1;
        if (this.player._turnsSinceCombat >= 8) this.player.resetStreak?.();
      }
    }
    // CRITICAL: enemy turns can kill the player. Without this check the
    // GameOver scene never triggered and the player was stuck on a dead
    // body that couldn't input. Bug from v0.2.0 first playtest.
    if (this.player.isDead) { this._endRun(false); return; }
    this.pathfinding.invalidate();
    this.lighting.compute(this.floor, this.player, effectiveTorchRadius(this.player));
    this._checkBossIntroReveal();
    this._revealNearbyHazards();
    tickAmbientHazard(this);
    if (this.player.isDead) { this._endRun(false); return; }
    this._refreshEnemyIntents();
    beginPlayerTurnPassives(this.player);

    if (this.player.stats.hp < this.player.stats.hpMax) this.floor.clearedWithoutDamage = false;
    this._saveRun({ immediate: this._skillOfferSavePending });
    this._skillOfferSavePending = false;
  }

  /** Bleeding Dark: periodic HP loss that can never kill or drop below 30%. */
  _tickDepthCurse() {
    const bleed = curseBleedDamage(this.player.depthCurse, this.player, this.player.runStats.turnsUsed);
    if (bleed <= 0) return;
    const dealt = this.player.takeDamage(bleed);
    this.bus.emit('entity:damaged', {
      entity: this.player, amount: dealt,
      source: { name: 'Bleeding Dark', kind: 'curse' }, isCrit: false
    });
    this.bus.emit('log:message', { text: 'The Bleeding Dark draws a little blood.', kind: 'warn' });
  }

  /** Show next-turn intent icons only for visible enemies (zero wasted AI off-screen). */
  _refreshEnemyIntents() {
    if (!this.floor || !this.player) return;
    for (const e of this.floor.enemies()) {
      if (e.isDead) continue;
      const t = this.floor.tileAt?.(e.x, e.y);
      if (!t?.visible) {
        e.intent = null;
        continue;
      }
      e.intent = this._peekEnemyIntent(e) || { type: 'wait' };
    }
  }

  _peekEnemyIntent(enemy) {
    if (StatusEffects.shouldSkipTurn(enemy)) return { type: 'wait' };
    const ctx = {
      floor: this.floor,
      player: this.player,
      rng: this.combat.rng,
      pathfinding: this.pathfinding,
      turn: this.player.runStats.turnsUsed
    };
    // Prefer behavior.previewIntent — never call enemy.decide here (mutates
    // HeavyBehavior counters / Erratic RNG / intent slot).
    if (typeof enemy.behavior?.previewIntent === 'function') {
      try {
        return enemy.behavior.previewIntent(enemy, ctx) || { type: 'wait' };
      } catch (err) {
        console.warn(LOG.CORE, 'previewIntent failed:', err);
      }
    }
    // Legacy heuristic fallback for behaviors without previewIntent.
    const d = Math.abs(enemy.x - this.player.x) + Math.abs(enemy.y - this.player.y);
    if (d === 1) return { type: 'attack', target: { x: this.player.x, y: this.player.y } };
    const beh = enemy.behavior;
    if (beh?.actEveryNTurns && typeof beh._counter === 'number') {
      const next = beh._counter + 1;
      if (next < beh.actEveryNTurns) {
        return { type: 'wait', meta: { winding: true } };
      }
    }
    if (beh?.range && d <= beh.range && d >= (beh.minDistance ?? 0)) {
      return { type: 'ranged', target: { x: this.player.x, y: this.player.y } };
    }
    if (d <= 8) return { type: 'move' };
    return { type: 'wait' };
  }

  _runEnemyTurns() {
    runEnemyTurns({
      floor: this.floor,
      player: this.player,
      combat: this.combat,
      pathfinding: this.pathfinding,
      rng: this.combat.rng,
      bus: this.bus,
      activeDistance: ACTIVE_ENEMY_DISTANCE,
      maxActing: MAX_ACTING_ENEMIES
    });
  }

  // --- spawning -------------------------------------------------------
  _spawnFloorEntities(floor, spawns) {
    spawnFloorEntities(floor, spawns, {
      content: this.content,
      itemFactory: this.itemFactory,
      rng: this.rng,
      enemyScale: () => this._enemyScale(),
      relicCount: () => this.player?.relics?.length || 0,
      behaviors: BEHAVIORS
    });
  }

  _createEnemy(defId, pos, floor) {
    return createEnemy(defId, pos, floor, {
      content: this.content,
      enemyScale: () => this._enemyScale(),
      relicCount: () => this.player?.relics?.length || 0,
      behaviors: BEHAVIORS
    });
  }

  /** Global enemy HP/ATK scale from balance (+ optional Iron Seal Ascension). */
  _enemyScale() {
    const base = enemyCombatScale(this.balance);
    const seal = Math.max(0, Math.min(5, Number(this.state?.state?.meta?.settings?.ironSeal || 0)));
    if (seal <= 0) return base;
    const mul = 1 + seal * 0.08;
    return {
      hp: (base.hp ?? 1) * mul,
      atk: (base.atk ?? 1) * mul
    };
  }

  /** Every run begins with a basic dagger — no cleaver/bow unless shop unlocks. */
  _applyStarterLoadout() {
    const dagger = this.itemFactory.create('worn_dagger', 1);
    if (dagger) this.player.equip(dagger);
    this._fixWornDaggerStats();
  }

  /** Clamp worn dagger ATK on weapon + inventory (old saves / polluted defs). */
  _fixWornDaggerStats() {
    const meta = this.state?.state?.meta;
    const fix = (item) => applyCanonicalItemStats(item, meta);
    fix(this.player?.weapon);
    const slots = this.player?.inventory?.slots || [];
    for (const item of slots) fix(item);
  }

  _applyMetaUnlocks() {
    const meta = this.state.state.meta;
    if (!meta) return;

    // Score-threshold unlocks (legacy v0.1 system).
    for (const id of meta.unlocks || []) {
      if (id === 'worn_dagger') {
        this._fixWornDaggerStats();
      } else if (id === 'veterans_vigor') {
        this.player.stats.hpMax += 10;
        this.player.stats.hp += 10;
      } else if (id === 'lucky_charm') {
        const charm = this.itemFactory.create('revive_charm', 1);
        if (charm) this.player.inventory.add(charm);
      } else if (id === 'map_sense') {
        if (this.dungeon.currentIndex === 0) this.floor?.revealAll();
      }
    }

    // Shop-purchased upgrades (coin economy).
    const ups = meta.shopUpgrades || {};
    if (ups.start_hp) {
      const bonus = ups.start_hp * 5;
      this.player.stats.hpMax += bonus;
      this.player.stats.hp += bonus;
    }
    if (ups.start_atk) this.player.stats.atk += ups.start_atk;
    if (ups.start_def) this.player.stats.def += ups.start_def;
    if (ups.start_dex) this.player.stats.dex += ups.start_dex;
    if (ups.extra_slot) {
      for (let i = 0; i < ups.extra_slot; i++) {
        this.player.inventory.size += 1;
        this.player.inventory.slots.push(null);
      }
    }
    if (ups.start_potion) {
      const potion = this.itemFactory.create('health_potion', 1);
      if (potion) this.player.inventory.add(potion);
    }
    if (ups.start_bow) {
      const bow = this.itemFactory.create('shortbow', 1);
      if (bow) {
        const swap = this.player.equip(bow);
        if (swap) this.player.inventory.add(swap);
      }
    }
    if (ups.start_revive) {
      this.player.reviveCharges += ups.start_revive;
    }
    if (ups.scholar_start) {
      // Grant just enough XP to hit level 2 immediately.
      const need = this.player.xpToNext();
      this.player.gainXP(need);
    }

    // Blitz 10F high-velocity mode bonuses (2.5× XP & starter gold!).
    if (this.mode === 'blitz') {
      this.player.xpMultiplier = (this.player.xpMultiplier || 1) + 1.5;
      this.player.gold = (this.player.gold || 0) + 25;
    }

    // Expedition Outpost permanent facility upgrades (from Emporium).
    if (ups.outpost_armory) {
      this.player.stats.atk += ups.outpost_armory;
      if (ups.outpost_armory >= 3 && this.player.weapon && !this.player.weapon.temperLevel) {
        this.player.weapon.temperLevel = 1;
        this.player.weapon.stats = this.player.weapon.stats || {};
        this.player.weapon.stats.atk = (this.player.weapon.stats.atk || 0) + 1;
        this.player.weapon.name = `${this.player.weapon.name} +1`;
      }
    }
    if (ups.outpost_apothecary) {
      const hpAdd = ups.outpost_apothecary * 4;
      this.player.stats.hpMax += hpAdd;
      this.player.stats.hp += hpAdd;
      if (ups.outpost_apothecary >= 2) {
        const pot = this.itemFactory.create('health_potion', 1);
        if (pot) this.player.inventory.add(pot);
      }
    }
    if (ups.outpost_cartographer) {
      this.player.gold += ups.outpost_cartographer * 15;
      const tAdd = Math.ceil(ups.outpost_cartographer / 2);
      this.player.torchRadius = (this.player.torchRadius || 5) + tAdd;
    }
    if (ups.outpost_training) {
      this.player.xpMultiplier = (this.player.xpMultiplier || 1) + ups.outpost_training * 0.12;
      const extraSlots = Math.floor(ups.outpost_training / 2);
      for (let i = 0; i < extraSlots; i++) {
        this.player.inventory.size += 1;
        this.player.inventory.slots.push(null);
      }
    }

    // Hero Mastery permanent class bonuses (ranks 2..10 earned by playing this hero).
    const mInfo = this.meta?.heroMasteryInfo?.(this.heroKind || this.player.heroKind || 'vigil');
    if (mInfo && mInfo.rank > 1) {
      if (mInfo.hpBonus) {
        this.player.stats.hpMax += mInfo.hpBonus;
        this.player.stats.hp += mInfo.hpBonus;
      }
      if (mInfo.atkBonus) this.player.stats.atk += mInfo.atkBonus;
      if (mInfo.defBonus) this.player.stats.def += mInfo.defBonus;
      if (mInfo.cdReduction) this.player.spellCooldownReduction = (this.player.spellCooldownReduction || 0) + mInfo.cdReduction;
      if (mInfo.torchBonus) this.player.torchRadius = (this.player.torchRadius || 5) + mInfo.torchBonus;
      if (mInfo.critBonus) this.player.critSkillBonus = (this.player.critSkillBonus || 0) + mInfo.critBonus;
    }
  }

  // --- targeting helper ----------------------------------------------
  _autoTarget(range) {
    let best = null, bestDist = Infinity;
    for (const e of this.floor.enemies()) {
      const t = this.floor.tileAt(e.x, e.y);
      if (!t || !t.visible) continue;
      const d = Math.abs(e.x - this.player.x) + Math.abs(e.y - this.player.y);
      if (d <= range && d < bestDist) { best = e; bestDist = d; }
    }
    return best ? { x: best.x, y: best.y } : null;
  }

  // --- finalization --------------------------------------------------
  _endRun(victory) {
    this._runEnded = true;
    this._cancelPendingRunSave();
    let reviveSnapshot = null;
    if (!victory) {
      try {
        const saved = this.save?.loadRun?.();
        if (saved && !saved._tampered && typeof saved.seed === 'number') reviveSnapshot = saved;
      } catch { /* revive is optional; death flow must still finalize */ }
    }
    this.save?.clearRun?.();
    const p = this.player;
    const skillPool = (this.content?.skills?.skills) || [];
    const skillNames = (p.skills || []).map((id) => {
      const def = skillPool.find((s) => s.id === id);
      return def?.name || id;
    });
    const gear = [
      p.weapon?.name, p.armor?.name, p.helm?.name,
      p.legs?.name, p.necklace?.name, p.ring?.name
    ].filter(Boolean);
    const floorReached = (p.runStats?.floorsCleared || 0) + 1;
    const premiumUnlocked = !!this.billing?.isPremium?.();
    const summary = {
      ...p.runStats,
      died: !victory,
      mode: this.mode,
      seed: this.seed,
      heroKind: p.heroKind || this.heroKind || 'vigil',
      level: p.stats?.level || 1,
      skills: skillNames,
      gear,
      weaponName: p.weapon?.name || '',
      duoSynergies: [...(p.duoSynergies || [])],
      maxStreak: p.runStats?.maxStreak || 0,
      bountiesCleared: p.runStats?.bountiesCleared || 0,
      deathHint: victory ? null : this._deathHint(p),
      floorName: this.floor?.definition?.name || '',
      biomeId: this.floor?.definition?.biomeId || '',
      biomeTeaser: this._biomeTeaser(p),
      teachLine: victory ? null : this._teachLine(p),
      floorReached,
      premiumUnlocked,
      showUnlockCta: !victory && !premiumUnlocked && floorReached < 100,
      reviveSnapshot,
      canOfferRevive: !victory && !!reviveSnapshot && !!this.ads?.canOfferRevive?.()
    };
    if (victory) this.bus.emit('run:victory', summary);
    else this.bus.emit('run:over', summary);
  }

  /** Short coaching line for the game-over recap. */
  _deathHint(player) {
    const floor = (player.runStats?.floorsCleared || 0) + 1;
    const killedBy = player.runStats?.killedBy || '';
    if (/boss|regent|titan|oracle|below|knight|stalker|prior|seraph/i.test(killedBy)) {
      return 'hint_boss';
    }
    if (!player.armor && floor >= 3) return 'hint_armor';
    if ((player.runStats?.itemsUsed || 0) < 2 && floor >= 4) return 'hint_consumables';
    if ((player.skills || []).length === 0 && floor >= 5) return 'hint_skills';
    if (floor <= 3) return 'hint_early';
    return 'hint_torch';
  }

  /** Extra teaching blurb for death recap. */
  _teachLine(player) {
    const floor = (player.runStats?.floorsCleared || 0) + 1;
    const enemies = player.runStats?.enemiesDefeated || 0;
    if (floor === 10 || floor === 11) return 'teach_paywall';
    if (enemies < floor) return 'teach_clear';
    if ((player.skills || []).length < 2 && floor >= 6) return 'teach_skills';
    return 'teach_default';
  }

  /** Tease the next biome on mid-run deaths, to pull the player back in. */
  _biomeTeaser(player) {
    const floor = (player.runStats?.floorsCleared || 0) + 1;
    if (floor < 8 || floor > 12) return null;
    const biomes = this.content?.biomes?.biomes || [];
    const next = biomes[1] || biomes.find((b) => b.id === 'bone_garden');
    if (!next) return null;
    return { id: next.id, name: next.name, atmosphere: next.atmosphere || next.subtitle || '' };
  }

  // --- commands from UI ----------------------------------------------
  _wireCommands() {
    this._listen('command:useSlot', ({ index }) => {
      this._playerUseSlot(index);
      this.inventoryUI.hide();
      this._saveRun();
    });
    this._listen('command:equipSlot', ({ index }) => {
      this._playerUseSlot(index);
      this._saveRun();
    });
    this._listen('command:dropSlot', ({ index }) => this._dropSlot(index));
    this._listen('command:salvageSlot', ({ index }) => this._salvageSlot(index));
    this._listen('command:salvageWeak', () => this._salvageWeak());
    this._listen('command:unequip', ({ slot }) => this._unequipSlot(slot));
  }

  _salvageSlot(index) {
    if (!this.player?.inventory) return;
    const item = this.player.inventory.takeAll(index);
    if (!item) return;
    const res = salvageItem(this.player, item, this.floor?.definition?.biomeId);
    Haptics.reward();
    this.bus.emit('log:message', {
      text: `Salvaged ${item.name}: +${res.gold}g${res.materialCount ? ` & +${res.materialCount} material` : ''}.`,
      kind: 'good'
    });
    this._saveRun();
  }

  _salvageWeak() {
    if (!this.player) return;
    const res = salvageAllWeak(this.player, this.floor?.definition?.biomeId);
    if (res.count <= 0) {
      this.bus.emit('log:message', { text: 'No weaker gear to salvage.', kind: 'info' });
      return;
    }
    Haptics.reward();
    this.bus.emit('log:message', {
      text: `Salvaged ${res.count} weaker item${res.count > 1 ? 's' : ''}: +${res.gold}g & +${res.mats} scrap!`,
      kind: 'good'
    });
    this._saveRun();
  }

  /**
   * Unequip a piece from the player and stash it back into the inventory.
   * Called from VigilScreen when user taps an UNEQUIP card button.
   */
  _unequipSlot(slot) {
    // Lazy import via dynamic — actually we already imported Equipment elsewhere.
    // Inline the logic to avoid circular import risk.
    const player = this.player;
    if (!player) return;
    const current = slot === 'weapon' ? player.weapon
                  : slot === 'armor'  ? player.armor
                  : slot === 'helm'   ? player.helm
                  : slot === 'legs'   ? player.legs
                  : slot === 'necklace' ? player.necklace
                  : slot === 'ring'   ? player.ring
                  : null;
    if (!current) return;
    if (player.inventory.isFull()) {
      this.bus.emit('inventory:full');
      return;
    }
    // Reverse stat side-effects.
    if (current.stats?.dex) player.stats.dex -= current.stats.dex;
    if (current.stats?.hpMaxBonus) {
      player.stats.hpMax = Math.max(1, player.stats.hpMax - current.stats.hpMaxBonus);
      player.stats.hp = Math.min(player.stats.hp, player.stats.hpMax);
    }
    if (slot === 'weapon') player.weapon = null;
    else if (slot === 'armor') player.armor = null;
    else if (slot === 'helm') player.helm = null;
    else if (slot === 'legs') player.legs = null;
    else if (slot === 'necklace') player.necklace = null;
    else if (slot === 'ring') player.ring = null;
    player.inventory.add(current);
    this.bus.emit('player:unequipped', { item: current, slot });
    this._saveRun();
  }

  _dropSlot(index) {
    const item = this.player.inventory.takeAll(index);
    if (!item) return;
    this.floor.addItem(this.player.x, this.player.y, item);
    this.bus.emit('item:dropped', { item });
    this._saveRun();
  }

  static _rarityColor(rarity) {
    switch (rarity) {
      case 'uncommon': return COLOR.itemUncommon;
      case 'rare': return COLOR.itemRare;
      case 'epic': return COLOR.itemEpic;
      default: return COLOR.goldDim;
    }
  }

  static _itemStatLine(item) {
    const parts = [];
    const s = item?.stats || {};
    if (s.atk) parts.push(`${s.atk > 0 ? '+' : ''}${s.atk} ATK`);
    if (s.def) parts.push(`${s.def > 0 ? '+' : ''}${s.def} DEF`);
    if (s.dex) parts.push(`${s.dex > 0 ? '+' : ''}${s.dex} DEX`);
    if (s.hpMaxBonus) parts.push(`+${s.hpMaxBonus} HP`);
    if (s.attackRange) parts.push(`RANGE ${s.attackRange}`);
    return parts.join('   ');
  }

  _saveRun({ immediate = false } = {}) {
    this.runPersistence.saveRun({ immediate });
  }

  _scheduleRunSave() {
    this.runPersistence.scheduleRunSave();
  }

  _cancelPendingRunSave() {
    this.runPersistence.cancelPendingRunSave();
  }

  _flushRunSave(savedAt = Date.now()) {
    this.runPersistence.flushRunSave(savedAt);
  }

  flushRunSave(savedAt = Date.now()) {
    this.runPersistence.flushRunSave(savedAt);
  }

  _playerSnapshot() {
    return this.runPersistence.playerSnapshot();
  }

  _floorSnapshot(floor) {
    return this.runPersistence.floorSnapshot(floor);
  }

  _restorePlayerSnapshot(player, snap) {
    this.runPersistence.restorePlayerSnapshot(player, snap);
  }

  _restoreFloorSnapshot(floor, snap = {}) {
    this.runPersistence.restoreFloorSnapshot(floor, snap);
  }
}
