import { describe, expect, it } from 'vitest';

import { historyFromPortfolio } from './portfolio';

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
