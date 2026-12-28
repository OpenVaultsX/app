'use client';

import type { Address } from 'viem';

import { isLocal } from '@/lib/config/network';
import { useAccountPortfolio } from '@/lib/hooks/useAccountPortfolio';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { configuredSources, useVault } from '@/lib/data';
import { fromQuery, mergeStates, settled, type SourceState, type SyncInput } from '@/lib/sync/status';

/**
 * What a page about one of our vaults reads, for the sync status (lib/sync/status). HyperEVM: the vault's own
 * contract reads (`vaultSync`, from useVault) with whatever the caller adds (the list's part, when the page shows
 * figures from it). Hyperliquid: the vault's account `portfolio` (the PnL index behind the returns and the drawdown;
 * none on the devnet) and its HyperCore account (positions, margin, open orders). The vault's record (lib/data) says
 * which source answered it and when that source read the vault (`asOf`): "via indexer" when the indexer did, else
 * the direct reads. Every read here is the shared cache entry the page uses anyway.
 */
export function useOurVaultSync(
  vault: Address,
  vaultSync: SourceState,
  extra: SyncInput = {},
  options: { account?: boolean; kind?: 'public' | 'api' } = {},
): SyncInput {
  const portfolio = useAccountPortfolio(isLocal ? undefined : vault);
  const account = useCoreAccount(options.account === false ? undefined : vault);
  const record = useVault({ address: vault, kind: options.kind ?? 'public' });
  const indexerOn = configuredSources.includes('indexer');
  return {
    hyperevm: mergeStates([vaultSync, extra.hyperevm]),
    hyperliquid: mergeStates([
      isLocal ? null : fromQuery(portfolio),
      options.account === false ? null : fromQuery(account),
      extra.hyperliquid,
    ]),
    indexer: indexerOn
      ? settled(record.source === 'indexer', {
          fetching: record.fetching,
          failed: record.failed,
          updatedAt: record.source === 'indexer' && record.asOf ? record.asOf * 1000 : null,
        })
      : null,
    via: record.source,
  };
}
