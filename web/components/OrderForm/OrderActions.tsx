'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import type { OrderGrouping, OrderRequest, TwapRequest, usePlaceOrder } from '@/lib/hooks/usePlaceOrder';
import type { Market } from '@/lib/types/market';
import { formatUsdValue } from '@/lib/utils/format';

import styles from './OrderForm.module.scss';
import { useOrderActions } from './useOrderActions';
import type { Status } from './useOrderForm';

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
  const vm = useOrderActions({ vault, orders, isLeader, request, onStatus, onSent });
  const { busy, needsTradingKey } = vm;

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
          onClick={vm.enableTrading}
        >
          {busy ? t('enablingTrading') : t('enableTrading')}
        </button>
      ) : (
        <button
          type="button"
          className={clsx(styles.submit, isBuy ? styles.submitBuy : styles.submitSell)}
          disabled={!vm.canSubmit}
          onClick={vm.submit}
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
