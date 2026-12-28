'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import { useMids } from '@/lib/hooks/useMarketData';
import { useMarkets } from '@/lib/hooks/useMarkets';
import type { CoreAccountView } from '@/lib/types/core';
import { formatPrice, formatUsdValue, NUMBER_LOCALE } from '@/lib/utils/format';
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
  const tokens = spot.filter((b) => b.coin !== 'USDC' && b.total > 0);
  const spotCoin = (token: string) => markets?.find((m) => m.kind === 'spot' && m.label === `${token}/USDC`)?.coin;
  const label = (coin: string) => markets?.find((m) => m.coin === coin)?.label ?? coin;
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
                  const coin = spotCoin(b.coin);
                  const mid = coin ? Number(mids[coin]) : NaN;
                  return (
                    <tr key={b.coin}>
                      <td>{b.coin}</td>
                      <td className={styles.n}>
                        {b.total.toLocaleString(NUMBER_LOCALE, { maximumFractionDigits: 6 })}
                      </td>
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
          <div className={styles.tw}>
            <table className={styles.tbl}>
              <thead>
                <tr>
                  <th>{t('pos.market')}</th>
                  <th>{t('pos.side')}</th>
                  <th className={styles.n}>{t('pos.price')}</th>
                  <th className={styles.n}>{t('pos.size')}</th>
                  <th className={styles.n}>{t('pos.notional')}</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.oid}>
                    <td>{label(o.coin)}</td>
                    <td className={o.side === 'B' ? styles.up : styles.dn}>
                      {o.side === 'B' ? t('pos.buy') : t('pos.sell')}
                    </td>
                    <td className={styles.n}>{formatPrice(Number(o.limitPx))}</td>
                    <td className={styles.n}>{o.sz}</td>
                    <td className={styles.n}>{formatUsdValue(Number(o.limitPx) * Number(o.sz))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </>
  );
};

export default HoldingsTables;
