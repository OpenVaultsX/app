'use client';

import React, { useMemo, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { vaultConstants } from '@/lib/contracts/generated/constants';
import { useAllMarketStats, type MarketRowStats } from '@/lib/hooks/useMarketData';
import type { Market } from '@/lib/types/market';
import { formatCompactUsd, formatPct, formatPrice } from '@/lib/utils/format';
import Input from '@/ui/Input/Input';
import Tabs from '@/ui/Tabs/Tabs';
import type { MarketKind } from '@/lib/hyperliquid/precision';

import styles from './MarketPicker.module.scss';

type Kind = MarketKind | 'hip3';
type SortKey = 'volume' | 'oi' | 'change' | 'name';
const MAX = Number(vaultConstants.MAX_MARKETS);
const MAJORS = ['BTC', 'ETH', 'SOL', 'HYPE'];

/** A row of the table: a market, whether the contract accepts it, and why not. */
type Row = { key: string; label: string; asset: number | null; stats?: MarketRowStats; note?: string };

/**
 * The markets a strict vault may trade, fixed at creation, in the shape of an exchange's market list: price, 24h
 * change, volume and open interest, sorted by volume. Only what the contract accepts can be ticked: perps of the main
 * dex, and spot pairs the platform allows (each priced by the oracle of the perp of the same coin). Other spot pairs
 * and HIP-3 markets are listed too, greyed out with the reason.
 */
const MarketPicker: React.FC<{
  markets: readonly Market[];
  /** Spot asset id (10000 + spot index) to the perp asset whose oracle prices it, for the pairs the platform allows. */
  allowedSpots: ReadonlyMap<number, number>;
  /** HIP-3 dex indexes the platform allows (VaultFactory.hip3Dex). */
  allowedHip3: ReadonlySet<number>;
  selected: readonly number[];
  onChange: (next: number[]) => void;
  error?: string;
}> = ({ markets, allowedSpots, allowedHip3, selected, onChange, error }) => {
  const t = useTranslations('CreateVault.marketPicker');
  const [kind, setKind] = useState<Kind>('perp');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortKey>('volume');
  const stats = useAllMarketStats(true, true);
  const byAsset = useMemo(() => new Map(markets.map((m) => [m.asset, m])), [markets]);
  const name = (asset: number) => byAsset.get(asset)?.label ?? `#${asset}`;

  const perpRows: Row[] = useMemo(
    () =>
      markets
        .filter((m) => m.kind === 'perp' && !m.dex)
        .map((m) => ({ key: `p${m.asset}`, label: m.label, asset: m.asset, stats: stats.get(m.coin) })),
    [markets, stats],
  );
  const spotRows: Row[] = useMemo(
    () =>
      markets
        .filter((m) => m.kind === 'spot')
        .map((m) => {
          const oracle = allowedSpots.get(m.asset);
          return {
            key: `s${m.asset}`,
            label: m.label,
            asset: oracle === undefined ? null : m.asset,
            stats: stats.get(m.coin),
            note: oracle === undefined ? t('spotNotAllowed') : t('pricedBy', { perp: name(oracle) }),
          };
        }),
    [markets, allowedSpots, stats, t],
  );
  const hip3Rows: Row[] = useMemo(
    () =>
      markets
        .filter((m) => m.dex)
        .map((m) => {
          const allowed = allowedHip3.has(Math.floor((m.asset - 100_000) / 10_000));
          return {
            key: `h${m.asset}`,
            label: m.label,
            asset: allowed ? m.asset : null,
            stats: stats.get(m.coin),
            note: allowed ? m.dex : t('hip3NotAllowed', { dex: m.dex ?? '' }),
          };
        }),
    [markets, allowedHip3, stats, t],
  );

  const rows = kind === 'perp' ? perpRows : kind === 'spot' ? spotRows : hip3Rows;
  const q = query.trim().toUpperCase();
  const shown = useMemo(() => {
    const filtered = q ? rows.filter((r) => r.label.toUpperCase().includes(q)) : rows;
    const value = (r: Row) =>
      sort === 'volume'
        ? (r.stats?.dayVolume ?? -1)
        : sort === 'oi'
          ? (r.stats?.openInterest ?? -1)
          : sort === 'change'
            ? r.stats && r.stats.prevDayPx > 0
              ? r.stats.markPx / r.stats.prevDayPx - 1
              : -Infinity
            : 0;
    // Markets the contract accepts first, then by the chosen column.
    return [...filtered].sort(
      (a, b) =>
        Number(b.asset !== null) - Number(a.asset !== null) ||
        (sort === 'name' ? a.label.localeCompare(b.label) : value(b) - value(a)),
    );
  }, [rows, q, sort]);

  const full = selected.length >= MAX;
  const toggle = (asset: number) =>
    onChange(selected.includes(asset) ? selected.filter((a) => a !== asset) : [...selected, asset]);
  const add = (assets: number[]) => onChange([...new Set([...selected, ...assets])].slice(0, MAX));
  const topByVolume = [...perpRows]
    .sort((a, b) => (b.stats?.dayVolume ?? 0) - (a.stats?.dayVolume ?? 0))
    .slice(0, 10)
    .map((r) => r.asset!);
  const majors = perpRows.filter((r) => MAJORS.includes(r.label.replace('-PERP', ''))).map((r) => r.asset!);

  const header = (key: SortKey, label: string) => (
    <button
      type="button"
      className={clsx(styles.sort, sort === key && styles.sorted)}
      onClick={() => setSort(key)}
    >
      {label}
    </button>
  );

  return (
    <div className={styles.picker}>
      <div className={styles.top}>
        <Tabs
          label={t('kind')}
          value={kind}
          options={[
            { value: 'perp', label: t('perps', { count: perpRows.length }) },
            { value: 'spot', label: t('spot', { count: spotRows.filter((r) => r.asset !== null).length }) },
            { value: 'hip3', label: t('hip3', { count: hip3Rows.filter((r) => r.asset !== null).length }) },
          ]}
          onChange={(next) => {
            setKind(next);
            setQuery('');
          }}
        />
        {kind === 'perp' ? (
          <div className={styles.quick}>
            <button
              type="button"
              onClick={() => add(majors)}
            >
              {t('addMajors')}
            </button>
            <button
              type="button"
              onClick={() => add(topByVolume)}
            >
              {t('addTop')}
            </button>
          </div>
        ) : null}
      </div>

      {kind === 'hip3' ? <p className={styles.warn}>{t('hip3Trust')}</p> : null}
      {kind === 'spot' ? <p className={styles.note}>{t('spotNote')}</p> : null}

      <Input
        id="marketQuery"
        aria-label={t('search')}
        placeholder={t('search')}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />

      <div
        className={styles.table}
        role="table"
        aria-label={t('kind')}
      >
        <div
          className={clsx(styles.row, styles.head)}
          role="row"
        >
          <span />
          {header('name', t('market'))}
          <span className={styles.num}>{t('price')}</span>
          <span className={styles.num}>{header('change', t('change'))}</span>
          <span className={styles.num}>{header('volume', t('volume'))}</span>
          <span className={clsx(styles.num, styles.optional)}>
            {kind === 'perp' ? header('oi', t('openInterest')) : kind === 'spot' ? t('pricing') : t('dex')}
          </span>
        </div>
        <div className={styles.body}>
          {shown.map((r) => {
            const on = r.asset !== null && selected.includes(r.asset);
            const change = r.stats && r.stats.prevDayPx > 0 ? (r.stats.markPx / r.stats.prevDayPx - 1) * 100 : null;
            return (
              <button
                key={r.key}
                type="button"
                role="row"
                className={clsx(styles.row, on && styles.on)}
                aria-pressed={on}
                disabled={r.asset === null || (!on && full)}
                title={r.asset === null ? r.note : undefined}
                onClick={() => r.asset !== null && toggle(r.asset)}
              >
                <span className={styles.box}>{on ? '✓' : ''}</span>
                <span className={styles.label}>{r.label}</span>
                {
                  <>
                    <span className={styles.num}>{r.stats ? formatPrice(r.stats.markPx) : '—'}</span>
                    <span className={clsx(styles.num, change !== null && (change >= 0 ? styles.up : styles.down))}>
                      {change === null ? '—' : formatPct(change)}
                    </span>
                    <span className={styles.num}>{r.stats ? formatCompactUsd(r.stats.dayVolume) : '—'}</span>
                    <span className={clsx(styles.num, styles.optional, styles.muted)}>
                      {kind === 'perp'
                        ? r.stats?.openInterest
                          ? formatCompactUsd(r.stats.openInterest)
                          : '—'
                        : r.note}
                    </span>
                  </>
                }
              </button>
            );
          })}
          {shown.length === 0 ? (
            <p className={styles.empty}>
              {rows.length === 0 ? t(kind === 'spot' ? 'spotNone' : 'none') : t('noMatch')}
            </p>
          ) : null}
        </div>
      </div>

      <div className={styles.selectedHead}>
        <span>{t('selected', { count: selected.length, max: MAX })}</span>
        {selected.length > 0 ? (
          <button
            type="button"
            className={styles.clear}
            onClick={() => onChange([])}
          >
            {t('clear')}
          </button>
        ) : null}
      </div>
      {selected.length > 0 ? (
        <div className={styles.chips}>
          {selected.map((asset) => (
            <button
              key={asset}
              type="button"
              className={styles.chip}
              aria-label={t('remove', { market: name(asset) })}
              onClick={() => toggle(asset)}
            >
              {name(asset)} ×
            </button>
          ))}
        </div>
      ) : null}
      {error ? <p className={styles.error}>{error}</p> : null}
    </div>
  );
};

export default MarketPicker;
