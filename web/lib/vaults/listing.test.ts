import { describe, expect, it } from 'vitest';

import {
  filterVaults,
  fromHyperliquid,
  pathFigures,
  pnlPerValue,
  riskAdjusted,
  sortVaults,
  type HyperliquidVaultStats,
  type ListedVault,
} from './listing';

const vault = (over: Partial<ListedVault>): ListedVault => ({
  source: 'hyperliquid',
  address: '0x0000000000000000000000000000000000000001',
  name: 'Vault',
  leader: '0x0000000000000000000000000000000000000002',
  tags: ['leader'],
  tvl: 100_000,
  month: 0.01,
  apr: 0.12,
  week: null,
  pnlMonth: null,
  pnlAll: null,
  pnlDay: null,
  drawdown: null,
  consistency: null,
  createdAt: 1_700_000_000,
  spark: [],
  ...over,
});

const all = { sources: ['openvaults', 'hyperliquid'] as const, tags: [], query: '', minTvl: 0 };

describe('vault list', () => {
  it('filters by source, tag, name, and minimum TVL for Hyperliquid vaults only', () => {
    const ours = vault({ source: 'openvaults', name: 'Basis', tvl: 50, tags: ['agent'] });
    const hlp = vault({ name: 'Hyperliquidity Provider (HLP)', tags: ['protocol'] });
    const small = vault({ name: 'Tiny', tvl: 900 });
    const list = [ours, hlp, small];

    expect(filterVaults(list, { ...all, sources: ['hyperliquid'] })).toEqual([hlp, small]);
    expect(filterVaults(list, { ...all, tags: ['protocol'] })).toEqual([hlp]);
    expect(filterVaults(list, { ...all, query: 'hlp' })).toEqual([hlp]);
    expect(filterVaults(list, { ...all, minTvl: 10_000 })).toEqual([ours, hlp]);
  });

  it('sorts descending and puts missing values last', () => {
    const a = vault({ name: 'a', apr: 0.5 });
    const b = vault({ name: 'b', apr: null });
    const c = vault({ name: 'c', apr: 1.2 });
    expect(sortVaults([a, b, c], 'apr').map((v) => v.name)).toEqual(['c', 'a', 'b']);
    expect(sortVaults([a, b, c], 'apr', true).map((v) => v.name)).toEqual(['a', 'c', 'b']);
  });

  it('sorts by age with the newest first', () => {
    const young = vault({ name: 'young', createdAt: 2_000 });
    const old = vault({ name: 'old', createdAt: 1_000 });
    expect(sortVaults([old, young], 'age').map((v) => v.name)).toEqual(['young', 'old']);
    expect(sortVaults([young, old], 'age', true).map((v) => v.name)).toEqual(['old', 'young']);
  });

  it('maps Hyperliquid stats, skipping closed vaults and HLP children', () => {
    const entry = (name: string, type: 'normal' | 'parent' | 'child', isClosed = false): HyperliquidVaultStats => ({
      apr: 0.365,
      pnls: [['month', ['0', '10', '25']]],
      summary: {
        name,
        vaultAddress: '0x0000000000000000000000000000000000000003',
        leader: '0x0000000000000000000000000000000000000004',
        tvl: '12345.6',
        isClosed,
        relationship: { type },
        createTimeMillis: 1_700_000_000_000,
      },
    });
    const listed = fromHyperliquid([
      entry('HLP', 'parent'),
      entry('HLP Strategy A', 'child'),
      entry('Closed', 'normal', true),
      entry('Alpha', 'normal'),
    ]);
    expect(listed.map((v) => [v.name, v.tags[0]])).toEqual([
      ['HLP', 'protocol'],
      ['Alpha', 'leader'],
    ]);
    expect(listed[1]).toMatchObject({ tvl: 12345.6, apr: 0.365, createdAt: 1_700_000_000, spark: [0, 10, 25] });
    expect(listed[1].month).toBeCloseTo(0.03);
  });
});

describe('Hyperliquid PnL figures', () => {
  it('reads the last point of each window and derives the 7-day return', () => {
    const [listed] = fromHyperliquid([
      {
        apr: 0.365,
        pnls: [
          ['week', ['0', '50', '100']],
          ['month', ['0', '300']],
          ['allTime', ['0', '5000']],
        ],
        summary: {
          name: 'V',
          vaultAddress: '0x0000000000000000000000000000000000000003',
          leader: '0x0000000000000000000000000000000000000004',
          tvl: '10100',
          isClosed: false,
          relationship: { type: 'normal' },
          createTimeMillis: 1_700_000_000_000,
        },
      },
    ]);
    expect(listed.pnlMonth).toBe(300);
    expect(listed.pnlAll).toBe(5000);
    expect(listed.week).toBeCloseTo(100 / 10_000);
  });
});

describe('path figures', () => {
  it('measures the deepest fall from a peak and the share of rising steps', () => {
    const f = pathFigures([100, 110, 99, 105, 120]);
    expect(f.drawdown).toBeCloseTo(0.1); // 110 → 99
    expect(f.consistency).toBeCloseTo(3 / 4);
  });

  it('has nothing to say about a flat path', () => {
    expect(pathFigures([100, 100, 100])).toEqual({ drawdown: null, consistency: null });
  });

  it('sorts calmest first for drawdown', () => {
    const calm = vault({ name: 'calm', drawdown: 0.02 });
    const wild = vault({ name: 'wild', drawdown: 0.3 });
    expect(sortVaults([wild, calm], 'drawdown').map((v) => v.name)).toEqual(['calm', 'wild']);
  });
});

describe('formula sorts', () => {
  it('divides the 30-day return by the drawdown, flooring the drawdown at 1%', () => {
    expect(riskAdjusted(vault({ month: 0.1, drawdown: 0.05 }))).toBeCloseTo(2);
    expect(riskAdjusted(vault({ month: 0.02, drawdown: 0 }))).toBeCloseTo(2);
    expect(riskAdjusted(vault({ month: -0.05, drawdown: 0.1 }))).toBeCloseTo(-0.5);
    expect(riskAdjusted(vault({ month: 0.1, drawdown: null }))).toBeNull();
    expect(riskAdjusted(vault({ month: null, drawdown: 0.1 }))).toBeNull();
  });

  it('divides the 30-day PnL by the value', () => {
    expect(pnlPerValue(vault({ pnlMonth: 5_000, tvl: 100_000 }))).toBeCloseTo(0.05);
    expect(pnlPerValue(vault({ pnlMonth: 5_000, tvl: 0 }))).toBeNull();
    expect(pnlPerValue(vault({ pnlMonth: null }))).toBeNull();
  });

  it('ranks by them, missing last', () => {
    const steady = vault({ name: 'steady', month: 0.05, drawdown: 0.01 });
    const wild = vault({ name: 'wild', month: 0.2, drawdown: 0.4 });
    const unknown = vault({ name: 'unknown', month: 0.3, drawdown: null });
    expect(sortVaults([wild, unknown, steady], 'riskAdjusted').map((v) => v.name)).toEqual([
      'steady',
      'wild',
      'unknown',
    ]);
    const big = vault({ name: 'big', pnlMonth: 10_000, tvl: 1_000_000 });
    const lean = vault({ name: 'lean', pnlMonth: 5_000, tvl: 50_000 });
    expect(sortVaults([big, lean], 'pnlPerValue').map((v) => v.name)).toEqual(['lean', 'big']);
  });

  it('puts vaults without loaded details last on detail sorts', () => {
    const a = vault({ name: 'a', followers: 12 });
    const b = vault({ name: 'b' });
    const c = vault({ name: 'c', followers: 140 });
    expect(sortVaults([a, b, c], 'followers').map((v) => v.name)).toEqual(['c', 'a', 'b']);
    expect(sortVaults([a, b, c], 'followers', true).map((v) => v.name)).toEqual(['a', 'c', 'b']);
  });

  it('breaks custom-score ties by TVL', () => {
    const small = vault({ name: 'small', score: 50, tvl: 10 });
    const large = vault({ name: 'large', score: 50, tvl: 1_000 });
    const top = vault({ name: 'top', score: 80, tvl: 1 });
    expect(sortVaults([small, large, top], 'custom').map((v) => v.name)).toEqual(['top', 'large', 'small']);
  });
});
