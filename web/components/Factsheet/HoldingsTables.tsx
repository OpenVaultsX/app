'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import OrdersTable from '@/components/Positions/OrdersTable';
import { useMids } from '@/lib/hooks/useMarketData';
import { useMarkets } from '@/lib/hooks/useMarkets';
import type { CoreAccountView } from '@/lib/types/core';
import { formatCoinAmount, formatUsdValue } from '@/lib/utils/format';
import InfoTip from '@/ui/InfoTip/InfoTip';

import styles from './Factsheet.module.scss';

type Props = {
  spot: CoreAccountView['spot'];
  orders: CoreAccountView['openOrders'];
};

/** Spot tokens (USDC aside) and resting orders of the vault's HyperCore account, under its perp positions. */
const HoldingsTables: React.FC<Props> = ({ spot, orders }) => {
  const t = useTranslations('Factsheet');
  const mids = useMids();
  const markets = useMarkets().data;
  // The spot tokens (USDC aside), each priced at its /USDC market's mid; NaN where the market is not known.
  const tokens = spot.filter((b) => b.coin !== 'USDC' && b.total > 0);
  const midOf = (token: string) => {
    const coin = markets?.find((m) => m.kind === 'spot' && m.label === `${token}/USDC`)?.coin;
    return coin ? Number(mids[coin]) : NaN;
  };
  return (
    <>
      {tokens.length ? (
        <>
          <h4>
            {t('pos.tokens')} <InfoTip label={t('pos.tokensAbout')}>{t('pos.tokensNote')}</InfoTip>
          </h4>
          <div className={styles.tw}>
            <table className={styles.tbl}>
              <thead>
                <tr>
                  <th>{t('pos.token')}</th>
                  <th className={styles.n}>{t('pos.amount')}</th>
                  <th className={styles.n}>{t('pos.value')}</th>
                  <th className={styles.n}>{t('pos.cost')}</th>
                </tr>
              </thead>
              <tbody>
                {tokens.map((b) => {
                  const mid = midOf(b.coin);
                  return (
                    <tr key={b.coin}>
                      <td>{b.coin}</td>
                      <td className={styles.n}>{formatCoinAmount(b.total)}</td>
                      <td className={styles.n}>{Number.isFinite(mid) ? formatUsdValue(b.total * mid) : '—'}</td>
                      <td className={styles.n}>{b.entryNtl == null ? '—' : formatUsdValue(b.entryNtl)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
      {orders.length ? (
        <>
          <h4>{t('pos.orders', { count: orders.length })}</h4>
          <OrdersTable orders={orders} />
        </>
      ) : null}
    </>
  );
};

export default HoldingsTables;
