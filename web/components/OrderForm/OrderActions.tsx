'use client';

import React, { useState } from 'react';
import clsx from 'clsx';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { isLocal } from '@/lib/config/network';
import type { OrderRequest, usePlaceOrder } from '@/lib/hooks/usePlaceOrder';
import { isTermsDeclined } from '@/lib/hooks/useTermsAcceptance';
import type { Market } from '@/lib/types/market';
import { formatUsdValue } from '@/lib/utils/format';

import styles from './OrderForm.module.scss';

type Status = { tone: 'ok' | 'error'; text: string } | null;

type Props = {
  vault: Address;
  orders: ReturnType<typeof usePlaceOrder>;
  market: Market;
  coin: string;
  isBuy: boolean;
  isLeader: boolean;
  /** The order to send, or null while it cannot be sent. */
  order: OrderRequest | null;
  /** Margin the order needs against the free margin, when it is short. */
  shortfall: { need: number; free: number } | null;
  onStatus: (status: Status) => void;
  /** The order went out to the exchange: the size field is cleared. */
  onSent: () => void;
};

/** The submit button (or Enable trading in strict mode) and what it sends. */
const OrderActions: React.FC<Props> = ({
  vault,
  orders,
  market,
  coin,
  isBuy,
  isLeader,
  order,
  shortfall,
  onStatus,
  onSent,
}) => {
  const t = useTranslations('OrderForm');
  const queryClient = useQueryClient();
  const { actions, strict } = orders;
  const [busy, setBusy] = useState(false);

  // Strict mode, for the leader: no orders until the trading key is set (Enable trading).
  const needsTradingKey = strict && isLeader && !orders.traderKey.active;
  const enableTrading = async () => {
    setBusy(true);
    onStatus(null);
    try {
      if (!(await orders.traderKey.enable())) throw new Error(actions.lastError() ?? t('failed'));
    } catch (error) {
      if (isTermsDeclined(error)) return;
      onStatus({ tone: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!order) return;
    onStatus(null);
    setBusy(true);
    try {
      const outcome = await orders.place(order);
      // Show the result now rather than at the next poll: the account and fills are read again at once.
      void queryClient.invalidateQueries({ queryKey: ['core-account', vault] });
      void queryClient.invalidateQueries({ queryKey: ['fills', vault] });
      onStatus({
        tone: 'ok',
        text:
          outcome.kind === 'filled'
            ? t('filled', { size: outcome.size, price: outcome.price })
            : outcome.kind === 'resting'
              ? t('resting')
              : outcome.kind === 'sentStrict'
                ? t('sentStrict')
                : isLocal
                  ? t('sentLocal')
                  : t('waiting'),
      });
      if (outcome.kind !== 'sentStrict') onSent();
    } catch (error) {
      if (isTermsDeclined(error)) return;
      onStatus({ tone: 'error', text: error instanceof Error ? error.message : t('failed') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {needsTradingKey ? (
        // Strict mode: the trading key first (one transaction), then orders go without a wallet prompt.
        <button
          type="button"
          className={styles.submit}
          disabled={busy}
          onClick={enableTrading}
        >
          {busy ? t('enablingTrading') : t('enableTrading')}
        </button>
      ) : (
        <button
          type="button"
          className={clsx(styles.submit, isBuy ? styles.submitBuy : styles.submitSell)}
          disabled={busy || !order || !orders.ready}
          onClick={submit}
        >
          {busy
            ? t('sending')
            : market.kind === 'perp'
              ? t(isBuy ? 'submitLong' : 'submitShort', { coin })
              : t(isBuy ? 'submitBuy' : 'submitSell', { coin: market.label })}
        </button>
      )}
      {needsTradingKey ? <p className={styles.blocked}>{t('enableTradingHint')}</p> : null}

      {shortfall ? (
        <p className={styles.blocked}>
          {t('noMargin', { need: formatUsdValue(shortfall.need), free: formatUsdValue(shortfall.free) })}
        </p>
      ) : null}
    </>
  );
};

export default OrderActions;
