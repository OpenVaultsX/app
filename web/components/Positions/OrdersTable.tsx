'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { useMarkets } from '@/lib/hooks/useMarkets';
import type { CoreOrderView } from '@/lib/types/core';
import { formatCoinAmount, formatDateTime, formatPrice, formatUsdValue } from '@/lib/utils/format';

import { ORDER_COLUMNS, type TableVariant } from './columns';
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
  /** The market becomes a button that calls this (the terminal picks the market). */
  onPickCoin?: (coin: string) => void;
  /** Columns after the shared ones. */
  extra?: readonly OrderColumn[];
  /** `page`: the five columns that say what rests where, in the positions table's style. `terminal`: the dense table
   *  of the trading screen with the order's time, type, original size, reduce-only flag and trigger (columns.ts). */
  variant?: TableVariant;
};

/**
 * The one table of resting orders, under the positions it belongs with: market marked by its side, direction, size,
 * value, price (Hyperliquid's order). A perp order reads Long / Short, a reduce-only one Close Long / Close Short; a
 * spot order Buy / Sell, its market the pair's name.
 */
const OrdersTable: React.FC<Props> = ({ orders, onPickCoin, extra = [], variant = 'page' }) => {
  const t = useTranslations('Orders');
  const markets = useMarkets().data;
  const marketOf = (coin: string) => markets?.find((m) => m.coin === coin);
  const direction = (o: CoreOrderView, spot: boolean) => {
    const buy = o.side === 'B';
    if (spot) return t(buy ? 'buy' : 'sell');
    if (o.reduceOnly) return t(buy ? 'closeShort' : 'closeLong');
    return t(buy ? 'long' : 'short');
  };
  const terminal = variant === 'terminal';
  const extraHeads = extra.map((c) => (
    <th
      key={c.key}
      className={c.className}
    >
      {c.head}
    </th>
  ));
  const extraCells = (o: CoreOrderView) =>
    extra.map((c) => (
      <td
        key={c.key}
        className={c.className}
      >
        {c.cell(o)}
      </td>
    ));

  if (terminal) {
    return (
      <table className={styles.terminal}>
        <thead>
          <tr>
            {ORDER_COLUMNS.terminal.map((key) => (
              <th key={key}>{t(key)}</th>
            ))}
            {extraHeads}
          </tr>
        </thead>
        <tbody>
          {orders.map((o) => {
            const market = marketOf(o.coin);
            const spot = market?.kind === 'spot';
            const buy = o.side === 'B';
            return (
              <tr key={o.oid}>
                <td className={styles.muted}>{o.timestamp === null ? '—' : formatDateTime(o.timestamp)}</td>
                <td>{o.orderType}</td>
                <td>
                  <button
                    type="button"
                    className={clsx(styles.coin, buy ? styles.edgeLong : styles.edgeShort)}
                    onClick={() => onPickCoin?.(o.coin)}
                  >
                    {spot ? market.label : o.coin}
                  </button>
                </td>
                <td className={buy ? styles.up : styles.dn}>{direction(o, spot)}</td>
                <td>{formatCoinAmount(Number(o.sz), 4)}</td>
                <td>{formatCoinAmount(Number(o.origSz), 4)}</td>
                <td>{formatUsdValue(Number(o.limitPx) * Number(o.sz))}</td>
                <td>{formatPrice(Number(o.limitPx))}</td>
                <td>{o.reduceOnly ? t('yes') : t('no')}</td>
                <td className={styles.muted}>{o.trigger ?? '—'}</td>
                {extraCells(o)}
              </tr>
            );
          })}
        </tbody>
      </table>
    );
  }

  return (
    <div className={styles.tw}>
      <table className={styles.tbl}>
        <thead>
          <tr>
            <th>{t('market')}</th>
            <th>{t('direction')}</th>
            <th className={styles.n}>{t('size')}</th>
            <th className={styles.n}>{t('value')}</th>
            <th className={styles.n}>{t('price')}</th>
            {extraHeads}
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
                <td className={clsx(styles.coinCell, buy ? styles.coinLong : styles.coinShort)}>{name}</td>
                <td className={buy ? styles.up : styles.dn}>{direction(o, spot)}</td>
                <td className={styles.n}>{formatCoinAmount(Number(o.sz))}</td>
                <td className={styles.n}>{formatUsdValue(Number(o.limitPx) * Number(o.sz))}</td>
                <td className={styles.n}>{formatPrice(Number(o.limitPx))}</td>
                {extraCells(o)}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export default OrdersTable;
