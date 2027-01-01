'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { marketSlippage } from '@/components/OrderForm/orderMath';
import { CORE_GAS_HYPE } from '@/lib/config/constants';
import type { Fill } from '@/lib/hooks/useFills';
import { isTermsDeclined } from '@/lib/hooks/useTermsAcceptance';
import { formatSize, marketPrice } from '@/lib/hyperliquid/precision';
import type { CoreAccountView, CoreOrderView, CorePositionView } from '@/lib/types/core';
import type { Market } from '@/lib/types/market';

import type { CloseOrder } from './ClosePositionDialog';

export type Section = 'positions' | 'orders' | 'history' | 'balances';
export const SECTIONS: Section[] = ['positions', 'orders', 'history', 'balances'];

/** A position's resting TP/SL: its reduce-only trigger orders, take-profits and stops apart. */
export const tpslOf = (orders: CoreOrderView[] | undefined, coin: string) => {
  const legs = (orders ?? []).filter((o) => o.coin === coin && o.trigger !== null && o.reduceOnly);
  return {
    legs,
    tp: legs.find((o) => o.orderType.startsWith('Take Profit')) ?? null,
    sl: legs.find((o) => o.orderType.startsWith('Stop')) ?? null,
  };
};

type Args = {
  account: CoreAccountView | undefined;
  fills: Fill[] | undefined;
  onCancel?: (order: CoreOrderView) => Promise<void>;
  canCancel?: (order: CoreOrderView) => boolean;
  onClose?: (position: CorePositionView, order: CloseOrder) => Promise<void>;
  marketOf: (coin: string) => Market | undefined;
  midOf: (coin: string) => number | null;
  strict: boolean;
  priceBandBps: number;
};

/** The account panel's state: the open section, the cancels and closes in flight and their error, the balances. */
export function useTerminalAccount({
  account,
  fills,
  onCancel,
  canCancel,
  onClose,
  marketOf,
  midOf,
  strict,
  priceBandBps,
}: Args) {
  const t = useTranslations('Terminal');
  const [section, setSection] = useState<Section>('positions');
  const [working, setWorking] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const track = async (key: string, task: () => Promise<void>) => {
    setError(null);
    setWorking((list) => [...list, key]);
    try {
      await task();
    } catch (cause) {
      if (!isTermsDeclined(cause)) setError(cause instanceof Error ? cause.message : t('cancelFailed'));
    } finally {
      setWorking((list) => list.filter((item) => item !== key));
    }
  };
  // The whole position at market: a reduce-only IOC within the usual slippage of the mid (strict vaults: within
  // their price band), as the Market button and Close all send it.
  const wholeAtMarket = (p: CorePositionView): CloseOrder | null => {
    const market = marketOf(p.coin);
    const mid = midOf(p.coin) ?? p.markPx;
    if (!market || !(mid > 0)) return null;
    return {
      type: 'market',
      price: marketPrice(mid, p.size < 0, marketSlippage(strict, priceBandBps), market.szDecimals, market.kind),
      size: formatSize(Math.abs(p.size), market.szDecimals),
    };
  };
  const closeWhole = async (p: CorePositionView) => {
    const order = wholeAtMarket(p);
    if (!order || !onClose) throw new Error(t('unknownMarket', { coin: p.coin }));
    await onClose(p, order);
  };
  // Balances as on Hyperliquid: the perp account's USDC first (all trades settle into it), then spot tokens.
  const balances = account
    ? [
        {
          coin: t('perpUsdc'),
          total: account.accountValue,
          available: account.withdrawable,
          value: account.accountValue,
        },
        ...account.spot
          .filter((b) => !(b.coin === 'HYPE' && b.total <= CORE_GAS_HYPE))
          .map((b) => ({
            coin: b.coin === 'USDC' ? t('spotUsdc') : b.coin,
            total: b.total,
            available: b.total,
            value: b.coin === 'USDC' ? b.total : null,
          })),
      ]
    : [];
  const cancellable = (account?.openOrders ?? []).filter((o) => onCancel && (canCancel?.(o) ?? true));
  const counts: Record<Section, number> = {
    positions: account?.positions.length ?? 0,
    orders: account?.openOrders.length ?? 0,
    history: 0,
    balances: balances.length,
  };

  return {
    section,
    setSection,
    error,
    balances,
    counts,
    empty: section === 'history' ? (fills?.length ?? 0) === 0 : counts[section] === 0,
    isWorking: (key: string) => working.includes(key),
    tpslOf: (coin: string) => tpslOf(account?.openOrders, coin),
    // Close all in the header once there is more than one position; Cancel all once more than one order can go.
    canCloseAll: Boolean(onClose) && (account?.positions.length ?? 0) > 1,
    canCancelAll: cancellable.length > 1,
    canCancelOrder: (order: CoreOrderView) => Boolean(onCancel) && (canCancel?.(order) ?? true),
    closeAll: () =>
      void track('all', async () => {
        for (const p of account?.positions ?? []) await closeWhole(p);
      }),
    cancelAll: () =>
      void track('cancel-all', async () => {
        for (const o of cancellable) await onCancel!(o);
      }),
    cancelOrder: (order: CoreOrderView) => void track(`o${order.oid}`, () => onCancel!(order)),
  };
}
