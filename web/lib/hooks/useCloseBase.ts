'use client';

import { useMemo } from 'react';
import type { Address } from 'viem';

import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useAssetCtxs } from '@/lib/hooks/useMarketData';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { useVaultLists } from '@/lib/hooks/useVaultLists';
import { closableNotional } from '@/lib/vaults/quotes';

/**
 * What a payment's close fee and round fee are charged on now (OpenVaultBase._closeBase, lib/vaults/quotes
 * `closableNotional`): the vault's perp notional from its HyperCore account and its tracked tokens at their perp's
 * oracle, from the token list the NAV reads (OpenVault.lists) and the oracle each perp streams. `enabled` false
 * leaves the account alone (0).
 */
export function useCloseBase(vault: Address, enabled = true): bigint {
  const core = useCoreAccount(enabled ? vault : undefined);
  const lists = useVaultLists(enabled ? vault : undefined);
  const markets = useMarkets();
  const oracles = useMemo(
    () =>
      lists.trackedSpots.map((spot) => ({
        token: spot.token,
        coin: markets.data?.find((m) => m.kind === 'perp' && m.asset === spot.oraclePerp)?.coin,
      })),
    [lists.trackedSpots, markets.data],
  );
  const ctxs = useAssetCtxs(oracles.flatMap((o) => (o.coin ? [o.coin] : [])));
  return useMemo(
    () =>
      closableNotional(
        core.data,
        oracles.map((o) => ({ token: o.token, oraclePx: (o.coin && ctxs[o.coin]?.oraclePx) || null })),
      ),
    [core.data, oracles, ctxs],
  );
}
