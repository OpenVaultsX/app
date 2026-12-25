'use client';

import { useQuery } from '@tanstack/react-query';
import { BaseError, ContractFunctionRevertedError, type Address } from 'viem';
import { usePublicClient, useReadContracts } from 'wagmi';

import { chain } from '@/lib/config/network';
import { openVaultAbi } from '@/lib/contracts';
import { vaultConstants } from '@/lib/contracts/generated/constants';
import { TradingMode } from '@/lib/types/vault';
import { hiddenMarketCandidates, type HiddenMarket } from '@/lib/vaults/outside';

import { useCoreAccount } from './useCoreAccount';
import { useMarkets } from './useMarkets';

const SPOT_OFFSET = Number(vaultConstants.SPOT_ASSET_OFFSET);

/** `ready`: `reactivate` would go through now; `waits`: a closing-cost measurement runs (NotReady), a few seconds. */
export type HiddenMarketState = HiddenMarket & { state: 'ready' | 'waits' };

/**
 * The background check behind OpenVault.reactivate (strict vaults): listed markets the Hyperliquid API shows a position
 * or token in that the contract does not read, each kept only if a simulated `reactivate` passes (or waits for a
 * measurement). Anyone can send the call; the page only offers it.
 */
export function useHiddenMarkets(vault: Address): HiddenMarketState[] {
  const client = usePublicClient({ chainId: chain.id });
  const markets = useMarkets();
  const reads = useReadContracts({
    contracts: [
      { address: vault, abi: openVaultAbi, functionName: 'mode' },
      { address: vault, abi: openVaultAbi, functionName: 'lists' },
      { address: vault, abi: openVaultAbi, functionName: 'activeMarkets', args: [0] },
    ],
    query: { refetchInterval: 30_000 },
  });
  const strict = reads.data?.[0]?.result === TradingMode.Strict;
  const core = useCoreAccount(strict ? vault : undefined);
  const lists = reads.data?.[1]?.result;
  const active = reads.data?.[2]?.result?.[0];
  const candidates =
    strict && lists && active && markets.data && core.data
      ? hiddenMarketCandidates({
          listed: lists[0],
          active: [...active, ...lists[2].map((s) => SPOT_OFFSET + Number(s.spotIndex))],
          markets: markets.data,
          positionCoins: core.data.positions.map((p) => p.coin),
          tokenCoins: core.data.spot.filter((b) => b.total > 0 && b.coin !== 'USDC').map((b) => b.coin),
        })
      : [];

  const checked = useQuery({
    queryKey: ['hidden-markets', vault, candidates.map((c) => c.asset).join(',')],
    enabled: Boolean(client) && candidates.length > 0,
    refetchInterval: 30_000,
    queryFn: async (): Promise<HiddenMarketState[]> => {
      const results = await Promise.all(
        candidates.map(async (market): Promise<HiddenMarketState | null> => {
          try {
            await client!.simulateContract({
              address: vault,
              abi: openVaultAbi,
              functionName: 'reactivate',
              args: [market.asset],
            });
            return { ...market, state: 'ready' };
          } catch (error) {
            const reverted =
              error instanceof BaseError ? error.walk((e) => e instanceof ContractFunctionRevertedError) : null;
            const name = reverted instanceof ContractFunctionRevertedError ? reverted.data?.errorName : undefined;
            return name === 'NotReady' ? { ...market, state: 'waits' } : null;
          }
        }),
      );
      return results.filter((r): r is HiddenMarketState => r !== null);
    },
  });
  return candidates.length > 0 ? (checked.data ?? []) : [];
}
