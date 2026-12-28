import type { HistoryPoint } from '@/lib/math/series';
import type { PortfolioPeriod } from '@/lib/math/portfolio';
import type { CoreAccountView } from '@/lib/types/core';

import type { PortfolioState } from '../adapters/ours';
import type { VaultDetail } from '../detail';
import type { VaultKind } from '../kinds';

/**
 * One provider per vault kind (APP_MAP §0.1): it takes the raw reads a kind needs and returns the common VaultDetail.
 * The reads themselves are made by the hooks (lib/hooks/useVaultDetail.ts) through lib/vaults/sources/*, so a provider
 * is a pure function and is tested on recorded answers.
 */
export interface VaultProvider<Input> {
  kind: VaultKind;
  detail(input: Input): VaultDetail;
}

/** Our vaults (`public` and `api`): contract reads, share-price samples and the vault's HyperCore account. */
export type OurDetailInput = {
  /** The account's `portfolio`; undefined where none exists (the devnet). */
  portfolio: PortfolioState | undefined;
  /** Share-price samples from HyperEVM blocks (useVaultHistory); undefined while loading. */
  samples: { points: readonly HistoryPoint[]; asked: number; failed: number } | undefined;
  samplesFailed: boolean;
  /** The contract's `sharePrice()` now (USDC per share), appended as the line's last point. */
  sharePriceNow: number | null;
  /** Unix seconds. */
  now: number;
  account: CoreAccountView | null;
  /** API vaults: the platform referral's status on the account (undefined: not read yet). */
  referral?: { loading: boolean; status: 'set' | 'notSet' | 'notApplicable' | undefined; enabled: boolean };
};

/** Hyperliquid's own vaults: vaultDetails (its `portfolio` and the adapter's PnL index) and the account. */
export type HyperliquidDetailInput = {
  portfolio: readonly (readonly [string, PortfolioPeriod])[] | undefined;
  /** The stitched PnL index (adapters/hyperliquid `history`). */
  index: readonly { time: number; value: number }[];
  failed: boolean;
  account: CoreAccountView | null;
};
