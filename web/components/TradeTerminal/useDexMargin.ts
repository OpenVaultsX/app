'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ExchangeClient } from '@nktkas/hyperliquid';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { isTermsDeclined, useTermsAcceptance } from '@/lib/hooks/useTermsAcceptance';
import type { TraderKey } from '@/lib/hooks/useTraderKey';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { getInfoClient } from '@/lib/hyperliquid/clients';
import {
  agentMoveParams,
  contractMoveArgs,
  dexApiName,
  normalizeUsdcAmount,
  usdcToken,
  usdcUnits,
} from '@/lib/terminal/dexMargin';
import type { Market } from '@/lib/types/market';

type Args = {
  vault: Address;
  market: Market;
  strict: boolean;
  canMove: boolean;
  traderKey?: TraderKey;
  exchange?: ExchangeClient | null;
  onMoved: () => Promise<unknown>;
};

/** The HIP-3 margin move: the amount, the route (contract or API key) and the move either way. */
export function useDexMargin({ vault, market, strict, canMove, traderKey, exchange, onMoved }: Args) {
  const t = useTranslations('DexMargin');
  const actions = useVaultActions(vault);
  const { requireAccepted } = useTermsAcceptance();
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dexName = dexApiName(market) ?? '';
  const label = market.dex ?? dexName;
  // USDC's token id ("USDC:0x…") as sendAsset names it, from spotMeta: differs between mainnet and testnet.
  const token = useQuery({
    queryKey: ['spot-meta-usdc-token'],
    enabled: !strict && canMove,
    staleTime: Infinity,
    queryFn: async () => usdcToken((await getInfoClient().spotMeta()).tokens),
  });

  const hasRoute = strict ? Boolean(traderKey) : Boolean(exchange);

  const move = (toDex: boolean) => async () => {
    const normalized = normalizeUsdcAmount(amount);
    const units = usdcUnits(normalized);
    if (normalized === null || units === null) {
      setError(t('badAmount'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (strict) {
        const args = contractMoveArgs(market, units, toDex);
        if (traderKey?.active) await traderKey.send('moveDexUsdc', args);
        else {
          await requireAccepted();
          if (!(await actions.moveDexUsdc(...args))) throw new Error(actions.lastError() ?? t('badAmount'));
        }
      } else {
        if (!exchange) return;
        if (!token.data) throw new Error(t('noToken'));
        await requireAccepted();
        await exchange.agentSendAsset(
          agentMoveParams({ vault, dex: dexName, toDex, amount: normalized, token: token.data }),
        );
      }
      setAmount('');
      await onMoved();
    } catch (e) {
      if (!isTermsDeclined(e)) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return { label, hasRoute, amount, busy, error, setAmount, toDex: move(true), back: move(false) };
}
