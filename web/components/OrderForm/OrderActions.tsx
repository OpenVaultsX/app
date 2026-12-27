'use client';

import React, { useState } from 'react';
import clsx from 'clsx';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { isLocal } from '@/lib/config/network';
import type { OrderGrouping, OrderRequest, TwapRequest, usePlaceOrder } from '@/lib/hooks/usePlaceOrder';
import { isTermsDeclined } from '@/lib/hooks/useTermsAcceptance';
import type { Market } from '@/lib/types/market';
import { formatUsdValue } from '@/lib/utils/format';

import styles from './OrderForm.module.scss';

type Status = { tone: 'ok' | 'error'; text: string } | null;

/** What the ticket sends: one or more orders in a group (an entry with TP/SL, a scale ladder), or a TWAP. */
export type TicketRequest =
  { kind: 'orders'; orders: OrderRequest[]; grouping: OrderGrouping } | { kind: 'twap'; twap: TwapRequest };

type Props = {
  vault: Address;
  orders: ReturnType<typeof usePlaceOrder>;
  market: Market;
  coin: string;
  isBuy: boolean;
  isLeader: boolean;
  /** The request to send, or null while it cannot be sent. */
  request: TicketRequest | null;
  /** Margin the order needs against the free margin, when it is short. */
  shortfall: { need: number; free: number } | null;
  onStatus: (status: Status) => void;
  /** The request went out to the exchange: the size field is cleared. */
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
  request,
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

  const refresh = () => {
    // Show the result now rather than at the next poll: the account and fills are read again at once.
    void queryClient.invalidateQueries({ queryKey: ['core-account', vault.toLowerCase()] });
    void queryClient.invalidateQueries({ queryKey: ['fills', vault] });
  };

  const submit = async () => {
    if (!request) return;
    onStatus(null);
    setBusy(true);
    try {
      if (request.kind === 'twap') {
        await orders.twap(request.twap);
        refresh();
        onStatus({ tone: 'ok', text: t('twapStarted') });
        onSent();
        return;
      }
      const outcome = await orders.placeGroup(request.orders, request.grouping);
      refresh();
      const ladder = request.grouping === 'na' && request.orders.length > 1;
      onStatus({
        tone: 'ok',
        text: ladder
          ? t('scaleSent', { count: request.orders.length })
          : outcome.kind === 'filled'
            ? t('filled', { size: outcome.size, price: outcome.price })
            : outcome.kind === 'resting'
              ? request.orders[0].trigger
                ? t('triggerResting')
                : t('resting')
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

  const label = () => {
    if (busy) return t('sending');
    if (request?.kind === 'twap') return t('submitTwap');
    if (request?.kind === 'orders' && request.grouping === 'na' && request.orders.length > 1) {
      return t('submitScale', { count: request.orders.length });
    }
    return market.kind === 'perp'
      ? t(isBuy ? 'submitLong' : 'submitShort', { coin })
      : t(isBuy ? 'submitBuy' : 'submitSell', { coin: market.label });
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
          disabled={busy || !request || !orders.ready}
          onClick={submit}
        >
          {label()}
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
