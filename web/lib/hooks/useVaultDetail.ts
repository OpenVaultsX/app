'use client';

import { useMemo } from 'react';
import type { Address } from 'viem';

import { useAccountPortfolio, portfolioState } from '@/lib/hooks/useAccountPortfolio';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useHyperliquidVault } from '@/lib/hooks/useHyperliquidVault';
import { referralEnabled, useReferral } from '@/lib/hooks/useReferral';
import { useVaultHistory } from '@/lib/hooks/useVaultHistory';
import { useNow } from '@/lib/hooks/useNow';
import { enrichDetail, useVault } from '@/lib/data';
import type { VaultDetail } from '@/lib/vaults/detail';
import { hyperliquidProvider, ourProvider } from '@/lib/vaults/providers';

/**
 * One of our vaults as VaultDetail: kind → sources (the account's `portfolio`, share-price samples, the HyperCore
 * account, the referral for API vaults) → provider, then the vault's record (lib/data): where a source has the exact
 * share-price line (the indexer, at every event), it replaces the sampled one. Every read is the shared cache entry
 * other components use too, so the page costs one portfolio request a minute on top of what it already read.
 */
export function useOurVaultDetail(address: Address, kind: 'public' | 'api', sharePriceNow: number | null): VaultDetail {
  const portfolio = useAccountPortfolio(address);
  const history = useVaultHistory(address);
  const account = useCoreAccount(address);
  const referral = useReferral(address, kind === 'api');
  const { record } = useVault({ address, kind });
  const now = useNow(60_000);
  const state = portfolioState(portfolio);
  return useMemo(
    () =>
      enrichDetail(
        ourProvider(kind).detail({
          portfolio: state,
          samples: history.data
            ? { points: history.data.points, asked: history.data.samples.asked, failed: history.data.samples.failed }
            : undefined,
          samplesFailed: history.isError,
          sharePriceNow,
          now,
          account: account.data ?? null,
          referral: { enabled: referralEnabled, loading: referral.isLoading, status: referral.data },
        }),
        record?.history,
      ),
    // `state` is rebuilt each render from the query's data and error flag, which stand for it here.
    [
      kind,
      record?.history,
      portfolio.data,
      portfolio.isError,
      history.data,
      history.isError,
      sharePriceNow,
      now,
      account.data,
      referral.data,
      referral.isLoading,
    ],
  );
}

/** A Hyperliquid vault as VaultDetail: vaultDetails (already read for the page) and the account. */
export function useHyperliquidVaultDetail(address: Address): VaultDetail {
  const vault = useHyperliquidVault(address);
  const account = useCoreAccount(address, true);
  return useMemo(
    () =>
      hyperliquidProvider.detail({
        portfolio: vault.data?.portfolio,
        index: vault.data?.figures.history ?? [],
        failed: vault.isError,
        account: account.data ?? null,
      }),
    [vault.data, vault.isError, account.data],
  );
}
