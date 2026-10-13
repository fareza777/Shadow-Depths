import { describe, it, expect } from 'vitest';
import { makeScene, warpTo } from './sim/playthrough.js';
import {
  RELICS, RELIC_CHOICES, grantRelic, rollRelicChoices, onRelicDescend
} from '../src/gameplay/relics.js';
import { effectiveTorchRadius } from '../src/gameplay/heroPassives.js';
import { RELIC_ALTAR_KIND } from '../src/gameplay/relicAltar.js';

function panelStub() {
  return {
    open: false, cfg: null,
    show(cfg) { this.cfg = cfg; this.open = true; },
    hide() { this.open = false; },
    pick(id) { this.cfg.onPick(id); this.hide(); }
  };
}

function bossFloor(seed, floorNumber = 10) {
  const { scene, bus } = makeScene(seed);
  scene._enterImpl();
  warpTo(scene, floorNumber - 1);
  scene.floorEvents = panelStub();
  return { scene, bus };
}

function killBoss(scene) {
  const boss = scene.floor.enemies().find((e) => e.defId.startsWith('boss_'));
  expect(boss).toBeTruthy();
  boss.stats.hp = 0;
  boss.isDead = true;
  scene.combat._handleDeath(boss, scene.player, { floor: scene.floor });
  return boss;
}

function findAltar(floor) {
  for (let y = 0; y < floor.height; y++) for (let x = 0; x < floor.width; x++) {
    const it = floor.tiles[y][x].interact;
    if (it?.kind === RELIC_ALTAR_KIND) return { x, y, interact: it };
  }
  return null;
}

function stepOnto(scene, pos) {
  scene.floor.moveEntity(scene.player, pos.x, pos.y);
  scene.player.x = pos.x;
  scene.player.y = pos.y;
}

function roundTrip(scene) {
  let saved = null;
  scene.save = { saveRun: (snap) => { saved = JSON.parse(JSON.stringify(snap)); } };
  scene.runPersistence.flushRunSave();
  const { scene: reloaded } = makeScene(saved.seed);
  reloaded.resumeSnapshot = saved;
  reloaded._enterImpl();
  reloaded.floorEvents = panelStub();
  return reloaded;
}

describe('a boss leaves a Relic Altar', () => {
  it('raises an altar with three different relics the player can walk to', () => {
    for (const f of [10, 20, 30, 50, 70, 80, 90]) {
      const { scene } = bossFloor(600 + f, f);
      const boss = killBoss(scene);
      const altar = findAltar(scene.floor);
      expect(altar, `floor ${f}`).toBeTruthy();
      expect(new Set(altar.interact.relicChoices).size).toBe(RELIC_CHOICES);
      expect(Math.max(Math.abs(altar.x - boss.x), Math.abs(altar.y - boss.y))).toBeLessThanOrEqual(6);
      const path = scene.pathfinding.findPath(scene.floor, { x: scene.player.x, y: scene.player.y },
        { x: altar.x, y: altar.y }, { canPassEntity: () => true });
      expect(path, `floor ${f} altar reachable`).toBeTruthy();
    }
  });

  it('gives no altar for a sub-boss or the final boss', () => {
    const { scene } = bossFloor(11, 15);
    const sub = scene.floor.enemies().find((e) => e.defId.startsWith('subboss_'));
    scene.combat._handleDeath(sub, scene.player, { floor: scene.floor });
    expect(findAltar(scene.floor)).toBeNull();

    const fin = bossFloor(12, 100).scene;
    killBoss(fin);
    expect(findAltar(fin.floor)).toBeNull();
    expect(fin.floor.stairsDown).toBeTruthy();         // the way out still opens
  });

  it('lets the player take one relic, once', () => {
    const { scene } = bossFloor(21, 10);
    killBoss(scene);
    const altar = findAltar(scene.floor);
    stepOnto(scene, altar);
    const turns = scene.player.runStats.turnsUsed;
    scene._playerPickup();
    expect(scene.floorEvents.open).toBe(true);
    expect(scene.floorEvents.cfg.options).toHaveLength(RELIC_CHOICES);
    const choice = altar.interact.relicChoices[1];
    scene.floorEvents.pick(choice);
    expect(scene.player.relics).toEqual([choice]);
    expect(scene.floor.tileAt(altar.x, altar.y).interact.used).toBe(true);
    expect(scene.player.runStats.turnsUsed).toBe(turns);   // choosing is free
    scene._playerPickup();                                 // a spent altar does nothing
    expect(scene.floorEvents.open).toBe(false);
    expect(scene.player.relics).toEqual([choice]);
  });

  it('can be left and come back to: LEAVE takes nothing', () => {
    const { scene } = bossFloor(22, 10);
    killBoss(scene);
    const altar = findAltar(scene.floor);
    stepOnto(scene, altar);
    scene._playerPickup();
    scene.floorEvents.hide();                              // LEAVE / Android back
    expect(scene.player.relics).toEqual([]);
    expect(scene.floor.tileAt(altar.x, altar.y).interact.used).toBe(false);
    scene._playerPickup();
    expect(scene.floorEvents.open).toBe(true);
  });

  it('keeps an untouched altar, with the same three relics, across save and resume', () => {
    const { scene } = bossFloor(23, 20);
    killBoss(scene);
    const before = findAltar(scene.floor);
    const reloaded = roundTrip(scene);
    const after = findAltar(reloaded.floor);
    expect(after).toBeTruthy();
    expect([after.x, after.y]).toEqual([before.x, before.y]);
    expect(after.interact.relicChoices).toEqual(before.interact.relicChoices);
    expect(after.interact.used).toBe(false);
  });

  it('keeps taken relics and their effects across save and resume, without doubling them', () => {
    const { scene } = bossFloor(24, 10);
    const p = scene.player;
    const hpMax = p.stats.hpMax, xpMul = p.xpMultiplier, revives = p.reviveCharges;
    for (const id of ['vitality_root', 'sage_tome', 'phoenix_feather', 'iron_vow']) grantRelic(p, id);
    const hpAfter = p.stats.hpMax, defAfter = p.totalDef();
    expect(hpAfter).toBe(hpMax + Math.round(hpMax * 0.10));
    expect(p.xpMultiplier).toBeCloseTo(xpMul + 0.15);
    expect(p.reviveCharges).toBe(revives + 1);

    const again = roundTrip(roundTrip(scene)).player;
    expect(again.relics).toEqual(['vitality_root', 'sage_tome', 'phoenix_feather', 'iron_vow']);
    expect(again.stats.hpMax).toBe(hpAfter);
    expect(again.xpMultiplier).toBeCloseTo(xpMul + 0.15);
    expect(again.reviveCharges).toBe(revives + 1);
    expect(again.totalDef()).toBe(defAfter);
  });

  it('drops unknown relic ids from an old or tampered save', () => {
    const { scene } = bossFloor(25, 10);
    scene.player.relics = ['iron_vow', 'not_a_relic'];
    expect(roundTrip(scene).player.relics).toEqual(['iron_vow']);
  });

  it('loads a save from before relics existed', () => {
    const { scene } = bossFloor(26, 10);
    let saved = null;
    scene.save = { saveRun: (snap) => { saved = JSON.parse(JSON.stringify(snap)); } };
    scene.runPersistence.flushRunSave();
    delete saved.player.relics;
    const { scene: reloaded } = makeScene(saved.seed);
    reloaded.resumeSnapshot = saved;
    reloaded._enterImpl();
    expect(reloaded.player.relics).toEqual([]);
    expect(reloaded.player.totalAtk()).toBeGreaterThan(0);
  });
});

describe('relic choices', () => {
  it('offers three different relics the player does not already own', () => {
    const owned = ['iron_vow', 'sage_tome'];
    const c = rollRelicChoices(5, 9, owned);
    expect(c).toHaveLength(3);
    expect(new Set(c).size).toBe(3);
    for (const id of c) { expect(RELICS[id]).toBeTruthy(); expect(owned).not.toContain(id); }
    expect(rollRelicChoices(5, 9, owned)).toEqual(c);
  });

  it('still has three to offer at the last altar of a full run', () => {
    // Nine bosses (floors 10–90) take one relic each.
    const owned = [];
    for (let i = 0; i < 9; i++) {
      const c = rollRelicChoices(77, i * 10 + 9, owned);
      expect(c).toHaveLength(RELIC_CHOICES);
      owned.push(c[0]);
    }
  });

  it('refuses duplicates and unknown relics', () => {
    const { scene } = makeScene(1);
    scene._enterImpl();
    expect(grantRelic(scene.player, 'iron_vow')).toBe(true);
    expect(grantRelic(scene.player, 'iron_vow')).toBe(false);
    expect(grantRelic(scene.player, 'nope')).toBe(false);
    expect(scene.player.relics).toEqual(['iron_vow']);
  });
});

describe('relic effects through the real game code', () => {
  function fresh() {
    const { scene, bus } = makeScene(31);
    scene._enterImpl();
    warpTo(scene, 30);
    return { scene, bus, p: scene.player };
  }

  it("Whetstone Idol, Iron Vow, Hunter's Eye and Pilgrim's Lantern raise the right stats", () => {
    const { p } = fresh();
    const atk = p.totalAtk(), def = p.totalDef(), crit = p.critChance(), torch = effectiveTorchRadius(p);
    grantRelic(p, 'whetstone_idol'); grantRelic(p, 'iron_vow');
    grantRelic(p, 'hunters_eye'); grantRelic(p, 'pilgrims_lantern');
    expect(p.totalAtk()).toBeGreaterThan(atk);
    expect(p.totalDef()).toBeGreaterThan(def);
    expect(p.critChance()).toBeCloseTo(Math.min(0.95, crit + 0.04));
    expect(effectiveTorchRadius(p)).toBe(torch + 1);
  });

  it('Stone Skin takes less damage from enemy hits', () => {
    const avg = (relic) => {
      const { scene, p } = fresh();
      if (relic) grantRelic(p, relic);
      const foe = scene.floor.enemies().find((e) => !e.defId.startsWith('boss_'));
      foe.stats.atk = p.totalDef() + 60;
      p.stats.dex = -999;
      let total = 0;
      for (let i = 0; i < 400; i++) {
        p.stats.hp = p.stats.hpMax = 99999;
        scene.combat._resolveHit(foe, p, 'melee', { floor: scene.floor });
        total += 99999 - p.stats.hp;
      }
      return total / 400;
    };
    expect(avg('stone_skin')).toBeLessThan(avg(null) * 0.97);
  });

  it('Ember Heart heals on a kill; Gilded Skull adds gold', () => {
    const { scene, p } = fresh();
    grantRelic(p, 'ember_heart'); grantRelic(p, 'gilded_skull');
    p.stats.hp = 10;
    const foe = scene.floor.enemies().find((e) => !e.defId.startsWith('boss_'));
    foe.goldDrop = [10, 10];
    foe.xpReward = 0;                                    // no level-up heal in the way
    const gold = p.gold;
    foe.stats.hp = 0; foe.isDead = true;
    scene.combat._handleDeath(foe, p, { floor: scene.floor });
    expect(p.stats.hp).toBe(10 + Math.max(1, Math.round(p.stats.hpMax * 0.01)));
    expect(p.gold - gold).toBe(14);
  });

  it('Blood Chalice heals when descending', () => {
    const { p } = fresh();
    grantRelic(p, 'blood_chalice');
    p.stats.hp = 1;
    expect(onRelicDescend(p)).toBe(Math.round(p.stats.hpMax * 0.15));
  });

  it('Phoenix Feather really brings the player back once', () => {
    const { scene, p } = fresh();
    p.reviveCharges = 0;
    grantRelic(p, 'phoenix_feather');
    p.stats.hp = 0; p.isDead = true;
    scene.combat._handleDeath(p, { name: 'test' }, { floor: scene.floor });
    expect(p.isDead).toBe(false);
    expect(p.stats.hp).toBeGreaterThan(0);
  });
});
