'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import type { usePlaceOrder } from '@/lib/hooks/usePlaceOrder';
import { isTermsDeclined } from '@/lib/hooks/useTermsAcceptance';

import type { TicketRequest } from './OrderActions';
import type { Status } from './useOrderForm';

type Args = {
  vault: Address;
  orders: ReturnType<typeof usePlaceOrder>;
  isLeader: boolean;
  request: TicketRequest | null;
  onStatus: (status: Status) => void;
  onSent: () => void;
};

/** Sends the ticket's request (or enables the trading key first, in strict mode) and says how it went. */
export function useOrderActions({ vault, orders, isLeader, request, onStatus, onSent }: Args) {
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

  return {
    busy,
    needsTradingKey,
    canSubmit: !busy && Boolean(request) && orders.ready,
    enableTrading: () => void enableTrading(),
    submit: () => void submit(),
  };
}
