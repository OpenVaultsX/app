'use client';

import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { vaultHref } from '@/components/AppShell/appPaths';
import { ModeTag } from '@/components/VaultBits/VaultBits';
import VaultName from '@/components/VaultBits/VaultName';
import { Link, useRouter } from '@/i18n/routing';
import type { TradeRow } from '@/lib/data';
import { useNarrow } from '@/lib/hooks/useNarrow';
import { formatAge, formatCompactUsd, formatFraction, formatPrice, formatSignedUsd } from '@/lib/utils/format';
import type { VaultStats } from '@/lib/vaults/stats';

import styles from './Trades.module.scss';

/**
 * Trades as a table (the Discover feed and a vault page's trade list share it): time, vault, trade, coin, size,
 * notional, average price, PnL and share of the vault, in the Discover table's own geometry (36 px header, 44 px
 * rows). On phones
 * two lines per row. `rows` null is loading: `limit` skeleton rows keep the height; an empty list keeps it too, with
 * `emptyText` on one line, so a feed never changes height as rows come and go. New rows enter at the top with a
 * one-second tint (none under reduced motion), nothing slides.
 */
type Props = {
  rows: TradeRow[] | null;
  /** Rows the block is laid out for (the skeleton). */
  limit: number;
  /** The vault column and the row link to the vault page (off on the vault's own page). */
  showVault?: boolean;
  /** The Discover column: the coin in the trade cell, no size, average price or share. */
  compact?: boolean;
  /** The listed vaults by lower-case address: the leader mark and the link; rows of other vaults are left out. */
  stats?: Map<string, VaultStats>;
  emptyText: string;
  /** Unix seconds, re-rendered by the caller's ticker. */
  now: number;
};

/** Unix seconds, ticking every 10 s: the relative times re-render together, from one clock per block. */
export function useTradesClock(): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 10_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/** The trade's label: open, close, flip by side; the three others by class. */
export function tradeLabelKey(t: Pick<TradeRow, 'class' | 'side'>): string {
  switch (t.class) {
    case 'open':
      return t.side === 'B' ? 'openLong' : 'openShort';
    case 'close':
      return t.side === 'A' ? 'closeLong' : 'closeShort';
    case 'flip':
      return t.side === 'B' ? 'flipLong' : 'flipShort';
    case 'liquidation':
      return 'liquidated';
    case 'adl':
      return 'adl';
    case 'settlement':
      return 'settlement';
  }
}

/** Coloured by side (buys up, sells down) as the terminal's trade history; a liquidation or ADL in the warning colour. */
const toneOf = (t: Pick<TradeRow, 'class' | 'side'>) =>
  t.class === 'liquidation' || t.class === 'adl' ? styles.warn : t.side === 'B' ? styles.up : styles.dn;

const pnlTone = (pnl: number | null) => (pnl === null || pnl === 0 ? undefined : pnl > 0 ? styles.up : styles.dn);

/** notional ÷ TVL: a share of the vault below 1 ("3.1%"), leverage at or above it ("2.5×"); "—" while unknown. */
export const formatShare = (fraction: number | null): string =>
  fraction === null ? '—' : fraction >= 1 ? `${fraction.toFixed(1)}×` : formatFraction(fraction, 1);

/** Ids seen in an earlier render: a row not among them is new and gets the tint. */
function useFresh(rows: TradeRow[] | null): Set<string> {
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    if (!rows) return;
    const ids = new Set(rows.map((r) => r.id));
    if (seen.current) {
      const added = new Set([...ids].filter((id) => !seen.current!.has(id)));
      seen.current = ids;
      if (!added.size) return;
      setFresh(added);
      const t = setTimeout(() => setFresh(new Set()), 1200);
      return () => clearTimeout(t);
    }
    seen.current = ids;
  }, [rows]);
  return fresh;
}

const TradesTable: React.FC<Props> = ({ rows, limit, showVault = true, compact, stats, emptyText, now }) => {
  const t = useTranslations('Trades');
  const router = useRouter();
  const narrow = useNarrow();
  const fresh = useFresh(rows);
  const shown = rows;
  // The compact block (a narrow column on Discover) folds the coin into the trade cell and leaves the share out.
  const columns = (showVault ? 1 : 0) + (compact ? 4 : 8);

  const label = (r: TradeRow) => (
    <>
      <span className={toneOf(r)}>{t(`label.${tradeLabelKey(r)}`)}</span>
      {r.liquidation && !r.liquidation.vaultLiquidated ? <small className={styles.mark}>{t('liq')}</small> : null}
      {r.twap ? <small className={styles.mark}>{t('twap')}</small> : null}
    </>
  );
  const age = (r: TradeRow) =>
    r.time ? (
      <time
        dateTime={new Date(r.time * 1000).toISOString()}
        title={new Date(r.time * 1000).toISOString()}
      >
        {formatAge(now - r.time)}
      </time>
    ) : (
      '—'
    );
  const pnl = (r: TradeRow) =>
    r.closedPnl === null ? '—' : formatSignedUsd(r.closedPnl, Math.abs(r.closedPnl) >= 100_000);
  const vaultOf = (r: TradeRow) => stats?.get(r.vault.toLowerCase());
  const hrefOf = (r: TradeRow) => vaultHref({ address: r.vault, mode: r.vaultKind });
  const nameOf = (r: TradeRow) => vaultOf(r)?.name ?? r.vaultName ?? r.vault;

  if (narrow) {
    return (
      <ul className={styles.list}>
        {shown === null
          ? Array.from({ length: limit }, (_, i) => (
              <li
                key={i}
                className={styles.skRow}
              >
                <span className={styles.sk} />
                <span className={clsx(styles.sk, styles.skShort)} />
              </li>
            ))
          : null}
        {shown && shown.length === 0 ? <li className={styles.empty}>{emptyText}</li> : null}
        {shown?.map((r) => {
          const inner = (
            <>
              <span className={styles.l1}>
                <span className={styles.lbl}>
                  {label(r)} <span className={styles.coin}>{r.coin}</span>
                </span>
                <span className={clsx(styles.n, r.partial && styles.part)}>{formatCompactUsd(r.notionalUsd)}</span>
                <span className={clsx(styles.n, pnlTone(r.closedPnl))}>{pnl(r)}</span>
              </span>
              <span className={styles.l2}>
                {showVault ? <span className={styles.who}>{nameOf(r)}</span> : null}
                {age(r)}
                <span>{r.fraction === null ? '—' : t('shareOf', { share: formatShare(r.fraction) })}</span>
              </span>
            </>
          );
          return (
            <li
              key={r.id}
              className={clsx(fresh.has(r.id) && styles.fresh)}
            >
              {showVault ? <Link href={hrefOf(r)}>{inner}</Link> : <span className={styles.plain}>{inner}</span>}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <div className={styles.tw}>
      <table className={clsx(styles.tbl, compact && styles.compact)}>
        <thead>
          <tr>
            <th
              scope="col"
              className={styles.n}
            >
              {t('time')}
            </th>
            {showVault ? <th scope="col">{t('vault')}</th> : null}
            <th scope="col">{t('trade')}</th>
            {compact ? null : <th scope="col">{t('coin')}</th>}
            {compact ? null : (
              <th
                scope="col"
                className={styles.n}
              >
                {t('size')}
              </th>
            )}
            <th
              scope="col"
              className={styles.n}
            >
              {t('notional')}
            </th>
            {compact ? null : (
              <th
                scope="col"
                className={styles.n}
              >
                {t('avgPx')}
              </th>
            )}
            <th
              scope="col"
              className={styles.n}
            >
              {t('pnl')}
            </th>
            {compact ? null : (
              <th
                scope="col"
                className={styles.n}
                title={t('shareHint')}
              >
                {t('share')}
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {shown === null
            ? Array.from({ length: limit }, (_, i) => (
                <tr key={i}>
                  <td colSpan={columns}>
                    <span className={styles.sk} />
                  </td>
                </tr>
              ))
            : null}
          {shown && shown.length === 0 ? (
            <tr>
              <td
                colSpan={columns}
                className={styles.empty}
              >
                {emptyText}
              </td>
            </tr>
          ) : null}
          {shown?.map((r) => {
            const v = vaultOf(r);
            return (
              <tr
                key={r.id}
                className={clsx(showVault && styles.click, fresh.has(r.id) && styles.fresh)}
                onClick={showVault ? () => router.push(hrefOf(r)) : undefined}
              >
                <td className={styles.n}>{age(r)}</td>
                {showVault ? (
                  <td>
                    <VaultName
                      vault={{
                        address: r.vault,
                        name: nameOf(r),
                        month: v?.month ?? null,
                        leader: v?.leader,
                        profile: v?.profile,
                      }}
                      href={hrefOf(r)}
                      mark={v ? 'leader' : 'none'}
                      beside={compact ? null : <ModeTag vault={{ mode: r.vaultKind }} />}
                      className={styles.vn}
                    />
                  </td>
                ) : null}
                <td className={styles.lbl}>
                  {label(r)}
                  {compact ? <span className={styles.coin}> {r.coin}</span> : null}
                </td>
                {compact ? null : <td className={styles.coin}>{r.coin}</td>}
                {compact ? null : <td className={clsx(styles.n, r.partial && styles.part)}>{formatPrice(r.sz)}</td>}
                <td className={clsx(styles.n, r.partial && styles.part)}>{formatCompactUsd(r.notionalUsd)}</td>
                {compact ? null : <td className={styles.n}>{formatPrice(r.avgPx)}</td>}
                <td className={clsx(styles.n, pnlTone(r.closedPnl))}>{pnl(r)}</td>
                {compact ? null : <td className={styles.n}>{formatShare(r.fraction)}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export default TradesTable;
