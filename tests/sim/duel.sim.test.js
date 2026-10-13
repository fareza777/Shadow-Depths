import { describe, it } from 'vitest';
import { playFloor } from './playthrough.js';
const run = process.env.SIM_REPORT ? describe : describe.skip;
// Boss duels: every other enemy removed, so only the boss's own tuning shows.
run('boss duels', () => {
  it('runs', () => {
    const floors = (process.env.SIM_FLOORS || '10,20,30,40,50,60,70,80,90,100').split(',').map(Number);
    const N = Number(process.env.SIM_SEEDS || 20);
    for (const f of floors) {
      let win = 0, die = 0, hp = 0, turns = 0;
      for (let s = 1; s <= N; s++) {
        const r = playFloor({ seed: 7000 * s + f, floorIndex: f - 1, bossOnly: true, maxTurns: 400 });
        if (r.error) console.log('ERR', r.error);
        if (r.died) die++; else if (r.bossWon) win++;
        hp += r.hpLeftPct || 0; turns += r.turns;
      }
      console.log(`F${f} win=${win}/${N} died=${die}/${N} avgHpLeft=${(100 * hp / N).toFixed(0)}% avgTurns=${Math.round(turns / N)}`);
    }
  }, 900000);
});
