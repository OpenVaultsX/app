import type { Address } from 'viem';

import type { HyperliquidVault } from '@/lib/hooks/useHyperliquidVault';
import type { VaultHistory } from '@/lib/hooks/useVaultHistory';
import type { PortfolioPeriod } from '@/lib/math/portfolio';
import type { CoreAccountView } from '@/lib/types/core';

import type { Fill, FundingRow } from './model';

/**
 * The raw reads the direct sources (direct/sources.ts) are built on: every one is a request the page hooks already
 * make, served from the same react-query cache entry (hooks.ts builds this from the hooks' query options), so going
 * through the protocol costs no second request. Tests pass a stub answering from fixtures.
 */
export type DirectReads = {
  /** One of our vaults' event history and share-price samples (useVaultHistory's entry). */
  history(vault: Address): Promise<VaultHistory>;
  /** The account's `portfolio` (useAccountPortfolio's entry); null where there is none (the devnet). */
  portfolio(user: Address): Promise<readonly (readonly [string, PortfolioPeriod])[] | null>;
  /** A native vault's vaultDetails with its figures (useHyperliquidVault's entry). */
  hyperliquidVault(vault: Address): Promise<HyperliquidVault>;
  /** The HyperCore account at an address on the main dex (useCoreAccount's entry without HIP-3 dexes). */
  account(user: Address): Promise<CoreAccountView>;
  /** The account's latest fills, newest first (useFills' entry: Hyperliquid's userFills, or the devnet's log). */
  fills(vault: Address): Promise<Fill[]>;
  /** Funding payments since `fromMs` (info `userFunding`). */
  funding(user: Address, fromMs: number): Promise<FundingRow[]>;
  /** The factory's vaults with their mode, state and net assets in USD (useVaultList's entries). */
  factoryVaults(): Promise<{ address: Address; kind: 'public' | 'api'; stopped: boolean; netAssets: number | null }[]>;
};
