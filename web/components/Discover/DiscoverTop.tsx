'use client';

import React, { useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { vaultHref } from '@/components/AppShell/appPaths';
import ShareChart from '@/components/ShareChart/ShareChart';
import { LeaderMark, leaderName, RiskBadge, useGapHint } from '@/components/VaultBits/VaultBits';
import { Link } from '@/i18n/routing';
import { useStableRanking } from '@/lib/hooks/useStableRanking';
import { formatBps, formatCompactUsd, formatDrawdown, formatFraction, formatSignedFraction } from '@/lib/utils/format';
import {
  curated,
  CURATED_KEYS,
  type CuratedKey,
  heroSeries,
  PERIOD_DAYS,
  RANKED_MIN_TVL,
  STAKE_FULL,
  topThisMonth,
  vaultOfTheWeek,
  VOTW_MIN_DAYS,
  VOTW_MIN_DRAWDOWN,
} from '@/lib/vaults/discover';
import type { VaultStats } from '@/lib/vaults/stats';
import DotBar from '@/ui/DotBar/DotBar';

import BigTrades from './BigTrades';
import styles from './Discover.module.scss';
import VaultCard from './VaultCard';

/** The least value a ranked vault holds and the drawdown floor of the score, as the ranking rules print them. */
const RANKED_MIN_TVL_TEXT = formatCompactUsd(RANKED_MIN_TVL);
const VOTW_FLOOR_TEXT = formatFraction(VOTW_MIN_DRAWDOWN, 0);

/** How many vaults the month's list ranks under the vault of the week. */
const TOP_COUNT = 5;
/** The deposit each row follows through the 30 days, USD. */
const DEPOSIT = 1_000;
/** Whole dollars: what a deposit of DEPOSIT became; cents would be noise. */
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

/** A point of a vault's record: unix seconds and the value the return is read from (share price or PnL index). */
type Point = { time: number; value: number };

/** A deposit of DEPOSIT at the start of the record: what it is worth now and the least it was worth on the way; null
 *  under two points. */
function followDeposit(points: readonly Point[]): { now: number; low: number } | null {
  if (points.length < 2 || points[0].value <= 0) return null;
  const start = points[0].value;
  let min = Infinity;
  for (const p of points) min = Math.min(min, p.value);
  return { now: (DEPOSIT * points[points.length - 1].value) / start, low: (DEPOSIT * min) / start };
}

const toneOf = (value: number | null) => ((value ?? 0) >= 0 ? styles.up : styles.dn);

/** One ranked vault: rank, the leader's mark and the name, then its figures. */
const Row: React.FC<{ vault: VaultStats; rank: number; children: React.ReactNode }> = ({ vault, rank, children }) => (
  <Link
    href={vaultHref(vault)}
    className={clsx(styles.trow, styles.cols)}
  >
    <span className={styles.rk}>{rank}</span>
    <LeaderMark vault={vault} />
    <b className={styles.tname}>{vault.name}</b>
    {children}
  </Link>
);

/**
 * The top of the frame: the vault of the week as its own card (name, risk and leader, 30-day return, the chart large
 * with three figures beside it; the name links to the vault's page), its rule in the title's tooltip.
 */
const Week: React.FC<{ vault: VaultStats | null }> = ({ vault: v }) => {
  const t = useTranslations('Discover');
  const hint = useGapHint();
  const rule = t('votw.rule', { days: VOTW_MIN_DAYS, tvl: RANKED_MIN_TVL_TEXT, floor: VOTW_FLOOR_TEXT });
  if (!v)
    return (
      <div className={styles.weekPart}>
        <div
          className={styles.eyebrow}
          title={rule}
        >
          {t('votw.title')}
        </div>
        <p className={styles.votwNone}>{t('votw.none', { days: VOTW_MIN_DAYS, tvl: RANKED_MIN_TVL_TEXT })}</p>
      </div>
    );
  const href = vaultHref(v);
  const series = heroSeries(v);
  const term = (label: string, value: React.ReactNode, tone?: string, extra?: React.ReactNode, why?: string) => (
    <div title={why}>
      <dt className={why ? styles.hlp : undefined}>{label}</dt>
      <dd className={tone}>{value}</dd>
      {extra}
    </div>
  );
  return (
    <div className={styles.weekPart}>
      <div
        className={styles.eyebrow}
        title={rule}
      >
        {t('votw.title')}
      </div>
      <div className={styles.vwho}>
        <LeaderMark vault={v} />
        <div className={styles.vwhoText}>
          <div className={styles.vname}>
            <h2>
              <Link href={href}>{v.name}</Link>
            </h2>
            <RiskBadge
              vault={v}
              short
            />
          </div>
          <span>{t('votw.by', { leader: leaderName(v), days: v.ageDays ?? 0, mode: t(`mode.${v.mode}`) })}</span>
        </div>
        <div className={styles.vret}>
          <b className={toneOf(v.month)}>{formatSignedFraction(v.month, 1)}</b>
          <small>{t('votw.last30')}</small>
        </div>
      </div>
      {/* The chart with its three figures in a column beside it. */}
      <div className={styles.weekBody}>
        {series.length >= 2 ? (
          <ShareChart
            points={series}
            height={170}
            relative
            zero
            label={t('votw.chart', { name: v.name })}
          />
        ) : null}
        <dl className={styles.vside}>
          {term(
            t('stat.maxDrawdown'),
            formatDrawdown(v.maxDrawdown),
            v.maxDrawdown ? styles.dn : undefined,
            null,
            hint(v, 'maxDrawdown'),
          )}
          {term(
            t('stat.stake'),
            <DotBar
              value={v.leaderStake ?? 0}
              max={STAKE_FULL}
              label={t('card.stake')}
              text={t('card.stakeText', { pct: formatFraction(v.leaderStake, 0) })}
            />,
            undefined,
            null,
            hint(v, 'leaderStake'),
          )}
          {term(
            t('stat.fee'),
            v.feeBps === null ? '—' : formatBps(v.feeBps),
            undefined,
            null,
            v.feeBps === null ? hint(v, 'feeBps') : t('votw.feeTitle', { fee: formatBps(v.feeBps) }),
          )}
        </dl>
      </div>
    </div>
  );
};

/**
 * One frame beside the recent large trades: the vault of the week with its chart on top, then the month's ranked list
 * (the week's vault left out of it), each row following a $1,000 deposit through the 30 days; then the curated lists
 * over leader cards. Every ranking is stable (lib/hooks/useStableRanking): computed once the list's sources have all
 * answered (`settled`; skeleton rows before), from that one answer, and re-ranked at most once a minute, so rows
 * never swap while reads land.
 */
const DiscoverTop: React.FC<{ vaults: VaultStats[]; settled: boolean }> = ({ vaults, settled }) => {
  const t = useTranslations('Discover');
  const [tab, setTab] = useState<CuratedKey>('top');
  const candidates = settled ? vaults : null;
  const weekRank = useStableRanking(candidates, (list) => {
    const best = vaultOfTheWeek(list);
    return best ? [best] : [];
  });
  const month = useStableRanking(candidates, (list) => topThisMonth(list, TOP_COUNT + 1));
  const list = useStableRanking(candidates, (list) => curated(list, tab), tab);
  if (!month || !weekRank || !list) {
    return (
      <div className={styles.dtop}>
        <section className={styles.toplist}>
          <span className={clsx(styles.sk, styles.skTall)} />
          <span className={styles.sk} />
          <span className={styles.sk} />
        </section>
        <BigTrades vaults={null} />
      </div>
    );
  }
  const week = weekRank[0] ?? null;
  const top = month.filter((v) => v.address !== week?.address).slice(0, TOP_COUNT);
  const days = PERIOD_DAYS.month;
  // The head row's labels, each with its rule as the tooltip.
  const heads = [
    { label: t('top.nowHead'), hint: t('top.nowHint', { days }) },
    { label: t('top.lowHead'), hint: t('top.lowHint') },
    { label: t('top.ownHead'), hint: t('top.ownHint') },
  ];

  // A deposit of DEPOSIT 30 days ago: worth now, its low on the way (red only when it went under what was put in, in
  // whole dollars as shown), and the leader's own money in the vault.
  const cells = (v: VaultStats): React.ReactNode => {
    const d = followDeposit(heroSeries(v));
    const now = d ? Math.round(d.now) : null;
    const low = d ? Math.round(d.low) : null;
    return (
      <>
        <span className={clsx(styles.fig, styles.lead, now !== null && toneOf(now - DEPOSIT))}>
          {now === null ? '—' : dollars.format(now)}
        </span>
        <span className={clsx(styles.fig, low !== null && low < DEPOSIT && styles.dn)}>
          {low === null ? '—' : dollars.format(low)}
        </span>
        {v.leaderStake !== null ? (
          <span
            className={styles.own}
            title={v.leaderStakeUsd === null ? undefined : formatCompactUsd(v.leaderStakeUsd)}
          >
            <DotBar
              value={v.leaderStake}
              max={STAKE_FULL}
              label={t('card.stake')}
              text={t('card.stakeText', { pct: formatFraction(v.leaderStake, 0) })}
            />
            <span>{formatFraction(v.leaderStake, 0)}</span>
          </span>
        ) : (
          <span className={styles.fig}>—</span>
        )}
      </>
    );
  };

  return (
    <>
      <div className={styles.dtop}>
        <section
          className={styles.toplist}
          aria-label={t('top.title')}
        >
          <Week vault={week} />
          <div
            className={clsx(styles.eyebrow, styles.monthHead)}
            title={t('top.rule', { tvl: RANKED_MIN_TVL_TEXT })}
          >
            {t('top.title')}
          </div>
          {top.length === 0 ? (
            <p className={styles.topNone}>{t('top.none', { tvl: RANKED_MIN_TVL_TEXT })}</p>
          ) : (
            <div
              className={clsx(styles.thead, styles.cols)}
              aria-hidden="true"
            >
              <span />
              <span className={styles.theadVault}>{t('top.vault')}</span>
              {heads.map((h, i) => (
                <span
                  key={h.label}
                  // The leader's own column is a meter: its label starts where the meter does.
                  className={i === heads.length - 1 ? undefined : styles.fig}
                  title={h.hint}
                >
                  {h.label}
                </span>
              ))}
            </div>
          )}
          {top.map((v, i) => (
            <Row
              key={v.address}
              vault={v}
              rank={i + 1}
            >
              {cells(v)}
            </Row>
          ))}
          <div className={styles.tfoot}>
            <a href="#all-vaults">{t('top.all')}</a>
          </div>
        </section>
        <BigTrades vaults={vaults} />
      </div>
      <section
        className={styles.cur}
        aria-label={t('curated.title')}
      >
        <div className={styles.curhead}>
          <h3>{t('curated.title')}</h3>
          <div
            className={styles.ctabs}
            role="tablist"
            aria-label={t('curated.title')}
          >
            {CURATED_KEYS.map((key) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                className={clsx(tab === key && styles.on)}
                onClick={() => setTab(key)}
              >
                {t(`curated.${key}`)}
              </button>
            ))}
          </div>
          <span className={styles.curnote}>{t(`curated.${tab}Rule`)}</span>
        </div>
        <div className={styles.cstrip}>
          {list.length ? (
            list.map((v) => (
              <VaultCard
                key={v.address}
                vault={v}
                look="feat"
              />
            ))
          ) : (
            <p className={styles.note}>{t('curated.none')}</p>
          )}
        </div>
      </section>
    </>
  );
};

export default DiscoverTop;
