'use client';

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';

import { closePctOfSize, closeSizeAtPct } from '@/components/OrderForm/orderMath';
import { EMPTY_TPSL, readTpsl, type TpslState } from '@/components/OrderForm/TpslFields';
import { isTermsDeclined } from '@/lib/hooks/useTermsAcceptance';
import { formatPrice, formatSize } from '@/lib/hyperliquid/precision';
import type { CoreOrderView, CorePositionView } from '@/lib/types/core';
import type { Market } from '@/lib/types/market';

import type { TpslLeg, TpslRequest } from './TpslDialog';

type Args = {
  position: CorePositionView;
  market: Market;
  mark: number;
  existing: CoreOrderView[];
  onConfirm: (request: TpslRequest) => Promise<void>;
};

/** The TP/SL dialog's state: the two legs, the amount and limit options, and the request Confirm sends. */
export function useTpslDialog({ position, market, mark, existing, onConfirm }: Args) {
  const t = useTranslations('Terminal');
  const dialog = useRef<HTMLDialogElement>(null);
  const [legs, setLegs] = useState<TpslState>(EMPTY_TPSL);
  const [amount, setAmount] = useState(false);
  const [size, setSize] = useState('');
  const [limits, setLimits] = useState(false);
  const [replace, setReplace] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const coin = market.label.split(/[-/]/)[0];
  const isLong = position.size > 0;
  const whole = Math.abs(position.size);
  const coins = amount ? Math.min(Number(size) || 0, whole) : whole;
  const sizeText = formatSize(coins, market.szDecimals);
  const pct = closePctOfSize(coins, position.size);
  const px = (value: number) => formatPrice(value, market.szDecimals, market.kind);
  const read = readTpsl(legs, mark, isLong);

  const open = () => {
    setLegs(EMPTY_TPSL);
    setAmount(false);
    setSize(formatSize(whole, market.szDecimals));
    setLimits(false);
    setReplace(true);
    setError(null);
    dialog.current?.showModal();
  };

  const canConfirm =
    !busy &&
    (read.tp !== null || read.sl !== null) &&
    !read.tpWrong &&
    !read.slWrong &&
    (!limits || (!read.tpLimitMissing && !read.slLimitMissing)) &&
    (!amount || coins > 0);

  const confirm = async () => {
    if (!canConfirm) return;
    setBusy(true);
    setError(null);
    const leg = (price: number | null, limit: string): TpslLeg | null =>
      price !== null ? { triggerPx: px(price), limitPx: limits ? px(Number(limit)) : null } : null;
    try {
      await onConfirm({
        tp: leg(read.tp, legs.tp.limit),
        sl: leg(read.sl, legs.sl.limit),
        size: amount ? sizeText : null,
        replace: replace ? existing : [],
      });
      dialog.current?.close();
    } catch (cause) {
      if (isTermsDeclined(cause)) return dialog.current?.close();
      setError(cause instanceof Error ? cause.message : t('tpsl.failed'));
    } finally {
      setBusy(false);
    }
  };

  return {
    dialog,
    coin,
    isLong,
    coins,
    sizeText,
    pct,
    legs,
    amount,
    size,
    limits,
    replace,
    busy,
    error,
    canConfirm,
    setLegs,
    setAmount,
    setSize,
    setLimits,
    setReplace,
    setPct: (value: number) => setSize(closeSizeAtPct(position.size, value, market.szDecimals)),
    open,
    close: () => dialog.current?.close(),
    // A click on the backdrop (the dialog itself, outside its panel) closes it.
    backdropClick: (target: EventTarget) => {
      if (target === dialog.current) dialog.current?.close();
    },
    confirm: () => void confirm(),
  };
}
