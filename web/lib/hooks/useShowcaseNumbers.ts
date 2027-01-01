'use client';

import type { Address } from 'viem';
import { useReadContract } from 'wagmi';

import { OpenVault } from '@/lib/contracts';
import { isEmptyVault } from '@/lib/vaults/empty';
import { showcaseNumbers, type ShowcaseNumbers } from '@/lib/vaults/showcase';

import type { VaultContract } from '@/lib/vaults/contract';
import { useVaultHistory } from './useVaultHistory';

/** The figures a vault's showcase can show (lib/vaults/showcase), the leader's shares behind one of them and the part
 *  of them in the withdrawal queue (`locked`, which the deposit cap counts as gone; 0 on an earlier vault). */
export function useShowcaseNumbers(
  vault: Address,
  details: VaultContract | null,
): { numbers: ShowcaseNumbers | null; leaderShares: bigint | undefined; leaderLocked: bigint | undefined } {
  const history = useVaultHistory(vault);
  const leader = details?.state.leader;
  const leaderShares = useReadContract({
    address: vault,
    abi: OpenVault.balanceOf,
    functionName: 'balanceOf',
    args: leader ? [leader] : undefined,
    query: { enabled: Boolean(leader), refetchInterval: 15_000 },
  });
  const leaderLocked = useReadContract({
    address: vault,
    abi: OpenVault.locked,
    functionName: 'locked',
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
  return { numbers, leaderShares: leaderShares.data, leaderLocked: leaderLocked.data };
}
