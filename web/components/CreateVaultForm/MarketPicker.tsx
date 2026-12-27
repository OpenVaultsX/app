'use client';

import React, { useMemo, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { useAllMarketStats, type MarketRowStats } from '@/lib/hooks/useMarketData';
import { hip3DexOf, type Market } from '@/lib/types/market';
import { formatCompactUsd, formatPct, formatPrice } from '@/lib/utils/format';
import Input from '@/ui/Input/Input';
import Tabs from '@/ui/Tabs/Tabs';

import { SMALL_BLOCK_MARKETS } from './formMath';
import type { MarketKind } from '@/lib/hyperliquid/precision';

import styles from './MarketPicker.module.scss';

type Kind = MarketKind | 'hip3';
type SortKey = 'volume' | 'oi' | 'change' | 'name';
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
  // Only what the platform allows: Hyperliquid lists hundreds of spot pairs and HIP-3 perps a vault could never pick.
  const spotRows: Row[] = useMemo(
    () =>
      markets.flatMap((m) => {
        const oracle = m.kind === 'spot' ? allowedSpots.get(m.asset) : undefined;
        if (oracle === undefined) return [];
        return [
          {
            key: `s${m.asset}`,
            label: m.label,
            asset: m.asset,
            stats: stats.get(m.coin),
            note: t('pricedBy', { perp: name(oracle) }),
          },
        ];
      }),
    [markets, allowedSpots, stats, t],
  );
  const hip3Rows: Row[] = useMemo(
    () =>
      markets
        .filter((m) => m.dex && allowedHip3.has(hip3DexOf(m.asset)))
        .map((m) => ({ key: `h${m.asset}`, label: m.label, asset: m.asset, stats: stats.get(m.coin), note: m.dex })),
    [markets, allowedHip3, stats],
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

  const toggle = (asset: number) =>
    onChange(selected.includes(asset) ? selected.filter((a) => a !== asset) : [...selected, asset]);
  const add = (assets: number[]) => onChange([...new Set([...selected, ...assets])]);
  const byVolume = (list: Row[]) => [...list].sort((a, b) => (b.stats?.dayVolume ?? 0) - (a.stats?.dayVolume ?? 0));
  // Top perps by volume up to what still fits a small block, counting what is already picked.
  const room = Math.max(0, SMALL_BLOCK_MARKETS - selected.length);
  const fill = byVolume(perpRows)
    .map((r) => r.asset!)
    .filter((a) => !selected.includes(a))
    .slice(0, room);
  const majors = perpRows.filter((r) => MAJORS.includes(r.label.replace('-PERP', ''))).map((r) => r.asset!);
  const dexes = [...new Set(hip3Rows.map((r) => r.note ?? ''))].map((dex) => ({
    dex,
    assets: hip3Rows.filter((r) => r.note === dex).map((r) => r.asset!),
  }));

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
            { value: 'spot', label: t('spot', { count: spotRows.length }) },
            { value: 'hip3', label: t('hip3', { count: hip3Rows.length }) },
          ]}
          onChange={(next) => {
            setKind(next);
            setQuery('');
          }}
        />
        <div className={styles.quick}>
          {kind === 'perp' ? (
            <>
              <button
                type="button"
                onClick={() => add(majors)}
              >
                {t('addMajors')}
              </button>
              <button
                type="button"
                disabled={fill.length === 0}
                onClick={() => add(fill)}
              >
                {t('addFill', { count: fill.length })}
              </button>
            </>
          ) : kind === 'spot' ? (
            <button
              type="button"
              disabled={spotRows.length === 0}
              onClick={() => add(spotRows.map((r) => r.asset!))}
            >
              {t('addAllSpot', { count: spotRows.length })}
            </button>
          ) : (
            dexes.map(({ dex, assets }) => (
              <button
                key={dex}
                type="button"
                onClick={() => add(assets)}
              >
                {t('addDex', { dex, count: assets.length })}
              </button>
            ))
          )}
        </div>
      </div>

      <p className={clsx(styles.note, selected.length > SMALL_BLOCK_MARKETS && styles.over)}>
        {selected.length > SMALL_BLOCK_MARKETS
          ? t('overSmallBlock', { count: selected.length, max: SMALL_BLOCK_MARKETS })
          : t('fitsSmallBlock', { count: selected.length, max: SMALL_BLOCK_MARKETS })}
      </p>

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
                disabled={r.asset === null}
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
        <span>{t('selected', { count: selected.length })}</span>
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
