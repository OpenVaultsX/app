import { describe, expect, it } from 'vitest';

import { historyFromPortfolio, stepReturn } from './portfolio.ts';

const DAY = 86_400_000;

describe('historyFromPortfolio', () => {
  it('stitches finer periods onto the all-time PnL and ignores deposits in the index', () => {
    const history = historyFromPortfolio({
      allTime: {
        accountValueHistory: [
          [0, '1000'],
          [10 * DAY, '1100'],
          [20 * DAY, '2100'], // +1000 deposit, +0 pnl
        ],
        pnlHistory: [
          [0, '0'],
          [10 * DAY, '100'],
          [20 * DAY, '100'],
        ],
      },
      month: {
        accountValueHistory: [
          [20 * DAY, '2100'],
          [25 * DAY, '2310'],
        ],
        pnlHistory: [
          [20 * DAY, '0'],
          [25 * DAY, '210'],
        ],
      },
    });

    expect(history.map((p) => p.earned)).toEqual([0, 100, 100, 310]);
    // +10%, then flat through the deposit, then +10% on 2100.
    expect(history.at(-1)!.sharePrice).toBeCloseTo(1.1 * 1.1);
    expect(history[2].sharePrice).toBeCloseTo(1.1);
  });
});

describe('stepReturn', () => {
  it('divides by the value before when no money moved', () => {
    expect(stepReturn(1000, 1100, 100)).toBeCloseTo(0.1);
  });

  it('counts a deposit inside the step in the base, so a loss cannot pass −100%', () => {
    // alpha-032, week to 2026-08-26: $147,025 before, $137,221 after, −$163,804 PnL, so about $154,000 came in.
    const r = stepReturn(147_025.0, 137_221.0, -163_804.0)!;
    expect(r).toBeGreaterThan(-1);
    expect(r).toBeCloseTo(-163_804 / 301_025, 6);
  });

  it('starts from the first deposit when the account was empty', () => {
    expect(stepReturn(0, 147_195.09, 4_690.48)).toBeCloseTo(4_690.48 / 142_504.61, 8);
    expect(stepReturn(0, 0, 0)).toBeNull();
  });

  it('keeps the base at the value before when money left', () => {
    expect(stepReturn(1000, 400, -100)).toBeCloseTo(-0.1);
  });
});
