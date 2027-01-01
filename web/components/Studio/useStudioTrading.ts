'use client';

import { useReadContracts } from 'wagmi';

import { OpenVault } from '@/lib/contracts';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { marketLabel } from '@/lib/types/market';
import { TradingMode } from '@/lib/types/vault';
import { usdcToNumber } from '@/lib/utils/format';
import { exposureCap } from '@/lib/vaults/discover';
import { exposureNow } from '@/lib/vaults/studio';

import type { StudioProps } from './Studio';

/** Exposure past this share of the cap shows in the warning colour. */
const NEAR_CAP = 0.8;

/** The trading section: exposure as the contract checks it against the cap, the active set, the open positions. */
export function useStudioTrading({ vault, details, stat }: Pick<StudioProps, 'vault' | 'details' | 'stat'>) {
  const account = useCoreAccount(vault);
  const markets = useMarkets();
  const strict = details.state.mode === TradingMode.Strict;
  const reads = useReadContracts({
    contracts: [
      { address: vault, abi: OpenVault.restingOpen, functionName: 'restingOpen' },
      { address: vault, abi: OpenVault.activeMarkets, functionName: 'activeMarkets', args: [0] },
      { address: vault, abi: OpenVault.lists, functionName: 'lists' },
    ],
    query: { enabled: strict, refetchInterval: 15_000 },
  });
  const resting = reads.data?.[0]?.status === 'success' ? usdcToNumber(reads.data[0].result) : 0;
  const activePerps = reads.data?.[1]?.status === 'success' ? reads.data[1].result[0].length : null;
  const spots = reads.data?.[2]?.status === 'success' ? reads.data[2].result[2].length : null;
  const positions = account.data?.positions ?? [];
  const notional = positions.reduce((sum, p) => sum + p.positionValue, 0);
  const nav = usdcToNumber(details.netAssets ?? 0n);
  // As OpenVaultOps._addExposure: the perp notional of every dex the vault reads (ntlPos) and the counted resting
  // opening orders, over the NAV at the mark.
  const exposure = exposureNow(account.data?.exposure ?? notional, strict ? resting : 0, nav);
  const cap = stat ? exposureCap(stat) : strict ? null : 'offchain';
  const capX = typeof cap === 'number' ? cap : null;

  return {
    strict,
    resting,
    active: activePerps !== null && spots !== null ? activePerps + spots : null,
    loading: account.isLoading,
    positions,
    notional,
    exposure,
    cap,
    capX,
    hot: capX !== null && exposure.ofNav !== null && exposure.ofNav > capX * NEAR_CAP,
    label: (asset: number) => marketLabel(markets.data, asset),
  };
}
