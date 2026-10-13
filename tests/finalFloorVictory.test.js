import { describe, it, expect, vi } from 'vitest';
import { makeScene, warpTo } from './sim/playthrough.js';
import { TILE } from '../src/config/constants.js';

const FINAL = 99;

function finalArena(seed = 77) {
  const { scene, bus } = makeScene(seed);
  scene._enterImpl();
  warpTo(scene, FINAL);
  return { scene, bus };
}

function killFinalBoss(scene) {
  const boss = scene.floor.enemies().find((e) => e.defId === scene.floor.finalBossId);
  expect(boss).toBeTruthy();
  boss.stats.hp = 0;
  boss.isDead = true;
  scene.combat._handleDeath(boss, scene.player, { floor: scene.floor });
}

function walkTo(scene, pos) {
  scene.floor.moveEntity(scene.player, pos.x, pos.y);
  scene.player.x = pos.x;
  scene.player.y = pos.y;
}

describe('floor 100 can actually be won', () => {
  it('is the boss arena, sealed until the boss falls', () => {
    const { scene } = finalArena();
    expect(scene.floor.definition.isFinalFloor).toBe(true);
    expect(scene.floor.finalBossId).toBeTruthy();
    expect(scene.floor.stairsDown).toBeFalsy();
  });

  it('opens a way out the moment the final boss dies', () => {
    // The arena is generated with no stairs, and victory only fires when the
    // player descends from the last floor — so before this fix, killing the
    // final boss left the player in an empty room with no way to finish.
    const { scene } = finalArena();
    killFinalBoss(scene);
    const exit = scene.floor.stairsDown;
    expect(exit).toBeTruthy();
    expect(scene.floor.tileAt(exit.x, exit.y).type).toBe(TILE.STAIRS_DOWN);
  });

  it('ends the run in victory when the player takes that exit', () => {
    const { scene } = finalArena();
    killFinalBoss(scene);
    const endRun = vi.spyOn(scene, '_endRun').mockImplementation(() => {});
    walkTo(scene, scene.floor.stairsDown);
    scene._playerDescend();
    expect(endRun).toHaveBeenCalledWith(true);
  });

  it('does not open early while the boss is still alive', () => {
    const { scene } = finalArena();
    scene._ensureFinalExit();
    expect(scene.floor.stairsDown).toBeFalsy();
  });

  it('reopens after a real save/load, when the arena is rebuilt sealed', () => {
    // A reload regenerates the arena from its seed — sealed again — while the
    // saved enemy list no longer contains the boss. Without this the player
    // who killed the boss and quit would be locked out of their own win.
    const { scene } = finalArena(91);
    killFinalBoss(scene);
    let saved = null;
    scene.save = { saveRun: (snap) => { saved = JSON.parse(JSON.stringify(snap)); } };
    scene.runPersistence.flushRunSave();
    expect(saved?.floorIndex).toBe(FINAL);

    const { scene: reloaded } = makeScene(saved.seed);
    reloaded.resumeSnapshot = saved;
    reloaded._enterImpl();
    expect(reloaded.dungeon.currentIndex).toBe(FINAL);
    expect(reloaded.floor.enemies().some((e) => e.defId === reloaded.floor.finalBossId)).toBe(false);

    const exit = reloaded.floor.stairsDown;
    expect(exit).toBeTruthy();
    expect(reloaded.floor.tileAt(exit.x, exit.y).type).toBe(TILE.STAIRS_DOWN);

    const endRun = vi.spyOn(reloaded, '_endRun').mockImplementation(() => {});
    walkTo(reloaded, exit);
    reloaded._playerDescend();
    expect(endRun).toHaveBeenCalledWith(true);
  });

  it('leaves ordinary boss floors exactly as they were', () => {
    // Floors 10, 20, … are generated with stairs already; only the last floor
    // is an arena.
    const { scene } = makeScene(5);
    scene._enterImpl();
    warpTo(scene, 49);
    expect(scene.floor.definition.isFinalFloor).toBeFalsy();
    expect(scene.floor.stairsDown).toBeTruthy();
  });
});
