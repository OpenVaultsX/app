'use client';

import React, { useMemo, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { majorMarkets } from '@/lib/create/draft';
import type { MarketRowStats } from '@/lib/hooks/useMarketData';
import { coinIconNames } from '@/lib/hyperliquid/coinIcon';
import type { MarketKind } from '@/lib/hyperliquid/precision';
import { hip3DexOf, type Market } from '@/lib/types/market';
import { formatCompactUsd, formatPct, formatPrice } from '@/lib/utils/format';
import CheckIcon from '@/ui/CheckIcon/CheckIcon';
import CoinIcon from '@/ui/CoinIcon/CoinIcon';
import EmptyState from '@/ui/EmptyState/EmptyState';
import Input from '@/ui/Input/Input';
import Tabs from '@/ui/Tabs/Tabs';

import styles from './MarketPicker.module.scss';

type Kind = MarketKind | 'hip3';
type SortKey = 'volume' | 'oi' | 'change' | 'name';

/** A row of the table; `note` says what prices a spot pair or who deployed a HIP-3 perp. */
type Row = { key: string; label: string; asset: number; stats?: MarketRowStats; note?: string };

/** "xyz:PALLADIUM" and "UPUMP/USDC" may go on in a second line, where a phone has no room for the whole name. */
const breakable = (label: string) => label.replace(/[:/]/, '$&\u200b');

/**
 * The markets a strict vault may trade, fixed at creation, in the shape of an exchange's market list: price, 24h
 * change, volume and open interest, sorted by volume. Only what the contract accepts is listed: perps of the main dex,
 * the spot pairs the platform allows (each priced by the oracle of the perp of the same coin) and the perps of the
 * HIP-3 dexes it allows. What was ticked when the table opened comes first. Any number may be picked: what the
 * creation cannot hold goes in the draft's batches before the start (lib/create/draftPlan).
 */
const MarketPicker: React.FC<{
  markets: readonly Market[];
  /** The day's figures by coin. */
  stats: ReadonlyMap<string, MarketRowStats>;
  /** Spot asset id (10000 + spot index) to the perp asset whose oracle prices it, for the pairs the platform allows. */
  allowedSpots: ReadonlyMap<number, number>;
  /** HIP-3 dex indexes the platform allows (VaultFactory.hip3Dex). */
  allowedHip3: ReadonlySet<number>;
  selected: readonly number[];
  onChange: (next: number[]) => void;
}> = ({ markets, stats, allowedSpots, allowedHip3, selected, onChange }) => {
  const t = useTranslations('CreateVault.marketPicker');
  const [kind, setKind] = useState<Kind>('perp');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortKey>('volume');
  const [before] = useState(() => new Set(selected));
  const byAsset = useMemo(() => new Map(markets.map((m) => [m.asset, m])), [markets]);
  const icons = useMemo(() => coinIconNames(markets, allowedSpots), [markets, allowedSpots]);

  const perpRows: Row[] = useMemo(
    () =>
      markets
        .filter((m) => m.kind === 'perp' && !m.dex)
        .map((m) => ({ key: `p${m.asset}`, label: m.coin, asset: m.asset, stats: stats.get(m.coin) })),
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
            note: byAsset.get(oracle)?.label ?? `#${oracle}`,
          },
        ];
      }),
    [markets, allowedSpots, byAsset, stats],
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
    return [...filtered].sort(
      (a, b) =>
        Number(before.has(b.asset)) - Number(before.has(a.asset)) ||
        (sort === 'name' ? a.label.localeCompare(b.label) : value(b) - value(a)),
    );
  }, [rows, q, sort, before]);

  const toggle = (asset: number) =>
    onChange(selected.includes(asset) ? selected.filter((a) => a !== asset) : [...selected, asset]);
  const add = (assets: number[]) => onChange([...new Set([...selected, ...assets])]);
  const byVolume = (list: Row[]) =>
    [...list].sort((a, b) => (b.stats?.dayVolume ?? 0) - (a.stats?.dayVolume ?? 0)).map((r) => r.asset);
  // Every market of a group, the busiest first: the creation lists the first ones.
  const groups = { perp: byVolume(perpRows), spot: byVolume(spotRows), hip3: byVolume(hip3Rows) };
  const everything = [...groups.perp, ...groups.spot, ...groups.hip3];
  const hasAll = (assets: number[]) => assets.length > 0 && assets.every((a) => selected.includes(a));
  const dexes = [...new Set(hip3Rows.map((r) => r.note ?? ''))].map((dex) => ({
    dex,
    assets: hip3Rows.filter((r) => r.note === dex).map((r) => r.asset),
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
                onClick={() => add(majorMarkets(markets))}
              >
                {t('addMajors')}
              </button>
              <button
                type="button"
                disabled={hasAll(groups.perp)}
                onClick={() => add(groups.perp)}
              >
                {t('addAllPerps', { count: groups.perp.length })}
              </button>
            </>
          ) : kind === 'spot' ? (
            <button
              type="button"
              disabled={spotRows.length === 0 || hasAll(groups.spot)}
              onClick={() => add(groups.spot)}
            >
              {t('addAllSpot', { count: spotRows.length })}
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={hip3Rows.length === 0 || hasAll(groups.hip3)}
                onClick={() => add(groups.hip3)}
              >
                {t('addAllHip3', { count: hip3Rows.length })}
              </button>
              {dexes.length > 1
                ? dexes.map(({ dex, assets }) => (
                    <button
                      key={dex}
                      type="button"
                      onClick={() => add(assets)}
                    >
                      {t('addDex', { dex, count: assets.length })}
                    </button>
                  ))
                : null}
            </>
          )}
          <button
            type="button"
            disabled={hasAll(everything)}
            onClick={() => add(everything)}
          >
            {t('addAll', { count: everything.length })}
          </button>
          {selected.length > 0 ? (
            <button
              type="button"
              onClick={() => onChange([])}
            >
              {t('clear')}
            </button>
          ) : null}
        </div>
      </div>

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
          <span className={clsx(styles.num, styles.price)}>{t('price')}</span>
          <span className={clsx(styles.num, styles.change)}>{header('change', t('change'))}</span>
          <span className={styles.num}>{header('volume', t('volume'))}</span>
          <span className={clsx(styles.num, styles.optional)}>
            {kind === 'perp' ? header('oi', t('openInterest')) : kind === 'spot' ? t('pricing') : t('dex')}
          </span>
        </div>
        <div className={styles.body}>
          {shown.map((r) => {
            const on = selected.includes(r.asset);
            const change = r.stats && r.stats.prevDayPx > 0 ? (r.stats.markPx / r.stats.prevDayPx - 1) * 100 : null;
            return (
              <button
                key={r.key}
                type="button"
                role="row"
                className={clsx(styles.row, on && styles.on)}
                aria-pressed={on}
                onClick={() => toggle(r.asset)}
              >
                <span className={styles.box}>{on ? <CheckIcon /> : null}</span>
                <span className={styles.label}>
                  <CoinIcon names={icons.get(r.asset) ?? []} />
                  <span>{breakable(r.label)}</span>
                </span>
                <span className={clsx(styles.num, styles.price)}>{r.stats ? formatPrice(r.stats.markPx) : '—'}</span>
                <span
                  className={clsx(
                    styles.num,
                    styles.change,
                    change !== null && (change >= 0 ? styles.up : styles.down),
                  )}
                >
                  {change === null ? '—' : formatPct(change)}
                </span>
                <span className={styles.num}>{r.stats ? formatCompactUsd(r.stats.dayVolume) : '—'}</span>
                <span className={clsx(styles.num, styles.optional, styles.muted)}>
                  {kind === 'perp' ? (r.stats?.openInterest ? formatCompactUsd(r.stats.openInterest) : '—') : r.note}
                </span>
              </button>
            );
          })}
          {shown.length === 0 ? (
            <EmptyState>{rows.length === 0 ? t(kind === 'spot' ? 'spotNone' : 'none') : t('noMatch')}</EmptyState>
          ) : null}
        </div>
      </div>
    </div>
  );
};

export default MarketPicker;
