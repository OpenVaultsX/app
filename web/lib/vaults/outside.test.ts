import { decodeAbiParameters } from 'viem';
import { describe, expect, it } from 'vitest';

import { hiddenMarketCandidates, outsideFunds, outsideTotal, RECOVER, type OutsideInput } from './outside';

const SUB = '0x00000000000000000000000000000000000000a1';
const HLP = '0xdfc24b077bc1425AD1DEA75bCB6f8158E10Df303';
const now = 1_800_000_000;
const empty: OutsideInput = {
  agentMode: true,
  trackedDexes: [],
  trackedVaults: [],
  trackedTokens: [],
  now,
  subAccounts: [],
  vaultEquities: [],
  staking: null,
  lendingUsdc: 0,
  dexes: [],
  accountMode: 'disabled',
  tokens: [],
};

describe('outsideFunds', () => {
  it('finds nothing for an account that keeps everything where the share price counts it', () => {
    expect(outsideFunds(empty)).toEqual([]);
  });

  it('a sub-account: all of it is outside, its free USDC comes back, and bringing it back does not stop', () => {
    const [item] = outsideFunds({
      ...empty,
      subAccounts: [{ address: SUB, accountValue: 900, withdrawable: 300, spotUsdc: 100 }],
    });
    expect(item.kind).toBe('sub');
    expect(item.usd).toBe(1000);
    expect(item.recoverableUsd).toBe(400);
    expect(item.recover?.kind).toBe(RECOVER.subAccount);
    expect(item.stops).toBe(false);
  });

  it('an untracked Hyperliquid vault stops an API-key vault, a tracked one is counted already', () => {
    const items = outsideFunds({
      ...empty,
      vaultEquities: [{ vault: HLP, equity: 500, lockedUntil: (now + 3600) * 1000 }],
    });
    expect(items[0]).toMatchObject({ kind: 'coreVault', usd: 500, recoverableUsd: 0, stops: true });
    expect(items[0].lockedUntil).toBe((now + 3600) * 1000);
    expect(
      outsideFunds({
        ...empty,
        trackedVaults: [HLP.toLowerCase() as `0x${string}`],
        vaultEquities: [{ vault: HLP, equity: 500, lockedUntil: 0 }],
      }),
    ).toEqual([]);
  });

  it('staking: the undelegated balance comes back (and stops), delegated HYPE only the key can undelegate', () => {
    const items = outsideFunds({ ...empty, staking: { delegated: 10, undelegated: 5, pendingWithdrawal: 0 } });
    expect(items.map((i) => [i.kind, i.recover !== null, i.stops])).toEqual([
      ['stake', true, true],
      ['delegated', false, false],
    ]);
  });

  it('lending, untracked DEXes, the account mode and unlisted tokens', () => {
    const items = outsideFunds({
      ...empty,
      lendingUsdc: 50,
      dexes: [
        { index: 1, name: 'xyz', accountValue: 200, withdrawable: 120 },
        { index: 2, name: 'abc', accountValue: 70, withdrawable: 70 },
      ],
      trackedDexes: [2],
      accountMode: 'unifiedAccount',
      tokens: [{ token: 7, coin: 'PURR', total: 3 }],
    });
    expect(items.map((i) => i.kind)).toEqual(['dex', 'lend', 'mode', 'token']);
    expect(items[0]).toMatchObject({ where: 'xyz', recoverableUsd: 120, stops: false });
    expect(outsideTotal(items)).toBe(250);
  });

  it('in a strict vault nothing found stops it (only API-key misuse does)', () => {
    const items = outsideFunds({ ...empty, agentMode: false, lendingUsdc: 50 });
    expect(items[0].stops).toBe(false);
  });

  it('ten sub-accounts: one row and one recover() call each, with that sub-account’s address', () => {
    const subs = Array.from({ length: 10 }, (_, i) => ({
      address: `0x${(i + 1).toString(16).padStart(40, '0')}` as `0x${string}`,
      accountValue: 100 * (i + 1),
      withdrawable: 50 * (i + 1),
      spotUsdc: 0,
    }));
    const items = outsideFunds({ ...empty, subAccounts: subs });
    expect(items).toHaveLength(10);
    for (const item of items) {
      expect(item.recover?.kind).toBe(RECOVER.subAccount);
      const [address] = decodeAbiParameters([{ type: 'address' }], item.recover!.args);
      expect(address.toLowerCase()).toBe(item.where.toLowerCase());
      expect(item.stops).toBe(false);
    }
    expect(outsideTotal(items)).toBe(5500);
  });
});

describe('hiddenMarketCandidates', () => {
  const markets = [
    { kind: 'perp', asset: 0, coin: 'BTC', label: 'BTC-PERP' },
    { kind: 'perp', asset: 1, coin: 'ETH', label: 'ETH-PERP' },
    { kind: 'spot', asset: 10_107, coin: '@107', label: 'HYPE/USDC' },
    { kind: 'spot', asset: 10_001, coin: 'PURR/USDC', label: 'PURR/USDC' },
  ];
  const run = (over: Partial<Parameters<typeof hiddenMarketCandidates>[0]>) =>
    hiddenMarketCandidates({
      listed: [0, 1, 10_107, 10_001],
      active: [0, 10_001],
      markets,
      positionCoins: [],
      tokenCoins: [],
      ...over,
    });

  it('offers a listed perp with a position outside the active set', () => {
    expect(run({ positionCoins: ['ETH', 'BTC'] })).toEqual([{ asset: 1, label: 'ETH-PERP' }]);
  });

  it('offers a listed token held off the tracked list', () => {
    expect(run({ tokenCoins: ['HYPE', 'PURR'] })).toEqual([{ asset: 10_107, label: 'HYPE/USDC' }]);
  });

  it('offers nothing for unlisted markets or an empty account', () => {
    expect(run({ listed: [0], positionCoins: ['ETH'] })).toEqual([]);
    expect(run({})).toEqual([]);
  });
});
