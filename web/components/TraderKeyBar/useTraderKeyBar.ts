'use client';

import { useState } from 'react';
import { formatEther } from 'viem';

import { HL_TAKER_FEE_PCT } from '@/lib/vaults/math';
import type { TraderKey } from '@/lib/hooks/useTraderKey';
import { TRADER_LOW_ORDERS } from '@/lib/config/constants';
import { isTermsDeclined } from '@/lib/hooks/useTermsAcceptance';
import { formatUsdValue } from '@/lib/utils/format';

/** Gas costs are often under a cent: show those to one significant figure. */
const gasUsd = (value: number) => (value < 0.01 ? `$${value.toPrecision(1)}` : formatUsdValue(value));

export const hype = (wei: bigint) => `${Number(formatEther(wei)).toPrecision(2)} HYPE`;

/** The trading key's actions (one at a time, with the error they end in) and what an order costs next to the fee. */
export function useTraderKeyBar(traderKey: TraderKey, hypeUsd: number | null) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = (action: () => Promise<unknown>) => async () => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      if (!isTermsDeclined(e)) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const cost =
    traderKey.orderCost === null
      ? null
      : hypeUsd
        ? gasUsd(Number(formatEther(traderKey.orderCost)) * hypeUsd)
        : hype(traderKey.orderCost);
  const fee = gasUsd((1000 * HL_TAKER_FEE_PCT) / 100);
  const low = traderKey.ordersLeft !== null && traderKey.ordersLeft < TRADER_LOW_ORDERS;

  return {
    busy,
    error,
    cost,
    fee,
    low,
    topUp: run(traderKey.topUp),
    disable: run(traderKey.disable),
    enable: run(traderKey.enable),
  };
}
