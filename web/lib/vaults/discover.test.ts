import { describe, expect, it } from 'vitest';

import {
  discoverable,
  curated,
  DEFAULT_FILTER,
  depositorsText,
  exposureCap,
  hasPeriod,
  heroSeries,
  isDiscoverFilter,
  isLedBy,
  kindCounts,
  ledBy,
  orderVaults,
  passes,
  periodReturn,
  pickVaults,
  riskLevel,
  sortTable,
  topThisMonth,
  vaultOfTheWeek,
} from './discover';
import { DAY, type VaultStats } from './stats';

const vault = (over: Partial<VaultStats>): VaultStats => ({
  address: '0x0000000000000000000000000000000000000001',
  name: 'v',
  leader: '0x0000000000000000000000000000000000000002',
  mode: 'public',
  stopped: false,
  depositsClosed: false,
  depositState: 'open',
  depositReason: null,
  tvl: 20_000,
  sharePrice: 1,
  day: 0.001,
  week: 0.01,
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

describe('discoverable', () => {
  it('drops Hyperliquid vaults that refuse deposits and keeps ours whatever their state', () => {
    const list = discoverable([
      vault({ address: '0x01', mode: 'hyperliquid', depositState: 'refused' }),
      vault({ address: '0x02', mode: 'hyperliquid', depositState: 'closed' }),
      vault({ address: '0x03', mode: 'hyperliquid', depositState: 'unknown' }),
      vault({ address: '0x04', mode: 'hyperliquid', depositState: 'open' }),
      vault({ address: '0x05', mode: 'public', depositState: 'closed', stopped: true }),
      vault({ address: '0x06', mode: 'api', depositState: 'refused' }),
    ]);
    expect(list.map((v) => v.address)).toEqual(['0x03', '0x04', '0x05', '0x06']);
  });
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
    const steady = vault({ name: 'steady', month: 0.06, monthDrawdown: 0.02 }); // 0.06 / max(0.02, 0.05) = 1.2
    const wild = vault({ name: 'wild', month: 0.2, monthDrawdown: 0.3 }); // 0.67
    const young = vault({ name: 'young', month: 0.3, monthDrawdown: 0.01, ageDays: 89 });
    expect(vaultOfTheWeek([wild, steady, young])?.name).toBe('steady');
  });

  it('ranks on the 30-day drawdown, not the whole record', () => {
    const recovered = vault({ name: 'recovered', month: 0.05, monthDrawdown: 0.06, maxDrawdown: 0.6 }); // 0.83
    const calm = vault({ name: 'calm', month: 0.05, monthDrawdown: 0.08, maxDrawdown: 0.02 }); // 0.63
    expect(vaultOfTheWeek([calm, recovered])?.name).toBe('recovered');
  });

  it('floors the drawdown at 5% and skips losing, stopped, small, protocol and unmeasured vaults', () => {
    const calm = vault({ name: 'calm', month: 0.03, monthDrawdown: 0 }); // 0.03 / 0.05 = 0.6, not infinite
    const good = vault({ name: 'good', month: 0.04, monthDrawdown: 0.03 }); // 0.04 / 0.05 = 0.8
    expect(vaultOfTheWeek([calm, good])?.name).toBe('good');
    // HLP (a 'parent') and its strategies are Hyperliquid's own, not a leader's: never the vault of the week.
    const hlp = vault({ name: 'hlp', mode: 'hyperliquid', relationship: 'parent', month: 0.5, monthDrawdown: 0.01 });
    expect(vaultOfTheWeek([hlp, good])?.name).toBe('good');
    expect(topThisMonth([hlp, good]).map((v) => v.name)).toEqual(['hlp', 'good']);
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

  it('steadiest: lowest 30-day drawdown among vaults with a positive month', () => {
    const list = curated(
      [
        vault({ name: 'a', monthDrawdown: 0.08 }),
        vault({ name: 'b', monthDrawdown: 0.02 }),
        vault({ name: 'c', monthDrawdown: 0.01, month: -0.01 }),
        vault({ name: 'd', monthDrawdown: 0.01, month: 0 }),
        vault({ name: 'e', monthDrawdown: 0.01, ageDays: 20 }),
      ],
      'steady',
    );
    expect(list.map((v) => v.name)).toEqual(['b', 'a']);
  });

  it('new: youngest first, with 7+ days of record and $10K+ in the vault', () => {
    const list = curated(
      [
        vault({ name: 'a', ageDays: 50 }),
        vault({ name: 'b', ageDays: 8 }),
        vault({ name: 'c', ageDays: 5 }),
        vault({ name: 'd', ageDays: 9, tvl: 500 }),
        vault({ name: 'v', ageDays: 120 }),
      ],
      'fresh',
    );
    expect(list.map((v) => v.name)).toEqual(['b', 'a', 'v']);
  });

  it('the Choose a leader tabs each have their own order: switching tabs re-ranks at once', () => {
    const list = [
      vault({ name: 'a', address: '0x01', month: 0.2, leaderStake: 0.1 }),
      vault({ name: 'b', address: '0x02', month: 0.1, leaderStake: 0.5 }),
    ];
    expect(curated(list, 'top').map((v) => v.name)).toEqual(['a', 'b']);
    expect(curated(list, 'skin').map((v) => v.name)).toEqual(['b', 'a']);
  });
});

describe('filters', () => {
  it('lets every vault through at the defaults but stopped ones', () => {
    expect(passes(vault({ maxDrawdown: 0.9 }), DEFAULT_FILTER)).toBe(true);
    expect(passes(vault({ mode: 'api' }), DEFAULT_FILTER)).toBe(true);
    expect(passes(vault({ mode: 'hyperliquid' }), DEFAULT_FILTER)).toBe(true);
    expect(passes(vault({ stopped: true }), DEFAULT_FILTER)).toBe(false);
    expect(passes(vault({ stopped: true }), { ...DEFAULT_FILTER, stopped: true })).toBe(true);
  });

  it('keeps one kind of vault when a kind chip is on', () => {
    const api = vault({ mode: 'api' });
    const hl = vault({ mode: 'hyperliquid' });
    const pub = vault({ mode: 'public' });
    expect([pub, api, hl].filter((v) => passes(v, { ...DEFAULT_FILTER, kind: 'public' }))).toEqual([pub]);
    expect([pub, api, hl].filter((v) => passes(v, { ...DEFAULT_FILTER, kind: 'api' }))).toEqual([api]);
    expect([pub, api, hl].filter((v) => passes(v, { ...DEFAULT_FILTER, kind: 'hyperliquid' }))).toEqual([hl]);
  });

  it('counts the vaults each kind chip would list, with the other filters applied', () => {
    const list = [
      vault({ mode: 'public' }),
      vault({ mode: 'api' }),
      vault({ mode: 'api', maxDrawdown: 0.3 }),
      vault({ mode: 'hyperliquid' }),
      vault({ mode: 'hyperliquid', stopped: true }),
    ];
    expect(kindCounts(list, DEFAULT_FILTER)).toEqual({ all: 4, public: 1, api: 2, hyperliquid: 1 });
    // The kind chip itself does not narrow the counts; the drawdown slider does.
    expect(kindCounts(list, { ...DEFAULT_FILTER, kind: 'public', maxDrawdownPct: 10 })).toEqual({
      all: 3,
      public: 1,
      api: 1,
      hyperliquid: 1,
    });
  });

  it('drops vaults past the drawdown, under the stake or short of the record asked for', () => {
    expect(passes(vault({ maxDrawdown: 0.11 }), { ...DEFAULT_FILTER, maxDrawdownPct: 10 })).toBe(false);
    expect(passes(vault({ maxDrawdown: null }), { ...DEFAULT_FILTER, maxDrawdownPct: 10 })).toBe(false);
    expect(passes(vault({ leaderStake: 0.04 }), { ...DEFAULT_FILTER, minStakePct: 5 })).toBe(false);
    expect(passes(vault({ ageDays: 59 }), { ...DEFAULT_FILTER, minAgeDays: 60 })).toBe(false);
  });

  it('accepts only a stored filter of this shape', () => {
    expect(isDiscoverFilter(DEFAULT_FILTER)).toBe(true);
    expect(isDiscoverFilter({ ...DEFAULT_FILTER, period: 'week', order: 'fall', kind: 'api' })).toBe(true);
    // The previous shape (on/off toggles per kind) and out-of-range sliders fall back to the defaults.
    expect(isDiscoverFilter({ ...DEFAULT_FILTER, kind: undefined, api: true, hyperliquid: true })).toBe(false);
    expect(isDiscoverFilter({ ...DEFAULT_FILTER, order: 'month' })).toBe(false);
    expect(isDiscoverFilter({ ...DEFAULT_FILTER, maxDrawdownPct: 41 })).toBe(false);
    expect(isDiscoverFilter({ ...DEFAULT_FILTER, minAgeDays: 61 })).toBe(false);
    expect(isDiscoverFilter(null)).toBe(false);
    expect(isDiscoverFilter('cards')).toBe(false);
  });
});

describe('orderVaults', () => {
  it('orders by the return over the chosen period, vaults without it last, ties to the larger vault', () => {
    const a = vault({ name: 'a', day: 0.01, week: -0.02, month: 0.1, sinceLaunch: 0.5 });
    const b = vault({ name: 'b', day: 0.02, week: 0.03, month: 0.05, sinceLaunch: 0.2, tvl: 30_000 });
    const c = vault({ name: 'c', day: null, week: null, month: null, sinceLaunch: null });
    const d = vault({ name: 'd', day: 0.02, week: 0.03, month: 0.05, sinceLaunch: 0.2, tvl: 25_000 });
    const names = (list: VaultStats[]) => list.map((v) => v.name);
    expect(names(orderVaults([a, b, c, d], 'return', 'day'))).toEqual(['b', 'd', 'a', 'c']);
    expect(names(orderVaults([a, b, c, d], 'return', 'week'))).toEqual(['b', 'd', 'a', 'c']);
    expect(names(orderVaults([a, b, c, d], 'return', 'month'))).toEqual(['a', 'b', 'd', 'c']);
    expect(names(orderVaults([a, b, c, d], 'return', 'all'))).toEqual(['a', 'b', 'd', 'c']);
  });

  it('puts the biggest fall over the period first, still with unmeasured vaults last', () => {
    const a = vault({ name: 'a', week: -0.2 });
    const b = vault({ name: 'b', week: 0.05 });
    const c = vault({ name: 'c', week: null });
    const d = vault({ name: 'd', week: -0.01 });
    expect(orderVaults([b, c, a, d], 'fall', 'week').map((v) => v.name)).toEqual(['a', 'd', 'b', 'c']);
  });

  it('does not rank a stopped vault on a period return', () => {
    const live = vault({ name: 'live', month: -0.5 });
    const stopped = vault({ name: 'stopped', month: 0.9, stopped: true });
    expect(orderVaults([stopped, live], 'return', 'month').map((v) => v.name)).toEqual(['live', 'stopped']);
  });

  it('orders by size, stake, drawdown, record and newest', () => {
    const list = [
      vault({ name: 'a', tvl: 10_000, leaderStake: 0.3, maxDrawdown: 0.1, ageDays: 10 }),
      vault({ name: 'b', tvl: 50_000, leaderStake: null, maxDrawdown: null, ageDays: 300 }),
      vault({ name: 'c', tvl: 20_000, leaderStake: 0.05, maxDrawdown: 0.02, ageDays: null }),
    ];
    const names = (order: Parameters<typeof orderVaults>[1]) => orderVaults(list, order, 'month').map((v) => v.name);
    expect(names('tvl')).toEqual(['b', 'c', 'a']);
    expect(names('stake')).toEqual(['a', 'c', 'b']);
    expect(names('drawdown')).toEqual(['c', 'a', 'b']);
    expect(names('age')).toEqual(['b', 'a', 'c']);
    expect(names('newest')).toEqual(['a', 'b', 'c']);
  });
});

describe('sortTable', () => {
  it('sorts the return column over the period, both ways, unmeasured last', () => {
    const a = vault({ name: 'a', day: 0.03 });
    const b = vault({ name: 'b', day: -0.01 });
    const c = vault({ name: 'c', day: null });
    expect(sortTable([c, b, a], 'return', false, 'day').map((v) => v.name)).toEqual(['a', 'b', 'c']);
    expect(sortTable([c, b, a], 'return', true, 'day').map((v) => v.name)).toEqual(['b', 'a', 'c']);
    expect(sortTable([a, b], 'tvl', true, 'day').map((v) => v.name)).toEqual(['a', 'b']);
  });
});

describe('period figures', () => {
  it('reads each period from its VaultStats field', () => {
    const v = vault({ day: 0.001, week: 0.01, month: 0.02, sinceLaunch: 0.05 });
    expect(periodReturn(v, 'day')).toBe(0.001);
    expect(periodReturn(v, 'week')).toBe(0.01);
    expect(periodReturn(v, 'month')).toBe(0.02);
    expect(periodReturn(v, 'all')).toBe(0.05);
    // A draft without the 24h and 7d figures has none, rather than a different number.
    expect(periodReturn(vault({ day: undefined, week: undefined }), 'day')).toBeNull();
  });

  it('needs the period\u2019s days of record before a vault has the figure', () => {
    expect(hasPeriod(vault({ ageDays: 0 }), 'day')).toBe(false);
    expect(hasPeriod(vault({ ageDays: 1 }), 'day')).toBe(true);
    expect(hasPeriod(vault({ ageDays: 6 }), 'week')).toBe(false);
    expect(hasPeriod(vault({ ageDays: 7 }), 'week')).toBe(true);
    expect(hasPeriod(vault({ ageDays: 29 }), 'month')).toBe(false);
    expect(hasPeriod(vault({ ageDays: 30 }), 'month')).toBe(true);
    expect(hasPeriod(vault({ ageDays: 0 }), 'all')).toBe(true);
    expect(hasPeriod(vault({ ageDays: 400, week: null }), 'week')).toBe(false);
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

describe('heroSeries', () => {
  const D = DAY;
  // A year falling from 1 to 0.5, then a month climbing from 0.5 to 0.65: the card's headline is the month.
  const history = [
    { time: 0, value: 1 },
    { time: 300 * D, value: 0.6 },
    { time: 330 * D, value: 0.5 },
    { time: 345 * D, value: 0.55 },
    { time: 365 * D, value: 0.65 },
  ];

  it('charts the last 30 days, from the value at the window edge', () => {
    const shown = heroSeries(vault({ history }));
    expect(shown.map((p) => p.time)).toEqual([335 * D, 345 * D, 365 * D]);
    expect(shown[0].value).toBe(0.5);
    // The line rises with the month even though the whole record fell.
    expect(shown.at(-1)!.value / shown[0].value - 1).toBeCloseTo(0.3);
  });

  it('charts the span of the chosen period, and the whole record for all time', () => {
    const fine = [
      { time: 0, value: 1 },
      { time: 20 * D, value: 1.2 },
      { time: 28.9 * D, value: 1.1 },
      { time: 29.5 * D, value: 1.15 },
      { time: 30 * D, value: 1.3 },
    ];
    const day = heroSeries(vault({ history: fine }), 'day');
    expect(day.map((p) => p.time)).toEqual([29 * D, 29.5 * D, 30 * D]);
    expect(day[0].value).toBe(1.1);
    const week = heroSeries(vault({ history: fine }), 'week');
    expect(week.map((p) => p.time)).toEqual([23 * D, 28.9 * D, 29.5 * D, 30 * D]);
    expect(week[0].value).toBe(1.2);
    expect(heroSeries(vault({ history: fine }), 'all')).toEqual(fine);
    expect(heroSeries(vault({ history }), 'month')).toEqual(heroSeries(vault({ history })));
  });

  it('charts the whole record of a stopped vault (its headline is the final result)', () => {
    expect(heroSeries(vault({ history, stopped: true }))).toEqual(history);
    expect(heroSeries(vault({ history, stopped: true }), 'day')).toEqual(history);
  });

  it('keeps a young vault whole', () => {
    const young = history.slice(3).map((p) => ({ ...p, time: p.time - 340 * D }));
    expect(heroSeries(vault({ history: young }))).toEqual(young);
  });
});
