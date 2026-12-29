'use client';

import type { Address } from 'viem';
import { useReadContract } from 'wagmi';

import { openVaultAbi } from '@/lib/contracts';
import { isEmptyVault } from '@/lib/vaults/empty';
import { showcaseNumbers, type ShowcaseNumbers } from '@/lib/vaults/showcase';

import type { VaultDetails } from './useVault';
import { useVaultHistory } from './useVaultHistory';

/** The figures a vault's showcase can show (lib/vaults/showcase) and the leader's shares behind one of them. */
export function useShowcaseNumbers(
  vault: Address,
  details: VaultDetails | null,
): { numbers: ShowcaseNumbers | null; leaderShares: bigint | undefined } {
  const history = useVaultHistory(vault);
  const leader = details?.state.leader;
  const leaderShares = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'balanceOf',
    args: leader ? [leader] : undefined,
    query: { enabled: Boolean(leader), refetchInterval: 15_000 },
  });
  const numbers =
    details &&
    showcaseNumbers({
      points: history.data?.points,
      netAssets: details.netAssets,
      empty: isEmptyVault(details.netAssets),
      depositors: history.data?.depositors.length,
      leaderShares: leaderShares.data,
      totalSupply: details.state.totalSupply,
      minLeaderShareBps: details.minLeaderShareBps,
    });
  return { numbers, leaderShares: leaderShares.data };
}
