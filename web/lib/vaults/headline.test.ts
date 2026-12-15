import { describe, expect, it } from 'vitest';

import { headline } from './headline';
import type { ListedVault } from './listing';

const vault: ListedVault = {
  source: 'hyperliquid',
  address: '0x0000000000000000000000000000000000000001',
  name: 'V',
  leader: '0x0000000000000000000000000000000000000002',
  tags: [],
  tvl: 1_234_567,
  month: 0.0512,
  apr: 0.6,
  week: -0.012,
  pnlMonth: 12_345,
  pnlAll: -500,
  pnlDay: 42.5,
  drawdown: 0.032,
  consistency: 0.78,
  createdAt: 1_000_000,
  spark: [],
};

describe('card headline', () => {
  it('leads with the sorted figure, formatted for it', () => {
    expect(headline(vault, 'pnlDay', 0)).toEqual({ key: 'pnlDay', text: '+$42.50', tone: 'up' });
    expect(headline(vault, 'pnlMonth', 0).text).toBe('+$12.3K');
    expect(headline(vault, 'pnlAll', 0)).toMatchObject({ text: '−$500.00', tone: 'down' });
    expect(headline(vault, 'week', 0)).toMatchObject({ text: '−1.20%', tone: 'down' });
    expect(headline(vault, 'drawdown', 0).text).toBe('−3.20%');
    expect(headline(vault, 'consistency', 0).text).toBe('78%');
    expect(headline(vault, 'tvl', 0).text).toBe('$1.2M');
    expect(headline(vault, 'age', 1_000_000 + 3 * 86_400).text).toBe('3');
  });

  it('formats the derived and loaded figures', () => {
    // 0.0512 / 0.032
    expect(headline(vault, 'riskAdjusted', 0)).toEqual({ key: 'riskAdjusted', text: '×1.6', tone: 'up' });
    expect(headline({ ...vault, month: -0.05, drawdown: 0.1 }, 'riskAdjusted', 0)).toMatchObject({
      text: '−×0.5',
      tone: 'down',
    });
    expect(headline(vault, 'pnlPerValue', 0)).toMatchObject({ text: '+1.00%', tone: 'up' });
    expect(headline({ ...vault, followers: 42 }, 'followers', 0).text).toBe('42');
    expect(headline({ ...vault, followers: 100, followersCapped: true }, 'followers', 0).text).toBe('100+');
    expect(headline({ ...vault, leaderShare: 0.123 }, 'leaderShare', 0).text).toBe('12%');
    expect(headline({ ...vault, leaderShare: 0.034 }, 'leaderShare', 0).text).toBe('3.4%');
    expect(headline({ ...vault, score: 73.6 }, 'custom', 0)).toEqual({ key: 'custom', text: '74', tone: null });
    expect(headline(vault, 'followers', 0).text).toBe('—');
  });

  it('shows a dash when the figure is missing', () => {
    expect(headline({ ...vault, drawdown: null }, 'drawdown', 0)).toEqual({ key: 'drawdown', text: '—', tone: null });
  });
});
