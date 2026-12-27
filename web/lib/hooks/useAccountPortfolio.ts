'use client';

import { useQueries, useQuery } from '@tanstack/react-query';
import type { Address } from 'viem';

import { isLocal } from '@/lib/config/network';
import { getInfoClient } from '@/lib/hyperliquid/clients';
import { accountKeys, readPortfolio } from '@/lib/vaults/sources/account';
import type { PortfolioState } from '@/lib/vaults/adapters/ours';

const options = (user: Address | undefined) => ({
  queryKey: accountKeys.portfolio(user),
  enabled: Boolean(user) && !isLocal,
  // Hyperliquid's windows move by minutes (live: 4 points within 30 minutes of creation); a minute is enough.
  staleTime: 60_000,
  refetchInterval: 60_000,
  queryFn: () => readPortfolio(getInfoClient(), user as Address),
});

/** The HyperCore account's `portfolio` for one address: one info request a minute, shared by every component. */
export function useAccountPortfolio(user: Address | undefined) {
  return useQuery(options(user));
}

/** The same for several addresses (Discover's list of our vaults), as the adapters take it; the vault page reuses
 *  each entry. The combined array keeps its identity while no answer changes. */
export function useAccountPortfolios(users: readonly Address[]): (PortfolioState | undefined)[] {
  return useQueries({
    queries: users.map((user) => options(user)),
    combine: combinePortfolios,
  });
}

/** Module-level so react-query keeps the combined array between renders. */
const combinePortfolios = (
  results: { data?: Extract<PortfolioState, { status: 'ready' }>['raw']; isError: boolean }[],
) => results.map((r) => portfolioState(r));

/** A portfolio query as the adapters take it; undefined on the devnet (no Hyperliquid account to read). */
export function portfolioState(query: {
  data?: Extract<PortfolioState, { status: 'ready' }>['raw'];
  isError: boolean;
}): PortfolioState | undefined {
  if (isLocal) return undefined;
  if (query.data) return { status: 'ready', raw: query.data };
  return { status: query.isError ? 'error' : 'loading' };
}
