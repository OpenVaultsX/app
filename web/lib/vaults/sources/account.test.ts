import { describe, expect, it } from 'vitest';

import ours from '../__fixtures__/ours.clearinghouse.json';
import perpDexs from '../__fixtures__/perpDexs.json';
import winwin from '../__fixtures__/winwin.clearinghouse.json';
import {
  dexNames,
  mergeAccount,
  patchDex,
  perDexView,
  perpsPart,
  readAccount,
  readReferral,
  type AccountInfo,
} from './account';

// Live mainnet answers of 2026-12-27: our first vault 0x8EC3…d498 (one BTC short on the main dex, `xyz` empty) and
// Winwin 0xa7f1…7c8e (one BTC short). Winwin's state stands in for a HIP-3 dex to test the merge.
type State = Parameters<typeof perDexView>[0];
const OURS = '0x00000000000000000000000000000000000000a1' as const;

const stub = (byDex: Record<string, unknown>, referredBy: unknown = null): AccountInfo =>
  ({
    clearinghouseState: async ({ dex }: { dex?: string }) => byDex[dex ?? ''],
    frontendOpenOrders: async () => [],
    spotClearinghouseState: async () => ({
      balances: [{ coin: 'HYPE', token: 150, total: '0.03557769', hold: '0.0', entryNtl: '0.0' }],
    }),
    portfolio: async () => [],
    referral: async () => ({ referredBy, cumVlm: '4105.6' }),
  }) as unknown as AccountInfo;

describe('readAccount', () => {
  it('reads the main dex and each named HIP-3 dex, margin figures from the main one', async () => {
    const view = await readAccount(stub({ '': ours.main, xyz: ours.xyz }), OURS, ['xyz']);
    expect(view.accountValue).toBeCloseTo(993.650367, 6);
    expect(view.withdrawable).toBeCloseTo(479.886472, 6);
    expect(view.positions).toHaveLength(1);
    expect(view.positions[0]).toMatchObject({ coin: 'BTC', dex: null, size: -0.08341, entryPx: 49222 });
    expect(view.dexes?.map((d) => d.dex)).toEqual([null, 'xyz']);
    expect(view.spot).toEqual([{ coin: 'HYPE', total: 0.03557769, entryNtl: 0 }]);
  });

  it('lists a HIP-3 dex position with its dex and sums exposure across dexes', async () => {
    const view = await readAccount(stub({ '': ours.main, xyz: winwin }), OURS, ['xyz']);
    expect(view.positions.map((p) => [p.coin, p.dex])).toEqual([
      ['BTC', null],
      ['BTC', 'xyz'],
    ]);
    expect(view.exposure).toBeCloseTo(4110.11116 + 167538.4, 4);
    // The account panel's figures stay the main dex's.
    expect(view.accountValue).toBeCloseTo(993.650367, 6);
  });

  it('patches one dex from a stream update and recomputes the merge', () => {
    const view = mergeAccount([perDexView(ours.main as State, null), perDexView(ours.xyz as State, 'xyz')], []);
    const perps = perpsPart(winwin as State, 'xyz');
    const next = patchDex(view, 'xyz', perps);
    expect(next.positions).toHaveLength(2);
    expect(next.accountValue).toBe(view.accountValue);
    expect(patchDex(view, 'para', perps)).toBe(view);
  });
});

describe('dexNames', () => {
  it('names the tracked HIP-3 dexes from perpDexs and skips the main dex', () => {
    expect(dexNames([0, 1, 8], perpDexs)).toEqual(['xyz', 'para']);
    expect(dexNames([0], perpDexs)).toEqual([]);
    expect(dexNames([1], undefined)).toEqual([]);
  });
});

describe('readReferral', () => {
  it('is null when no code is set (our first vault, live)', async () => {
    expect(await readReferral(stub({}), OURS)).toBeNull();
    expect(await readReferral(stub({}, { referrer: '0x1', code: 'OPENVAULTS' }), OURS)).toBe('OPENVAULTS');
  });
});
