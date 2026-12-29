'use client';

import React, { useMemo, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import type { CorePositionView } from '@/lib/types/core';
import { formatFraction, formatPrice, formatSignedFraction, formatSignedUsd, formatUsdValue } from '@/lib/utils/format';
import DotBar from '@/ui/DotBar/DotBar';

import styles from './Factsheet.module.scss';

type Props = {
  /** The position as Hyperliquid reports it; the trading details (entry, mark, liquidation, margin, funding) show
   *  where the source has them and read "—" where it does not. */
  positions: readonly (Pick<CorePositionView, 'coin' | 'dex' | 'size' | 'positionValue' | 'unrealizedPnl'> &
    Partial<
      Pick<CorePositionView, 'entryPx' | 'markPx' | 'liquidationPx' | 'leverage' | 'leverageType' | 'roe' | 'funding'>
    >)[];
};

type SortKey = 'coin' | 'notional' | 'pnl';
type Column = 'market' | 'notional' | 'share' | 'pnl';
type Sort = { key: SortKey; column: Column; ascending: boolean };

/** Open positions on a factsheet, on every dex read (main and HIP-3; the dex column shows once a HIP-3 position is
 *  open): the coin marked by its side, notional, share of all notional, exposure in times the vault, and PnL. Any
 *  header sorts the rows (share and exposure follow the notional); a second click turns the order round. */
const PositionsTable: React.FC<Props> = ({ positions }) => {
  const t = useTranslations('Factsheet');
  const total = positions.reduce((sum, p) => sum + Math.abs(p.positionValue), 0);
  const dexes = positions.some((p) => p.dex);
  const [sort, setSort] = useState<Sort>({ key: 'notional', column: 'notional', ascending: false });
  const rows = useMemo(() => {
    const value = (p: Props['positions'][number]) =>
      sort.key === 'coin' ? p.coin : sort.key === 'pnl' ? p.unrealizedPnl : Math.abs(p.positionValue);
    return [...positions].sort((a, b) => {
      const x = value(a);
      const y = value(b);
      const order = typeof x === 'string' ? x.localeCompare(String(y)) : x - (y as number);
      return sort.ascending ? order : -order;
    });
  }, [positions, sort]);
  // The arrow shows on the header clicked; share and exposure order rows by the notional they follow.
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
      <table className={clsx(styles.tbl, styles.ptbl)}>
        <thead>
          <tr>
            {head('market', 'coin', t('pos.market'), false)}
            {dexes ? <th>{t('pos.dex')}</th> : null}
            <th className={styles.n}>{t('pos.size')}</th>
            {head('notional', 'notional', t('pos.notional'), true)}
            {head('share', 'notional', t('pos.share'), false)}
            <th className={styles.n}>{t('pos.entry')}</th>
            <th className={styles.n}>{t('pos.mark')}</th>
            <th className={styles.n}>{t('pos.liquidation')}</th>
            <th className={styles.n}>{t('pos.margin')}</th>
            <th className={styles.n}>{t('pos.funding')}</th>
            {head('pnl', 'pnl', t('pos.pnl'), true)}
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => {
            const notional = Math.abs(p.positionValue);
            const share = total ? notional / total : 0;
            const long = p.size > 0;
            return (
              <tr key={p.coin}>
                {/* As on Hyperliquid: the coin marked by its side's colour, the side as a tinted tag. */}
                <td className={clsx(styles.coinCell, long ? styles.coinLong : styles.coinShort)}>
                  {p.coin}
                  {p.leverage ? <span className={styles.lev}>{`${p.leverage}x`}</span> : null}
                </td>
                {dexes ? <td>{p.dex ?? t('pos.mainDex')}</td> : null}
                <td className={clsx(styles.n, long ? styles.up : styles.dn)}>
                  {Math.abs(p.size).toLocaleString('en-US', { maximumSignificantDigits: 6 })}
                </td>
                <td className={styles.n}>{formatUsdValue(notional)}</td>
                <td>
                  <div className={clsx(styles.dcell, styles.dcellTight)}>
                    <DotBar
                      value={notional}
                      max={total || 1}
                      tone={long ? 'up' : 'down'}
                      label={t('pos.shareLabel', { coin: p.coin })}
                      text={t('pos.shareText', { pct: formatFraction(share, 0) })}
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
                    <span className={styles.sub}>{t(p.leverageType === 'cross' ? 'pos.cross' : 'pos.isolated')}</span>
                  ) : null}
                </td>
                <td
                  className={clsx(
                    styles.n,
                    p.funding != null && p.funding > 0
                      ? styles.up
                      : p.funding != null && p.funding < 0
                        ? styles.dn
                        : undefined,
                  )}
                >
                  {p.funding != null ? formatSignedUsd(p.funding) : '—'}
                </td>
                <td
                  className={clsx(
                    styles.n,
                    p.unrealizedPnl > 0 ? styles.up : p.unrealizedPnl < 0 ? styles.dn : undefined,
                  )}
                >
                  {formatSignedUsd(p.unrealizedPnl)}
                  {p.roe != null ? <span className={styles.sub}>{formatSignedFraction(p.roe, 1)}</span> : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export default PositionsTable;
