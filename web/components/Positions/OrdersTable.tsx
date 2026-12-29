'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { useMarkets } from '@/lib/hooks/useMarkets';
import type { CoreOrderView } from '@/lib/types/core';
import { formatCoinAmount, formatDateTime, formatPrice, formatUsdValue } from '@/lib/utils/format';

import styles from './Positions.module.scss';

/** A column a page adds after the shared ones (the terminal's cancel button, Cancel all in its header). */
export type OrderColumn = {
  key: string;
  head: React.ReactNode;
  cell: (order: CoreOrderView) => React.ReactNode;
  /** The cell's class beyond the table's own. */
  className?: string;
};

type Props = {
  orders: readonly CoreOrderView[];
  /** The order's time, type, original size, reduce-only flag and trigger (the terminal); the vault page shows the
   *  five columns that say what rests where. */
  detail?: boolean;
  /** The market becomes a button that calls this (the terminal picks the market). */
  onPickCoin?: (coin: string) => void;
  /** Columns after the shared ones. */
  extra?: readonly OrderColumn[];
  /** Inside a dense panel (the terminal): a sticky header, the panel's side padding, shorter rows. */
  dense?: boolean;
};

/**
 * The one table of resting orders, under the positions it belongs with: the vault page and the terminal show the same
 * rows in the positions table's columns order (Hyperliquid's): market marked by its side, direction, size, value,
 * price. A perp order reads Long / Short, a reduce-only one Close Long / Close Short; a spot order Buy / Sell, its
 * market the pair's name.
 */
const OrdersTable: React.FC<Props> = ({ orders, detail, onPickCoin, extra = [], dense }) => {
  const t = useTranslations('Orders');
  const markets = useMarkets().data;
  const marketOf = (coin: string) => markets?.find((m) => m.coin === coin);
  const direction = (o: CoreOrderView, spot: boolean) => {
    const buy = o.side === 'B';
    if (spot) return t(buy ? 'buy' : 'sell');
    if (o.reduceOnly) return t(buy ? 'closeShort' : 'closeLong');
    return t(buy ? 'long' : 'short');
  };
  return (
    <div className={styles.tw}>
      <table className={clsx(styles.tbl, dense && styles.dense)}>
        <thead>
          <tr>
            {detail ? <th>{t('time')}</th> : null}
            {detail ? <th>{t('type')}</th> : null}
            <th>{t('market')}</th>
            <th>{t('direction')}</th>
            <th className={styles.n}>{t('size')}</th>
            {detail ? <th className={styles.n}>{t('origSize')}</th> : null}
            <th className={styles.n}>{t('value')}</th>
            <th className={styles.n}>{t('price')}</th>
            {detail ? <th>{t('reduceOnly')}</th> : null}
            {detail ? <th>{t('trigger')}</th> : null}
            {extra.map((c) => (
              <th
                key={c.key}
                className={c.className}
              >
                {c.head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {orders.map((o) => {
            const market = marketOf(o.coin);
            const spot = market?.kind === 'spot';
            const buy = o.side === 'B';
            // The coin as the positions table writes it; a spot pair by its name, not its "@107" key.
            const label = spot ? market.label : o.coin;
            const name = onPickCoin ? (
              <button
                type="button"
                onClick={() => onPickCoin(o.coin)}
              >
                {label}
              </button>
            ) : (
              label
            );
            return (
              <tr key={o.oid}>
                {detail ? (
                  <td className={styles.muted}>{o.timestamp === null ? '—' : formatDateTime(o.timestamp)}</td>
                ) : null}
                {detail ? <td>{o.orderType}</td> : null}
                <td className={clsx(styles.coinCell, buy ? styles.coinLong : styles.coinShort)}>{name}</td>
                <td className={buy ? styles.up : styles.dn}>{direction(o, spot)}</td>
                <td className={styles.n}>{formatCoinAmount(Number(o.sz))}</td>
                {detail ? <td className={styles.n}>{formatCoinAmount(Number(o.origSz))}</td> : null}
                <td className={styles.n}>{formatUsdValue(Number(o.limitPx) * Number(o.sz))}</td>
                <td className={styles.n}>{formatPrice(Number(o.limitPx))}</td>
                {detail ? <td>{o.reduceOnly ? t('yes') : t('no')}</td> : null}
                {detail ? <td className={styles.muted}>{o.trigger ?? '—'}</td> : null}
                {extra.map((c) => (
                  <td
                    key={c.key}
                    className={c.className}
                  >
                    {c.cell(o)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export default OrdersTable;
