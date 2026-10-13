/**
 * Full 1–100 playthrough report. Opt-in (slow): SIM_REPORT=1 npx vitest run tests/sim
 */
import { describe, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { playFloor } from './playthrough.js';

const SEEDS = Number(process.env.SIM_SEEDS || 4);
const run = process.env.SIM_REPORT ? describe : describe.skip;

run('playthrough report 1–100', () => {
  it('plays every floor', () => {
    const rows = [];
    const from = Number(process.env.SIM_FROM || 1) - 1, to = Number(process.env.SIM_TO || 100);
    for (let f = from; f < to; f++) {
      for (let s = 1; s <= SEEDS; s++) rows.push(playFloor({ seed: 1000 * s + f, floorIndex: f }));
    }
    writeFileSync(process.env.SIM_OUT || 'sim-report.json', JSON.stringify(rows, null, 1));
  }, 1_800_000);
});
