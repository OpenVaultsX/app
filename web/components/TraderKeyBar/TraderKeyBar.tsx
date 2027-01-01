'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import type { TraderKey } from '@/lib/hooks/useTraderKey';
import { TRADER_GAS_HYPE } from '@/lib/config/constants';
import { formatDay } from '@/lib/utils/format';
import Button from '@/ui/Button/Button';

import styles from './TraderKeyBar.module.scss';
import { hype, useTraderKeyBar } from './useTraderKeyBar';

/**
 * Strict mode, for the leader: one transaction turns on the trading key, after which orders go without a wallet
 * prompt. Says what an order costs in HyperEVM gas next to Hyperliquid's own fee, and how many orders the key's HYPE
 * still pays for.
 */
const TraderKeyBar: React.FC<{ traderKey: TraderKey; hypeUsd: number | null }> = ({ traderKey, hypeUsd }) => {
  const t = useTranslations('TraderKey');
  const vm = useTraderKeyBar(traderKey, hypeUsd);

  return (
    <div className={styles.bar}>
      <p className={styles.text}>
        {traderKey.active
          ? t('on', {
              orders: traderKey.ordersLeft ?? 0,
              until: formatDay(traderKey.expiry),
            })
          : t('off')}{' '}
        {vm.cost ? t('cost', { cost: vm.cost, fee: vm.fee }) : null}
      </p>
      <div className={styles.actions}>
        {traderKey.active ? (
          <>
            {vm.low ? (
              <Button
                size="small"
                disabled={vm.busy}
                onClick={vm.topUp}
              >
                {t('topUp', { amount: hype(TRADER_GAS_HYPE) })}
              </Button>
            ) : null}
            <Button
              size="small"
              theme="secondary"
              disabled={vm.busy}
              onClick={vm.disable}
            >
              {t('disable')}
            </Button>
          </>
        ) : (
          <Button
            size="small"
            disabled={vm.busy}
            onClick={vm.enable}
          >
            {t('enable')}
          </Button>
        )}
      </div>
      {vm.error ? <p className={styles.error}>{vm.error}</p> : null}
    </div>
  );
};

export default TraderKeyBar;
