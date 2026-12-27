import { describe, expect, it } from 'vitest';

import {
  curated,
  DEFAULT_FILTER,
  depositorsText,
  exposureCap,
  isLedBy,
  ledBy,
  orderVaults,
  passes,
  pickVaults,
  riskLevel,
  topThisMonth,
  vaultOfTheWeek,
} from './discover';
import type { VaultStats } from './stats';

const vault = (over: Partial<VaultStats>): VaultStats => ({
  address: '0x0000000000000000000000000000000000000001',
  name: 'v',
  leader: '0x0000000000000000000000000000000000000002',
  mode: 'public',
  stopped: false,
  depositsClosed: false,
  tvl: 20_000,
  sharePrice: 1,
  month: 0.02,
  sinceLaunch: 0.05,
  maxDrawdown: 0.04,
  monthDrawdown: 0.04,
  createdAt: 0,
  ageDays: 120,
  leaderStake: 0.1,
  leaderStakeUsd: 100,
  depositors: 3,
  feeBps: 1500,
  lockupSeconds: 0,
  markets: ['BTC-PERP'],
  exposureCapBps: 30_000,
  history: [],
  flowDay: 0,
  ...over,
});

describe('riskLevel', () => {
  it('follows the drawdown steps: under 5% low, under 12% medium, under 25% high, else very high', () => {
    expect(riskLevel({ maxDrawdown: 0.049, ageDays: 10 })).toBe(1);
    expect(riskLevel({ maxDrawdown: 0.05, ageDays: 10 })).toBe(2);
    expect(riskLevel({ maxDrawdown: 0.119, ageDays: 10 })).toBe(2);
    expect(riskLevel({ maxDrawdown: 0.12, ageDays: 10 })).toBe(3);
    expect(riskLevel({ maxDrawdown: 0.25, ageDays: 10 })).toBe(4);
  });

  it('has no level without a record', () => {
    expect(riskLevel({ maxDrawdown: null, ageDays: 10 })).toBe(0);
    expect(riskLevel({ maxDrawdown: 0.1, ageDays: 0 })).toBe(0);
    expect(riskLevel({ maxDrawdown: 0, ageDays: 40 })).toBe(0);
  });
});

describe('exposureCap', () => {
  it('reads the cap of a Public vault, 50x as no cap, and API vaults as off-chain', () => {
    expect(exposureCap({ mode: 'public', exposureCapBps: 30_000 })).toBe(3);
    expect(exposureCap({ mode: 'public', exposureCapBps: 500_000 })).toBe('none');
    expect(exposureCap({ mode: 'api', exposureCapBps: 30_000 })).toBe('offchain');
    expect(exposureCap({ mode: 'hyperliquid', exposureCapBps: null })).toBeNull();
  });
});

describe('vaultOfTheWeek', () => {
  it('picks the best 30-day return per point of 30-day drawdown among vaults of 90+ days', () => {
    const steady = vault({ name: 'steady', month: 0.03, monthDrawdown: 0.02 }); // 1.5
    const wild = vault({ name: 'wild', month: 0.2, monthDrawdown: 0.3 }); // 0.67
    const young = vault({ name: 'young', month: 0.1, monthDrawdown: 0.01, ageDays: 89 });
    expect(vaultOfTheWeek([wild, steady, young])?.name).toBe('steady');
  });

  it('ranks on the 30-day drawdown, not the whole record', () => {
    const recovered = vault({ name: 'recovered', month: 0.05, monthDrawdown: 0.01, maxDrawdown: 0.6 }); // 5.0
    const calm = vault({ name: 'calm', month: 0.05, monthDrawdown: 0.02, maxDrawdown: 0.02 }); // 2.5
    expect(vaultOfTheWeek([calm, recovered])?.name).toBe('recovered');
  });

  it('floors the drawdown at 1% and skips losing, stopped, small and unmeasured vaults', () => {
    const calm = vault({ name: 'calm', month: 0.01, monthDrawdown: 0 }); // 1.0, not infinite
    const good = vault({ name: 'good', month: 0.04, monthDrawdown: 0.03 }); // 1.33
    expect(vaultOfTheWeek([calm, good])?.name).toBe('good');
    expect(
      vaultOfTheWeek([
        vault({ month: -0.01 }),
        vault({ stopped: true }),
        vault({ month: 0.5, tvl: 5_000 }),
        vault({ month: 0.5, monthDrawdown: null }),
      ]),
    ).toBeNull();
  });
});

describe('Hyperliquid vaults rank too', () => {
  it('scores a Hyperliquid vault on its 30-day drawdown next to ours', () => {
    const hl = vault({ name: 'hl', mode: 'hyperliquid', month: 0.06, monthDrawdown: 0.02 }); // 3.0
    const ours = vault({ name: 'ours', month: 0.04, monthDrawdown: 0.5 });
    expect(vaultOfTheWeek([ours, hl])?.name).toBe('hl');
    expect(topThisMonth([ours, hl]).map((v) => v.name)).toEqual(['hl', 'ours']);
  });
});

describe('ranked lists', () => {
  it('top this month needs a month of record', () => {
    const list = topThisMonth([vault({ name: 'a', month: 0.1, ageDays: 20 }), vault({ name: 'b', month: 0.05 })]);
    expect(list.map((v) => v.name)).toEqual(['b']);
  });

  it('steadiest: 60+ days, not losing this month, smallest drawdown first', () => {
    const list = curated(
      [
        vault({ name: 'a', maxDrawdown: 0.08 }),
        vault({ name: 'b', maxDrawdown: 0.02 }),
        vault({ name: 'c', maxDrawdown: 0.01, month: -0.01 }),
        vault({ name: 'd', maxDrawdown: 0.01, ageDays: 59 }),
      ],
      'steady',
    );
    expect(list.map((v) => v.name)).toEqual(['b', 'a']);
  });

  it('new: under 100 days, newest first', () => {
    const list = curated([vault({ name: 'a', ageDays: 50 }), vault({ name: 'b', ageDays: 5 }), vault({})], 'fresh');
    expect(list.map((v) => v.name)).toEqual(['b', 'a']);
  });
});

describe('filters', () => {
  it('lets every vault through at the defaults but stopped ones', () => {
    expect(passes(vault({ maxDrawdown: 0.9 }), DEFAULT_FILTER)).toBe(true);
    expect(passes(vault({ stopped: true }), DEFAULT_FILTER)).toBe(false);
  });

  it('drops vaults past the drawdown, under the stake or short of the record asked for', () => {
    expect(passes(vault({ maxDrawdown: 0.11 }), { ...DEFAULT_FILTER, maxDrawdownPct: 10 })).toBe(false);
    expect(passes(vault({ maxDrawdown: null }), { ...DEFAULT_FILTER, maxDrawdownPct: 10 })).toBe(false);
    expect(passes(vault({ leaderStake: 0.04 }), { ...DEFAULT_FILTER, minStakePct: 5 })).toBe(false);
    expect(passes(vault({ ageDays: 59 }), { ...DEFAULT_FILTER, minAgeDays: 60 })).toBe(false);
    expect(passes(vault({ mode: 'api' }), { ...DEFAULT_FILTER, api: false })).toBe(false);
  });

  it('orders by the figure asked for, vaults without it last', () => {
    const list = orderVaults(
      [vault({ name: 'a', maxDrawdown: 0.1 }), vault({ name: 'b', maxDrawdown: null }), vault({ name: 'c' })],
      'drawdown',
    );
    expect(list.map((v) => v.name)).toEqual(['c', 'a', 'b']);
  });
});

describe('vault picks', () => {
  const LEADER = '0x0000000000000000000000000000000000000002';
  const a = vault({ address: '0x00000000000000000000000000000000000000Aa' });
  const b = vault({
    address: '0x00000000000000000000000000000000000000bb',
    leader: '0x00000000000000000000000000000000000000cc',
  });
  const hl = vault({ address: '0x00000000000000000000000000000000000000dd', mode: 'hyperliquid' });

  it('finds the vaults a wallet leads, never a Hyperliquid one', () => {
    expect(ledBy([a, b, hl], LEADER.toUpperCase().replace('0X', '0x'))).toEqual([a]);
    expect(ledBy([a, b, hl], undefined)).toEqual([]);
    expect(isLedBy(hl, LEADER)).toBe(false);
  });

  it('picks saved vaults in the saved order and skips unknown ones', () => {
    expect(
      pickVaults(
        [a, b],
        ['0x00000000000000000000000000000000000000bb', '0xdead', '0x00000000000000000000000000000000000000aa'],
      ),
    ).toEqual([b, a]);
  });

  it('marks a capped depositor count', () => {
    expect(depositorsText({ depositors: 100, depositorsCapped: true })).toBe('100+');
    expect(depositorsText({ depositors: 4 })).toBe('4');
    expect(depositorsText({ depositors: null })).toBe('—');
  });
});
