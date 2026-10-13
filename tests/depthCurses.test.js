import { describe, it, expect } from 'vitest';
import { makeScene, warpTo } from './sim/playthrough.js';
import {
  DEPTH_CURSES, rollDepthCurse, curseBleedDamage, curseChanceForFloor, MIN_TORCH_RADIUS,
  RESTLESS_ATK_MUL
} from '../src/gameplay/depthCurses.js';
import { effectiveTorchRadius } from '../src/gameplay/heroPassives.js';

/** First seed whose floor `floorIndex` carries `curseId`. */
function seedWithCurse(curseId, floorIndex = 72) {
  const def = { index: floorIndex, type: null };
  for (let seed = 1; seed < 5000; seed++) if (rollDepthCurse(seed, def) === curseId) return seed;
  throw new Error(`no seed for ${curseId}`);
}

function sceneOn(seed, floorIndex) {
  const { scene, bus } = makeScene(seed);
  scene._enterImpl();
  warpTo(scene, floorIndex);
  return { scene, bus };
}

describe('which floors are cursed', () => {
  it('only plain floors 41–99 can be cursed', () => {
    const { scene } = makeScene(4242);
    for (const def of scene.dungeon.floorDefs) {
      if (!def.curse) continue;
      const n = def.index + 1;
      expect(n).toBeGreaterThanOrEqual(41);
      expect(n).toBeLessThanOrEqual(99);
      expect(def.type == null).toBe(true);           // never a boss vault, forge or the finale
      expect(DEPTH_CURSES[def.curse]).toBeTruthy();
    }
  });

  it('curses most deep floors, more often the deeper you go', () => {
    expect(curseChanceForFloor(40)).toBe(0);
    expect(curseChanceForFloor(45)).toBeLessThan(curseChanceForFloor(55));
    expect(curseChanceForFloor(55)).toBeLessThan(curseChanceForFloor(65));
    expect(curseChanceForFloor(65)).toBeLessThan(curseChanceForFloor(75));
    expect(curseChanceForFloor(75)).toBeLessThan(curseChanceForFloor(85));
    expect(curseChanceForFloor(95)).toBe(1);                  // the last stretch is always cursed
    expect(curseChanceForFloor(85)).toBeLessThan(curseChanceForFloor(95));
    let cursed = 0, plain = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const { scene } = makeScene(seed);
      for (const def of scene.dungeon.floorDefs.slice(70, 99)) {
        if (def.type) continue;
        plain++;
        if (def.curse) cursed++;
      }
    }
    expect(cursed / plain).toBeGreaterThan(0.8);
    expect(cursed / plain).toBeLessThan(0.97);
  });

  it('is fixed by the run seed, so a resumed run sees the same curse', () => {
    const curses = (seed) => makeScene(seed).scene.dungeon.floorDefs.map((d) => d.curse);
    expect(curses(321)).toEqual(curses(321));
    expect(curses(321)).not.toEqual(curses(322));
  });
});

describe('curse effects on a real floor', () => {
  it('Lantern Blight shrinks the torch but never blinds the player', () => {
    const { scene } = sceneOn(seedWithCurse('lantern_blight'), 72);
    const p = scene.player;
    expect(p.depthCurse).toBe('lantern_blight');
    const cursed = effectiveTorchRadius(p);
    p.depthCurse = null;
    expect(effectiveTorchRadius(p)).toBe(Math.max(MIN_TORCH_RADIUS, cursed + 2));
    p.depthCurse = 'lantern_blight';
    p.torchRadius = 1;
    p.floorModifiers = { ...p.floorModifiers, torchBonus: -2 };
    expect(effectiveTorchRadius(p)).toBe(MIN_TORCH_RADIUS);
  });

  it('Shattered Guard cuts DEF by about 20%', () => {
    const { scene } = sceneOn(seedWithCurse('shattered_guard'), 72);
    const p = scene.player;
    p.stats.def = 40;
    const cursed = p.totalDef();
    p.depthCurse = null;
    const clean = p.totalDef();
    expect(clean - cursed).toBe(Math.round(clean * 0.20));
  });

  it('Restless Dead makes every enemy on the floor hit harder', () => {
    const seed = seedWithCurse('restless_dead');
    const { scene } = sceneOn(seed, 72);
    const enemy = scene.floor.enemies().find((e) => e.kind === 'enemy' && !e.elite);
    expect(enemy).toBeTruthy();
    const plainDef = { ...scene.floor.definition, curse: null };
    const plain = scene._createEnemy(enemy.defId, { x: enemy.x, y: enemy.y }, { ...scene.floor, definition: plainDef });
    expect(enemy.stats.atk).toBe(Math.max(1, Math.round(plain.stats.atk * RESTLESS_ATK_MUL)));
  });

  it('Elite Host fills the floor with far more elites', () => {
    let host = 0, hostAll = 0, other = 0, otherAll = 0;
    for (let seed = 1; seed <= 400 && hostAll < 60; seed++) {
      const def = { index: 72, type: null };
      const curse = rollDepthCurse(seed, def);
      if (curse !== 'elite_host' && otherAll >= 60) continue;
      const { scene } = sceneOn(seed, 72);
      const foes = scene.floor.enemies().filter((e) => !/boss_/.test(e.defId));
      const elites = foes.filter((e) => e.elite).length;
      if (curse === 'elite_host') { host += elites; hostAll += foes.length; } else { other += elites; otherAll += foes.length; }
    }
    expect(host / hostAll).toBeGreaterThan((other / otherAll) * 1.4);
  });

  it('Bleeding Dark ticks every 6 turns and can never kill or drop the player below 30%', () => {
    const p = { isDead: false, stats: { hp: 100, hpMax: 100 } };
    expect(curseBleedDamage('bleeding_dark', p, 5)).toBe(0);
    expect(curseBleedDamage('bleeding_dark', p, 6)).toBe(4);
    expect(curseBleedDamage('shattered_guard', p, 6)).toBe(0);
    p.stats.hp = 31;
    expect(curseBleedDamage('bleeding_dark', p, 12)).toBe(1);
    p.stats.hp = 30;
    expect(curseBleedDamage('bleeding_dark', p, 12)).toBe(0);
    p.stats.hp = 1;
    expect(curseBleedDamage('bleeding_dark', p, 12)).toBe(0);
  });

  it('Bleeding Dark through real turns never bleeds the player below 30%', () => {
    const { scene, bus } = sceneOn(seedWithCurse('bleeding_dark'), 72);
    for (const e of scene.floor.enemies()) scene.floor.removeEntity(e);
    const p = scene.player;
    const floorHp = Math.ceil(p.stats.hpMax * 0.3);
    const after = [];
    bus.on('entity:damaged', ({ entity, source }) => {
      if (entity === p && source?.kind === 'curse') after.push(p.stats.hp);
    });
    for (let t = 0; t < 400 && !p.isDead; t++) scene.handleInput({ type: 'wait' });
    expect(after.length).toBeGreaterThan(5);           // it really ticked
    expect(Math.min(...after)).toBeGreaterThanOrEqual(floorHp);
    expect(p.isDead).toBe(false);
  });

  it('is re-applied after a real save and resume', () => {
    const seed = seedWithCurse('shattered_guard');
    const { scene } = sceneOn(seed, 72);
    let saved = null;
    scene.save = { saveRun: (snap) => { saved = JSON.parse(JSON.stringify(snap)); } };
    scene.runPersistence.flushRunSave();
    const { scene: reloaded } = makeScene(saved.seed);
    reloaded.resumeSnapshot = saved;
    reloaded._enterImpl();
    expect(reloaded.dungeon.currentIndex).toBe(72);
    expect(reloaded.player.depthCurse).toBe('shattered_guard');
  });

  it('is lifted on the next uncursed floor', () => {
    const seed = seedWithCurse('lantern_blight', 72);
    const { scene } = sceneOn(seed, 72);
    expect(scene.player.depthCurse).toBe('lantern_blight');
    warpTo(scene, 79);                                  // boss vault: never cursed
    expect(scene.player.depthCurse).toBe(null);
  });
});
