import { describe, expect, it } from 'vitest';
import type { Address } from 'viem';

import type { Trade } from '@/lib/indexer/model';

import { tradeRow } from './indexer/sources';
import type { TradeRow } from './model';
import { capPerVault, mergeTrades, uniqueById } from './trades';

const VAULT = '0x1000000000000000000000000000000000000001' as Address;
const t = (ms: number) => ({ ms, iso: new Date(ms).toISOString() });
const trade = (over: Partial<Trade> = {}): Trade => ({
  id: `${VAULT}:1`,
  vault: VAULT,
  vaultName: 'Fixture vault',
  vaultKind: 'api',
  time: t(1_798_400_000_000),
  lastTime: t(1_798_400_010_000),
  updated: t(1_798_400_020_000),
  coin: 'BTC',
  dex: null,
  side: 'A',
  dir: 'Close Long',
  class: 'close',
  sz: 2.85,
  notionalUsd: 245_310,
  avgPx: 86_074.7,
  fills: 7,
  closedPnl: 3210.4,
  feeUsd: 110.4,
  tvlUsd: 7_912_000,
  fraction: 0.031,
  large: true,
  liquidation: null,
  twap: false,
  hash: '0x' + 'ab'.repeat(32),
  partial: false,
  source: 'files',
  ...over,
});

describe('tradeRow', () => {
  it('maps the indexer trade to the domain row: seconds for the fill times, ms for the watermark', () => {
    const row = tradeRow(trade());
    expect(row.time).toBe(1_798_400_000);
    expect(row.lastTime).toBe(1_798_400_010);
    expect(row.updatedMs).toBe(1_798_400_020_000);
    expect(row.vault).toBe(VAULT);
    expect(row.class).toBe('close');
    expect(row.closedPnl).toBe(3210.4);
    expect(row.fraction).toBe(0.031);
    expect(row.large).toBe(true);
  });
});

describe('capPerVault', () => {
  it('keeps the first n rows of each vault in the list order', () => {
    const other = '0x1000000000000000000000000000000000000002' as Address;
    const rows = [
      tradeRow(trade({ id: `${VAULT}:5`, time: t(5_000_000) })),
      tradeRow(trade({ id: `${other}:4`, vault: other, time: t(4_000_000) })),
      tradeRow(trade({ id: `${VAULT}:3`, time: t(3_000_000) })),
      tradeRow(trade({ id: `${VAULT}:2`, time: t(2_000_000) })),
    ];
    expect(capPerVault(rows, 2).map((r) => r.id)).toEqual([`${VAULT}:5`, `${other}:4`, `${VAULT}:3`]);
  });
});

describe('mergeTrades', () => {
  const rows: TradeRow[] = [
    tradeRow(trade({ id: `${VAULT}:3`, time: t(3_000_000) })),
    tradeRow(trade({ id: `${VAULT}:1`, time: t(1_000_000) })),
  ];

  it('inserts a new row at its place by time and replaces a grown row by id', () => {
    const grown = tradeRow(
      trade({ id: `${VAULT}:1`, time: t(1_000_000), updated: t(1_798_400_030_000), fills: 9, partial: false }),
    );
    const fresh = tradeRow(trade({ id: `${VAULT}:2`, time: t(2_000_000) }));
    const out = mergeTrades(rows, [grown, fresh]);
    expect(out.map((r) => r.id)).toEqual([`${VAULT}:3`, `${VAULT}:2`, `${VAULT}:1`]);
    expect(out[2].fills).toBe(9);
  });

  it('ignores an older copy of a row it already has, and leaves the list as is without changes', () => {
    const stale = tradeRow(trade({ id: `${VAULT}:1`, time: t(1_000_000), updated: t(1), fills: 1 }));
    const out = mergeTrades(rows, [stale]);
    expect(out).toEqual(rows);
    expect(mergeTrades(rows, [])).toEqual(rows);
  });
});

describe('uniqueById', () => {
  it('lists a trade merged live into page one and read again on page two once', () => {
    const a = tradeRow(trade({ id: `${VAULT}:1` }));
    const b = tradeRow(trade({ id: `${VAULT}:2` }));
    const pages = [a, b, a];
    expect(uniqueById(pages).map((r) => r.id)).toEqual([a.id, b.id]);
  });
});
