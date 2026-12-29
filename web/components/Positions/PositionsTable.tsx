'use client';

import React, { useMemo, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import type { CorePositionView } from '@/lib/types/core';
import {
  formatCoinAmount,
  formatFraction,
  formatPrice,
  formatSignedFraction,
  formatSignedUsd,
  formatUsdValue,
} from '@/lib/utils/format';
import DotBar from '@/ui/DotBar/DotBar';

import { POSITION_COLUMNS, type TableVariant } from './columns';
import styles from './Positions.module.scss';

/** A position as Hyperliquid reports it; the trading details (entry, mark, liquidation, margin, funding) show where
 *  the source has them and read "—" where it does not. */
export type PositionRow = Pick<CorePositionView, 'coin' | 'dex' | 'size' | 'positionValue' | 'unrealizedPnl'> &
  Partial<
    Pick<CorePositionView, 'entryPx' | 'markPx' | 'liquidationPx' | 'leverage' | 'leverageType' | 'roe' | 'funding'>
  >;

/** A column a page adds after the shared ones (the terminal's TP/SL and its close buttons). */
export type PositionColumn<P extends PositionRow> = {
  key: string;
  /** The header; a control (Close all) may sit here. */
  head: React.ReactNode;
  cell: (position: P) => React.ReactNode;
  /** The cell's class beyond the table's own. */
  className?: string;
};

type Props<P extends PositionRow> = {
  positions: readonly P[];
  /** The coin becomes a button that calls this (the terminal picks the market). */
  onPickCoin?: (coin: string) => void;
  /** Columns after the shared ones. */
  extra?: readonly PositionColumn<P>[];
  /** `page` (the vault pages' data table) or `terminal` (the dense table of the trading screen, columns.ts). */
  variant?: TableVariant;
};

type SortKey = 'coin' | 'notional' | 'pnl';
type Column = 'market' | 'notional' | 'share' | 'pnl';
type Sort = { key: SortKey; column: Column; ascending: boolean };

const tone = (value: number | null | undefined) =>
  value == null || value === 0 ? undefined : value > 0 ? styles.up : styles.dn;

/**
 * The vault pages' table (the vault page, the Hyperliquid vault page, the studio). On every dex read (main and HIP-3;
 * the dex column shows once a HIP-3 position is open): the coin marked by its side with its leverage beside it, size,
 * notional, share of all notional, entry, mark, liquidation price, margin with its mode, funding, and the unrealized
 * PnL with the ROE under it. Any header sorts the rows (the share follows the notional); a second click turns the
 * order round.
 */
function PagePositions<P extends PositionRow>({ positions, onPickCoin, extra = [] }: Props<P>) {
  const t = useTranslations('Positions');
  const total = positions.reduce((sum, p) => sum + Math.abs(p.positionValue), 0);
  const dexes = positions.some((p) => p.dex);
  const [sort, setSort] = useState<Sort>({ key: 'notional', column: 'notional', ascending: false });
  const rows = useMemo(() => {
    const value = (p: P) =>
      sort.key === 'coin' ? p.coin : sort.key === 'pnl' ? p.unrealizedPnl : Math.abs(p.positionValue);
    return [...positions].sort((a, b) => {
      const x = value(a);
      const y = value(b);
      const order = typeof x === 'string' ? x.localeCompare(String(y)) : x - (y as number);
      return sort.ascending ? order : -order;
    });
  }, [positions, sort]);
  // The arrow shows on the header clicked; the share orders rows by the notional it follows.
  const head = (column: Column, key: SortKey, label: string, numeric: boolean) => (
    <th
      className={clsx(numeric && styles.n, styles.sortable)}
      aria-sort={sort.column === column ? (sort.ascending ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        onClick={() => setSort({ key, column, ascending: sort.column === column ? !sort.ascending : key === 'coin' })}
      >
        {label}
      </button>
    </th>
  );
  return (
    <div className={styles.tw}>
      <table className={styles.tbl}>
        <thead>
          <tr>
            {head('market', 'coin', t('market'), false)}
            {dexes ? <th>{t('dex')}</th> : null}
            <th className={styles.n}>{t('size')}</th>
            {head('notional', 'notional', t('notional'), true)}
            {head('share', 'notional', t('share'), false)}
            <th className={styles.n}>{t('entry')}</th>
            <th className={styles.n}>{t('mark')}</th>
            <th className={styles.n}>{t('liquidation')}</th>
            <th className={styles.n}>{t('margin')}</th>
            <th className={styles.n}>{t('funding')}</th>
            {head('pnl', 'pnl', t('pnl'), true)}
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
          {rows.map((p) => {
            const notional = Math.abs(p.positionValue);
            const share = total ? notional / total : 0;
            const long = p.size > 0;
            const name = onPickCoin ? (
              <button
                type="button"
                onClick={() => onPickCoin(p.coin)}
              >
                {p.coin}
              </button>
            ) : (
              p.coin
            );
            return (
              <tr key={p.coin}>
                {/* As on Hyperliquid: the coin marked by its side's colour, its leverage beside it. */}
                <td className={clsx(styles.coinCell, long ? styles.coinLong : styles.coinShort)}>
                  {name}
                  {p.leverage ? <span className={styles.lev}>{`${p.leverage}x`}</span> : null}
                </td>
                {dexes ? <td>{p.dex ?? t('mainDex')}</td> : null}
                <td className={clsx(styles.n, long ? styles.up : styles.dn)}>{formatCoinAmount(Math.abs(p.size))}</td>
                <td className={styles.n}>{formatUsdValue(notional)}</td>
                <td>
                  <div className={styles.dcell}>
                    <DotBar
                      value={notional}
                      max={total || 1}
                      tone={long ? 'up' : 'down'}
                      label={t('shareLabel', { coin: p.coin })}
                      text={t('shareText', { pct: formatFraction(share, 0) })}
                    />
                    <span className={styles.num}>{formatFraction(share, 0)}</span>
                  </div>
                </td>
                <td className={styles.n}>{p.entryPx ? formatPrice(p.entryPx) : '—'}</td>
                <td className={styles.n}>{p.markPx ? formatPrice(p.markPx) : '—'}</td>
                <td className={styles.n}>{p.liquidationPx ? formatPrice(p.liquidationPx) : '—'}</td>
                <td className={styles.n}>
                  {p.leverage ? formatUsdValue(notional / p.leverage) : '—'}
                  {p.leverageType ? (
                    <span className={styles.sub}>{t(p.leverageType === 'cross' ? 'cross' : 'isolated')}</span>
                  ) : null}
                </td>
                <td className={clsx(styles.n, tone(p.funding))}>
                  {p.funding != null ? formatSignedUsd(p.funding) : '—'}
                </td>
                <td className={clsx(styles.n, tone(p.unrealizedPnl))}>
                  {formatSignedUsd(p.unrealizedPnl)}
                  {p.roe != null ? <span className={styles.sub}>{formatSignedFraction(p.roe, 1)}</span> : null}
                </td>
                {extra.map((c) => (
                  <td
                    key={c.key}
                    className={c.className}
                  >
                    {c.cell(p)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * The terminal's table, as Hyperliquid lays its own out: dense, calm, every figure on one line in the account's
 * order. The coin is a button with its side's edge and its leverage beside it; size as "0.415 BTC" in the side's
 * colour; position value, entry and mark price; PnL with the ROE in brackets; liquidation price; margin with its
 * mode in brackets; funding. The header stays while the panel scrolls, so the table stands in the panel itself.
 */
function TerminalPositions<P extends PositionRow>({ positions, onPickCoin, extra = [] }: Props<P>) {
  const t = useTranslations('Positions');
  return (
    <table className={styles.terminal}>
      <thead>
        <tr>
          {POSITION_COLUMNS.terminal.map((key) => (
            <th key={key}>{t(key)}</th>
          ))}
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
        {positions.map((p) => {
          const long = p.size > 0;
          return (
            <tr key={p.coin}>
              <td>
                <button
                  type="button"
                  className={clsx(styles.coin, long ? styles.edgeLong : styles.edgeShort)}
                  onClick={() => onPickCoin?.(p.coin)}
                >
                  {p.coin} {p.leverage ? <span>{`${p.leverage}x`}</span> : null}
                </button>
              </td>
              <td className={long ? styles.up : styles.dn}>
                {formatCoinAmount(p.size, 4)} {p.coin}
              </td>
              <td>{formatUsdValue(p.positionValue)}</td>
              <td>{p.entryPx ? formatPrice(p.entryPx) : '—'}</td>
              <td>{p.markPx ? formatPrice(p.markPx) : '—'}</td>
              <td className={p.unrealizedPnl >= 0 ? styles.up : styles.dn}>
                {formatSignedUsd(p.unrealizedPnl)} {p.roe != null ? <span>({formatFraction(p.roe, 1)})</span> : null}
              </td>
              <td>{p.liquidationPx ? formatPrice(p.liquidationPx) : '—'}</td>
              <td>
                {formatUsdValue(p.positionValue / (p.leverage || 1))}{' '}
                {p.leverageType ? (
                  <span className={styles.muted}>{t(p.leverageType === 'cross' ? 'cross' : 'isolated')}</span>
                ) : null}
              </td>
              <td className={p.funding == null ? undefined : p.funding >= 0 ? styles.up : styles.dn}>
                {p.funding == null ? '—' : formatUsdValue(p.funding)}
              </td>
              {extra.map((c) => (
                <td
                  key={c.key}
                  className={c.className}
                >
                  {c.cell(p)}
                </td>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** The one table of open positions, in the look of the page it stands on (columns.ts). */
function PositionsTable<P extends PositionRow>({ variant = 'page', ...props }: Props<P>) {
  return variant === 'terminal' ? <TerminalPositions {...props} /> : <PagePositions {...props} />;
}

export default PositionsTable;
