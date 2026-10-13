import { describe, it, expect } from 'vitest';
import { makeScene, warpTo } from './sim/playthrough.js';
import { floorTuning } from '../src/core/EnemyFactory.js';
import { validateContent } from '../src/content/validators.js';
import enemies from '../data/enemies.json';

const BELOW = 'boss_the_below';

function bossOn(floorNum) {
  const { scene } = makeScene(4242 + floorNum);
  scene._enterImpl();
  warpTo(scene, floorNum - 1);
  const boss = scene.floor.enemies().find((e) => e.defId === BELOW);
  return { scene, boss };
}

describe('The Below is tuned per floor so the deep bosses get harder, not easier', () => {
  // One stat block guards floors 80, 90 and 100. The player outgrows it
  // across those floors, so untuned it was a wall at 80 and softest at 100.
  const fights = [80, 90, 100].map((f) => ({ f, ...bossOn(f) }));

  it('spawns on each of its floors', () => {
    for (const { f, boss } of fights) expect(boss, `floor ${f}`).toBeTruthy();
  });

  it('attacks no faster on an earlier floor than on a later one', () => {
    const tempo = fights.map(({ boss }) => boss.behavior.baseEvery);
    expect(tempo[0]).toBeGreaterThanOrEqual(tempo[1]);
    expect(tempo[1]).toBeGreaterThanOrEqual(tempo[2]);
    expect(tempo[2]).toBe(1);                        // the finale keeps its full tempo
  });

  it('hits harder on each deeper floor', () => {
    const atk = fights.map(({ boss }) => boss.stats.atk);
    expect(atk[0]).toBeLessThan(atk[1]);
    expect(atk[1]).toBeLessThan(atk[2]);
  });

  it('leaves floor 100 exactly as authored', () => {
    expect(floorTuning(enemies[BELOW], fights[2].scene.floor)).toBeNull();
  });

  it('rebuilds a saved boss with the same tuning on resume', () => {
    const { scene, boss } = fights[0];
    const again = scene._createEnemy(BELOW, { x: boss.x, y: boss.y }, scene.floor);
    expect(again.stats.atk).toBe(boss.stats.atk);
    expect(again.behavior.baseEvery).toBe(boss.behavior.baseEvery);
  });
});

describe('The Below answers the relics the player carries', () => {
  function belowWith(relics) {
    const { scene } = makeScene(4342);
    scene._enterImpl();
    scene.player.relics = relics;
    warpTo(scene, 99);
    return scene.floor.enemies().find((e) => e.defId === BELOW);
  }

  it('hits 1% harder per relic, so a full set helps without trivialising the finale', () => {
    const none = belowWith([]).stats.atk;
    const nine = belowWith(['iron_vow', 'sage_tome', 'ember_heart', 'stone_skin', 'hunters_eye',
      'blood_chalice', 'gilded_skull', 'vitality_root', 'whetstone_idol']).stats.atk;
    expect(nine).toBe(Math.round(none * (1 + enemies[BELOW].behaviorParams.atkPerRelic * 9)));
  });

  it('leaves every other enemy untouched by relics', () => {
    for (const [id, def] of Object.entries(enemies)) {
      if (id !== BELOW) expect(def.behaviorParams?.atkPerRelic, id).toBeUndefined();
    }
  });
});

describe('per-floor tuning content checks', () => {
  const check = (byFloor) => validateContent({
    items: {}, skills: { skills: [] }, biomes: { biomes: [] }, heroSpells: {},
    enemies: { b: { id: 'b', name: 'B', stats: { hp: 1, atk: 1, def: 0 }, behavior: 'boss_pattern',
      behaviorParams: { byFloor } } }
  }).issues.filter((i) => i.includes('byFloor'));

  it('accepts the shipped data', () => {
    const issues = validateContent({ enemies, items: {}, skills: { skills: [] }, biomes: { biomes: [] }, heroSpells: {} })
      .issues.filter((i) => i.includes('byFloor'));
    expect(issues).toEqual([]);
  });

  it('rejects a bad floor key, tempo or multiplier', () => {
    expect(check({ x: { atkMul: 1 } })).toHaveLength(1);
    expect(check({ 80: { actEveryNTurns: 0 } })).toHaveLength(1);
    expect(check({ 80: { atkMul: 5 } })).toHaveLength(1);
  });
});
