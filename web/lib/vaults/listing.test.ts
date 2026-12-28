import { describe, expect, it } from 'vitest';

import { fromHyperliquid, type HyperliquidVaultStats } from './listing';

describe('vault list', () => {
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
    expect(listed[1]).toMatchObject({ tvl: 12345.6, createdAt: 1_700_000_000, pnlMonth: 25 });
  });
  it('skips protocol vaults other than HLP: they refuse deposits', () => {
    const protocol = (name: string, vaultAddress: `0x${string}`): HyperliquidVaultStats => ({
      apr: 0,
      pnls: [],
      summary: {
        name,
        vaultAddress,
        leader: '0xcccccccccccccccccccccccccccccccccccccccc',
        tvl: '1000',
        isClosed: false,
        relationship: { type: 'normal' },
        createTimeMillis: 1_700_000_000_000,
      },
    });
    const listed = fromHyperliquid([
      protocol('Hyperliquidity Provider (HLP)', '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303'),
      protocol('Liquidator', '0x63c621a33714ec48660e32f2374895c8026a3a00'),
    ]);
    expect(listed.map((v) => v.name)).toEqual(['Hyperliquidity Provider (HLP)']);
  });
});

describe('Hyperliquid PnL figures', () => {
  it('reads the last point of each window', () => {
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
    expect(listed.pnlDay).toBeNull();
  });
});
