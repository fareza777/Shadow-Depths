import { describe, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { makeScene } from './playthrough.js';
const run = process.env.SIM_REPORT ? describe : describe.skip;
run('layout fingerprints', () => {
  it('hashes every floor', () => {
    const out = {};
    for (const seed of [12345, 987654321]) {
      const { scene } = makeScene(seed);
      const hashes = [];
      for (let i = 0; i < scene.dungeon.totalFloors; i++) {
        const { floor, spawns } = scene.dungeon.getOrGenerate(i);
        let h = 2166136261;
        const mix = (v) => { h = Math.imul(h ^ v, 16777619) >>> 0; };
        for (const row of floor.tiles) for (const t of row) mix(String(t.type).charCodeAt(0) + (t.interact ? 7 : 0) + (t.hazard ? 13 : 0));
        for (const e of spawns.enemies) { mix(e.x); mix(e.y); for (const c of e.defId) mix(c.charCodeAt(0)); }
        for (const it of spawns.items) { mix(it.x); mix(it.y); }
        hashes.push(h);
      }
      out[seed] = hashes;
    }
    writeFileSync(process.env.SIM_OUT, JSON.stringify(out));
  }, 600000);
});
