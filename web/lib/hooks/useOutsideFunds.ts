'use client';

import { useQuery } from '@tanstack/react-query';
import type { Address } from 'viem';
import { useConfig } from 'wagmi';
import { readContract } from 'wagmi/actions';

import { deployment, isLocal } from '@/lib/config/network';
import { openVaultAbi, localCoreAbi } from '@/lib/contracts';
import { getInfoClient } from '@/lib/hyperliquid/clients';
import type { VaultDetails } from '@/lib/hooks/useVault';
import { TradingMode } from '@/lib/types/vault';
import { usdcToNumber } from '@/lib/utils/format';
import { outsideFunds, outsideTotal, type OutsideInput, type OutsideItem } from '@/lib/vaults/outside';

/** HLP, the one Hyperliquid vault the local devnet simulates. */
const LOCAL_HLP: Address = '0xdfc24b077bc1425AD1DEA75bCB6f8158E10Df303';

/** Money on the vault's Hyperliquid account that the share price does not count, from the Hyperliquid API. */
export function useOutsideFunds(vault: Address, details: VaultDetails | null) {
  const config = useConfig();
  const query = useQuery({
    queryKey: ['outside-funds', vault],
    enabled: Boolean(details),
    refetchInterval: 30_000,
    queryFn: async (): Promise<{ items: OutsideItem[]; trackedVaults: readonly Address[] }> => {
      const [, perpDexes, spots, coreVaults] = await readContract(config, {
        address: vault,
        abi: openVaultAbi,
        functionName: 'lists',
      });
      const base: Omit<
        OutsideInput,
        'subAccounts' | 'vaultEquities' | 'staking' | 'lendingUsdc' | 'dexes' | 'accountMode' | 'tokens'
      > = {
        agentMode: details?.state.mode === TradingMode.Agent,
        trackedDexes: perpDexes,
        trackedVaults: coreVaults,
        trackedTokens: spots.map((spot) => Number(spot.token)),
        now: Math.floor(Date.now() / 1000),
      };
      const items = outsideFunds({ ...base, ...(isLocal ? await readLocal(vault) : await readLive(vault)) });
      return { items, trackedVaults: coreVaults };

      async function readLocal(user: Address) {
        // The simulator only has HLP among these places.
        const core = deployment?.localCore;
        const [equity, lockedUntil] = core
          ? await Promise.all([
              readContract(config, {
                address: core,
                abi: localCoreAbi,
                functionName: 'vaultEquity',
                args: [user, LOCAL_HLP],
              }),
              readContract(config, {
                address: core,
                abi: localCoreAbi,
                functionName: 'vaultLockedUntil',
                args: [user, LOCAL_HLP],
              }),
            ])
          : [0n, 0n];
        return {
          subAccounts: [],
          vaultEquities: [{ vault: LOCAL_HLP, equity: usdcToNumber(equity), lockedUntil: Number(lockedUntil) * 1000 }],
          staking: null,
          lendingUsdc: 0,
          dexes: [],
          accountMode: null,
          tokens: [],
        };
      }
    },
  });
  const items = query.data?.items ?? [];
  return {
    items,
    trackedVaults: query.data?.trackedVaults ?? [],
    total: outsideTotal(items),
    loading: query.isLoading,
  };
}

/** Each read on its own: one Hyperliquid answer failing (Earn fails for accounts that never lent) leaves the rest. */
async function readLive(user: Address) {
  const info = getInfoClient();
  const settle = <T>(promise: Promise<T>) => promise.catch(() => null);
  const [subs, equities, staking, lending, dexList, mode, spot] = await Promise.all([
    settle(info.subAccounts({ user })),
    settle(info.userVaultEquities({ user })),
    settle(info.delegatorSummary({ user })),
    settle(info.borrowLendUserState({ user })),
    settle(info.perpDexs()),
    settle(info.userAbstraction({ user })),
    settle(info.spotClearinghouseState({ user })),
  ]);
  // Index 0 is the main DEX (null in the list); the others are HIP-3 DEXes, read by name.
  const others = (dexList ?? []).flatMap((dex, index) => (dex && index > 0 ? [{ index, name: dex.name }] : []));
  const dexes = await Promise.all(
    others.map(async ({ index, name }) => {
      const state = await settle(info.clearinghouseState({ user, dex: name }));
      return {
        index,
        name,
        accountValue: Number(state?.marginSummary.accountValue ?? 0),
        withdrawable: Number(state?.withdrawable ?? 0),
      };
    }),
  );
  const usdcOf = (balances: { coin: string; total: string }[] | undefined) =>
    Number(balances?.find((b) => b.coin === 'USDC')?.total ?? 0);
  return {
    subAccounts: (subs ?? []).map((sub) => ({
      address: sub.subAccountUser,
      accountValue: Number(sub.clearinghouseState.marginSummary.accountValue),
      withdrawable: Number(sub.clearinghouseState.withdrawable),
      spotUsdc: usdcOf(sub.spotState.balances),
    })),
    vaultEquities: (equities ?? []).map((e) => ({
      vault: e.vaultAddress,
      equity: Number(e.equity),
      lockedUntil: e.lockedUntilTimestamp,
    })),
    staking: staking
      ? {
          delegated: Number(staking.delegated),
          undelegated: Number(staking.undelegated),
          pendingWithdrawal: Number(staking.totalPendingWithdrawal),
        }
      : null,
    lendingUsdc: Number(lending?.tokenToState.find(([token]) => token === 0)?.[1].supply.value ?? 0),
    dexes,
    accountMode: mode,
    tokens: (spot?.balances ?? []).flatMap((b) =>
      // Prediction-market outcome balances carry no token index: not something a vault holds.
      'token' in b && b.coin !== 'USDC' && b.coin !== 'HYPE'
        ? [{ token: b.token, coin: b.coin, total: Number(b.total) }]
        : [],
    ),
  };
}
