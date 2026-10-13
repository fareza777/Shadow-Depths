import { describe, it } from 'vitest';
import { playFloor } from './playthrough.js';
const run = process.env.SIM_REPORT ? describe : describe.skip;
run('boss floor damage sources', () => {
  it('runs', () => {
    for (const f of (process.env.SIM_FLOORS || '60,70,80,90,100').split(',').map(Number)) {
      const tot = {}; let deaths = 0, turns = 0; let pl;
      const N = Number(process.env.SIM_SEEDS || 12);
      for (let s = 1; s <= N; s++) {
        const r = playFloor({ seed: 5000 * s + f, floorIndex: f - 1 });
        pl = r.player; if (r.died) deaths++; turns += r.turns;
        for (const [k, v] of Object.entries(r.damageBy)) tot[k] = (tot[k] || 0) + v;
      }
      const top = Object.entries(tot).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${k}:${Math.round(v / N)}`).join(' ');
      console.log(`F${f} deaths=${deaths}/${N} avgTurns=${Math.round(turns / N)} player=${JSON.stringify(pl)} dmg/run: ${top}`);
    }
  }, 900000);
});
