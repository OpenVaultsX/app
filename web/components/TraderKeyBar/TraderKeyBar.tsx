'use client';

import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatEther } from 'viem';

import type { TraderKey } from '@/lib/hooks/useTraderKey';
import { TRADER_GAS_HYPE, TRADER_LOW_ORDERS } from '@/lib/config/constants';
import { isTermsDeclined } from '@/lib/hooks/useTermsAcceptance';
import { HL_TAKER_FEE_PCT } from '@/lib/vaults/math';
import Button from '@/ui/Button/Button';

import styles from './TraderKeyBar.module.scss';
import { DATE_LOCALE, formatUsdValue } from '@/lib/utils/format';

/** Gas costs are often under a cent: show those to one significant figure. */
const gasUsd = (value: number) => (value < 0.01 ? `$${value.toPrecision(1)}` : formatUsdValue(value));

const hype = (wei: bigint) => `${Number(formatEther(wei)).toPrecision(2)} HYPE`;

/**
 * Strict mode, for the leader: one transaction turns on the trading key, after which orders go without a wallet
 * prompt. Says what an order costs in HyperEVM gas next to Hyperliquid's own fee, and how many orders the key's HYPE
 * still pays for.
 */
const TraderKeyBar: React.FC<{ traderKey: TraderKey; hypeUsd: number | null }> = ({ traderKey, hypeUsd }) => {
  const t = useTranslations('TraderKey');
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

  return (
    <div className={styles.bar}>
      <p className={styles.text}>
        {traderKey.active
          ? t('on', {
              orders: traderKey.ordersLeft ?? 0,
              until: new Date(traderKey.expiry * 1000).toLocaleDateString(DATE_LOCALE, {
                day: 'numeric',
                month: 'short',
              }),
            })
          : t('off')}{' '}
        {cost ? t('cost', { cost, fee }) : null}
      </p>
      <div className={styles.actions}>
        {traderKey.active ? (
          <>
            {low ? (
              <Button
                size="small"
                disabled={busy}
                onClick={run(traderKey.topUp)}
              >
                {t('topUp', { amount: hype(TRADER_GAS_HYPE) })}
              </Button>
            ) : null}
            <Button
              size="small"
              theme="secondary"
              disabled={busy}
              onClick={run(traderKey.disable)}
            >
              {t('disable')}
            </Button>
          </>
        ) : (
          <Button
            size="small"
            disabled={busy}
            onClick={run(traderKey.enable)}
          >
            {t('enable')}
          </Button>
        )}
      </div>
      {error ? <p className={styles.error}>{error}</p> : null}
    </div>
  );
};

export default TraderKeyBar;
