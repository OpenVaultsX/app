'use client';

import { explorerUrl } from '@/lib/config/network';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { marketLabel } from '@/lib/types/market';
import { TradingMode } from '@/lib/types/vault';
import { withdrawalFeeBps } from '@/lib/vaults/contract';
import { exposureCap } from '@/lib/vaults/discover';

import type { StudioProps } from './Studio';

/** The settings list: the vault's kind, its fixed terms with market names, and its contract's explorer page. */
export function useStudioSettings({ vault, details, stat }: Pick<StudioProps, 'vault' | 'details' | 'stat'>) {
  const markets = useMarkets();
  return {
    strict: details.state.mode === TradingMode.Strict,
    explorer: explorerUrl('address', vault),
    marketNames: details.markets.map((asset) => marketLabel(markets.data, asset)).join(', '),
    cap: stat ? exposureCap(stat) : null,
    /** The withdrawal fee to the platform, bps; null when the vault has none (no row). */
    withdrawalFee: withdrawalFeeBps(details),
  };
}
