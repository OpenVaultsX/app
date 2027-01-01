'use client';

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';

import { closeQuote, closeSizeAtPct } from '@/components/OrderForm/orderMath';
import { isTermsDeclined } from '@/lib/hooks/useTermsAcceptance';
import { formatPrice, formatSize } from '@/lib/hyperliquid/precision';
import type { CorePositionView } from '@/lib/types/core';
import type { Market, SizeUnit } from '@/lib/types/market';
import { BPS } from '@/lib/vaults/math';

import type { CloseOrder } from './ClosePositionDialog';

type Args = {
  position: CorePositionView;
  market: Market;
  mid: number | null;
  initialType: CloseOrder['type'];
  strict: boolean;
  priceBandBps: number;
  onConfirm: (order: CloseOrder) => Promise<void>;
};

/** The close dialog's state: type, price, size and its unit, the quote they make, and the order Confirm sends. */
export function useClosePositionDialog({ position, market, mid, initialType, strict, priceBandBps, onConfirm }: Args) {
  const t = useTranslations('Terminal');
  const dialog = useRef<HTMLDialogElement>(null);
  const [type, setType] = useState<CloseOrder['type']>(initialType);
  const [price, setPrice] = useState('');
  const [size, setSize] = useState('');
  const [unit, setUnit] = useState<SizeUnit>('usd');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const coin = market.label.split(/[-/]/)[0];
  const whole = Math.abs(position.size);
  const isLong = position.size > 0;
  const q = closeQuote({ position, market, mid, type, price, size, unit, strict, priceBandBps });
  const band = priceBandBps / Number(BPS);
  const pctRound = Math.round(q.pct);
  const canConfirm = q.canSend && !busy;

  const open = () => {
    setType(initialType);
    setPrice(q.reference > 0 ? formatPrice(q.reference, market.szDecimals, market.kind) : '');
    if (q.pricing > 0) {
      setUnit('usd');
      setSize(String(Math.round(whole * q.pricing * 100) / 100));
    } else {
      setUnit('coin');
      setSize(formatSize(whole, market.szDecimals));
    }
    setError(null);
    dialog.current?.showModal();
  };
  const setPct = (value: number) => {
    const next = closeSizeAtPct(position.size, value, market.szDecimals);
    setSize(unit === 'usd' ? String(Math.round(Number(next) * q.pricing * 100) / 100) : next);
  };
  const switchUnit = (next: SizeUnit) => {
    if (next === unit) return;
    if (q.closing > 0 && q.pricing > 0) {
      setSize(next === 'usd' ? String(Math.round(q.closing * q.pricing * 100) / 100) : q.sizeText);
    }
    setUnit(next);
  };
  const confirm = async () => {
    if (!canConfirm) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm({ type, price: q.sentPrice, size: q.sizeText });
      dialog.current?.close();
    } catch (cause) {
      if (isTermsDeclined(cause)) return dialog.current?.close();
      setError(cause instanceof Error ? cause.message : t('closeFailed'));
    } finally {
      setBusy(false);
    }
  };

  return {
    dialog,
    coin,
    whole,
    isLong,
    q,
    band,
    pctRound,
    canConfirm,
    type,
    price,
    size,
    unit,
    busy,
    error,
    setType,
    setPrice,
    setSize,
    setPct,
    switchUnit,
    // Mid fills the reference price, rounded to the market's rules.
    fillMid: () => setPrice(formatPrice(q.reference, market.szDecimals, market.kind)),
    open,
    close: () => dialog.current?.close(),
    // A click on the backdrop (the dialog itself, outside its panel) closes it.
    backdropClick: (target: EventTarget) => {
      if (target === dialog.current) dialog.current?.close();
    },
    confirm: () => void confirm(),
  };
}
