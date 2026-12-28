'use client';

import React, { useMemo, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import ShareChart from '@/components/ShareChart/ShareChart';
import { Link } from '@/i18n/routing';
import { feeHolders } from '@/lib/config/network';
import {
  holderResultsOf,
  holderRowsOf,
  useActivity,
  useAllDepositors,
  type ActivityItem,
  type HolderRow,
} from '@/lib/data';
import { useNow } from '@/lib/hooks/useNow';
import {
  formatCompactUsd,
  formatDay,
  formatFraction,
  formatSignedFraction,
  formatSignedUsd,
  formatUsdValue,
  sharesToNumber,
  shortAddress,
  usdcToNumber,
} from '@/lib/utils/format';
import { STAKE_FULL } from '@/lib/vaults/discover';
import { kindOfMode } from '@/lib/vaults/kinds';
import { DAY, depositorFigures, holderResults, type HolderResult } from '@/lib/vaults/stats';
import { dailyFlows, leaderFeeShares, newDepositorsSince } from '@/lib/vaults/studio';
import { buttonClass } from '@/ui/Button/Button';
import DotBar from '@/ui/DotBar/DotBar';
import InfoTip from '@/ui/InfoTip/InfoTip';

import type { StudioProps } from './Studio';
import EmptyState from '@/ui/EmptyState/EmptyState';
import styles from './Studio.module.scss';

const PERIODS = [7, 30, 90] as const;
type Period = (typeof PERIODS)[number];
type SortKey = 'since' | 'putIn' | 'value' | 'result';

/**
 * Overview: the key numbers for a period (size, depositors, flows, fee earned, your stake), the size with daily flows
 * as dot columns, recent activity and the depositors table. A vault nobody has deposited in yet gets one card instead.
 */
const StudioOverview: React.FC<StudioProps> = ({ vault, details, history, stat }) => {
  const t = useTranslations('Studio');
  const now = useNow(60_000);
  const [period, setPeriod] = useState<Period>(30);
  const price = details.sharePrice !== null ? sharesToNumber(details.sharePrice) : null;
  // The depositors and the vault's own events through the data-source protocol (lib/data): the full record where a
  // source has one, else the event log the page read itself (which the public RPC refuses past 1000 blocks, E1).
  const depositors = useAllDepositors({
    address: vault,
    kind: kindOfMode(details.state.mode),
    leader: details.state.leader,
    price,
  });
  const feed = useActivity(vault, 500);
  const activity: ActivityItem[] | undefined = feed.answered ? feed.rows : history?.activity;
  const points = history?.points ?? [];
  const nav = points.map((p) => ({ time: p.time, value: p.nav }));
  const shown = nav.filter((p) => p.time >= now - period * DAY);
  const tvl = stat?.tvl ?? usdcToNumber(details.netAssets ?? 0n);
  const before = nav.filter((p) => p.time <= now - period * DAY).at(-1)?.value;
  const change = before && before > 0 ? tvl / before - 1 : null;
  const flows = useMemo(() => dailyFlows(activity ?? [], now, period), [activity, now, period]);
  const totalIn = flows.reduce((s, f) => s + f.in, 0);
  const totalOut = flows.reduce((s, f) => s + f.out, 0);
  const feeShares = history ? leaderFeeShares(history.holderEvents, details.state.leader) : null;
  const feeUsd = feeShares !== null && price !== null ? feeShares * price : null;
  const results = useMemo<HolderResult[] | null>(
    () =>
      depositors
        ? holderResultsOf(depositors)
        : history && price !== null
          ? holderResults(history.holderEvents, price, details.state.leader, feeHolders)
          : null,
    [depositors, history, price, details.state.leader],
  );
  const figures = results ? depositorFigures(results) : null;
  // The table lists every holder: the leader first (the seed and later deposits), the depositors, the platform's fee
  // shares last; the figures above count the depositors only.
  const holderRows = useMemo<HolderRow[]>(
    () => (depositors ? holderRowsOf(depositors) : (results ?? []).map((r) => ({ ...r, role: 'depositor' as const }))),
    [depositors, results],
  );
  const newDepositors = useMemo(() => {
    const since = now - period * DAY;
    if (depositors)
      return depositors.filter((d) => d.role === 'depositor' && d.since !== null && d.since >= since).length;
    return history ? newDepositorsSince(history.holderEvents, details.state.leader, since, feeHolders) : null;
  }, [depositors, history, details.state.leader, now, period]);
  const recent = [...(activity ?? [])]
    .filter((a) => a.kind === 'deposit' || a.kind === 'withdrawal' || a.kind === 'seed')
    .sort((a, b) => b.time - a.time)
    .slice(0, 8);
  const stake = stat?.leaderStake ?? null;
  const ago = (time: number) => {
    const s = Math.max(0, now - time);
    return s < 3600
      ? t('ago.m', { n: Math.floor(s / 60) })
      : s < DAY
        ? t('ago.h', { n: Math.floor(s / 3600) })
        : t('ago.d', { n: Math.floor(s / DAY) });
  };

  // The event history may never arrive (the public RPC answers logs over at most 1000 blocks, knowledge E1): the page
  // does not wait for it. Without it, the contract's own read of the leader's shares tells a fresh vault apart.
  if (!history && !depositors && stake === null) return <p className={styles.note}>{t('loading')}</p>;

  // Nobody but the leader has ever deposited: one card says so, with the stake and the link, instead of empty tiles.
  const fresh = depositors
    ? !depositors.some((d) => d.role === 'depositor' && (d.putIn ?? 0) > 0)
    : history
      ? !history.holderEvents.some(
          (e) => e.kind === 'in' && e.account.toLowerCase() !== details.state.leader.toLowerCase(),
        ) && !(results?.length ?? 0)
      : stake !== null && stake >= 0.9999;
  if (fresh)
    return (
      <section className={clsx(styles.card, styles.fresh)}>
        <header>
          <h3>{t('fresh.title')}</h3>
        </header>
        <div className={styles.cb}>
          <p className={styles.note}>
            {t('fresh.body', { seed: formatUsdValue(tvl), pct: formatFraction(stake ?? 1, 0) })}
          </p>
          <p className={styles.note}>{t('fresh.share')}</p>
          <Link
            href={`/vault/${vault}`}
            className={buttonClass({ theme: 'secondary', size: 'small' })}
          >
            {t('publicPage')}
          </Link>
        </div>
      </section>
    );

  return (
    <>
      <div className={styles.kpis}>
        <div className={styles.kpi}>
          <span>{t('kpi.tvl')}</span>
          <b>{formatCompactUsd(tvl)}</b>
          <em>
            <span className={change === null ? undefined : change >= 0 ? styles.up : styles.dn}>
              {formatSignedFraction(change, 1)}
            </span>{' '}
            {t('inDays', { days: period })}
          </em>
        </div>
        <div className={styles.kpi}>
          <span>{t('kpi.depositors')}</span>
          <b>{results ? results.length : '—'}</b>
          <em>{newDepositors === null ? '—' : t('kpi.new', { count: newDepositors, days: period })}</em>
        </div>
        <div className={styles.kpi}>
          <span>{t('kpi.flows', { days: period })}</span>
          <b className={!activity ? undefined : totalIn - totalOut >= 0 ? styles.up : styles.dn}>
            {activity ? formatSignedUsd(totalIn - totalOut, true) : '—'}
          </b>
          <em>
            {activity ? t('kpi.flowsSub', { in: formatCompactUsd(totalIn), out: formatCompactUsd(totalOut) }) : '—'}
          </em>
        </div>
        <div className={styles.kpi}>
          <span>
            {t('kpi.fee')} <InfoTip label={t('fee.about')}>{t('fee.note')}</InfoTip>
          </span>
          <b>{feeUsd === null ? '—' : formatCompactUsd(feeUsd)}</b>
          <em>{t('kpi.feeSub')}</em>
        </div>
        <div className={styles.kpi}>
          <span>{t('kpi.stake')}</span>
          <b>{formatFraction(stake, 0)}</b>
          {stake !== null ? (
            <DotBar
              value={stake}
              max={STAKE_FULL}
              rows={2}
              label={t('kpi.stake')}
              text={t('stakeText', { pct: formatFraction(stake, 0) })}
            />
          ) : null}
          <em>{stat?.leaderStakeUsd != null ? formatCompactUsd(stat.leaderStakeUsd) : '—'}</em>
        </div>
      </div>
      <div className={styles.grid}>
        <section className={clsx(styles.card, styles.c8)}>
          <header>
            <h3>{t('size.title')}</h3>
            <span className={clsx(styles.legend, styles.r)}>
              <span>
                <i className={styles.lUp} />
                {t('size.in')}
              </span>
              <span>
                <i className={styles.lDn} />
                {t('size.out')}
              </span>
              <span
                className={styles.seg}
                role="group"
                aria-label={t('period')}
              >
                {PERIODS.map((p) => (
                  <button
                    key={p}
                    type="button"
                    aria-pressed={period === p}
                    className={clsx(period === p && styles.on)}
                    onClick={() => setPeriod(p)}
                  >
                    {t('days', { days: p })}
                  </button>
                ))}
              </span>
            </span>
          </header>
          <div className={styles.cb}>
            {shown.length >= 2 ? (
              <ShareChart
                points={shown}
                height={200}
                label={t('size.aria', { days: period })}
                format={formatCompactUsd}
              />
            ) : (
              <p className={styles.empty}>{t('size.none')}</p>
            )}
            <DotColumns
              flows={flows}
              label={t('size.colsAria', { days: period })}
            />
            <div className={styles.colAxis}>
              <span>{t('daysAgo', { days: period })}</span>
              <span>{t('today')}</span>
            </div>
          </div>
        </section>
        <section className={clsx(styles.card, styles.c4)}>
          <header>
            <h3>{t('activity.title')}</h3>
          </header>
          <div className={styles.cb}>
            {recent.length ? (
              <ul className={styles.feed}>
                {recent.map((a) => (
                  <li key={`${a.txHash}-${a.kind}-${a.account}`}>
                    <i className={a.kind === 'withdrawal' ? styles.o : undefined} />
                    <span>
                      <span className={styles.mono}>{shortAddress(a.account)}</span>{' '}
                      {t(`activity.${a.kind}`, { amount: formatUsdValue(usdcToNumber(a.amount)) })}
                    </span>
                    <time>{ago(a.time)}</time>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.empty}>{t('activity.none')}</p>
            )}
          </div>
        </section>
        <DepositorsTable
          rows={holderRows}
          depositors={results?.length ?? 0}
          inProfit={figures?.inProfit ?? null}
          median={figures?.median ?? null}
        />
      </div>
    </>
  );
};

/** Everyone holding shares: the leader pinned first, the depositors sorted, the platform's fee shares last; first
 *  deposit, net put in, value now, result. The header's figures count the depositors only. */
const DepositorsTable: React.FC<{
  rows: HolderRow[];
  depositors: number;
  inProfit: number | null;
  median: number | null;
}> = ({ rows: all, depositors, inProfit, median }) => {
  const t = useTranslations('Studio');
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({ key: 'value', asc: false });
  const rank: Record<HolderRow['role'], number> = { leader: 0, depositor: 1, platform: 2 };
  const rows = [...all].sort(
    (a, b) => rank[a.role] - rank[b.role] || (a[sort.key] - b[sort.key]) * (sort.asc ? 1 : -1),
  );
  const th = (key: SortKey, label: string) => (
    <th
      className={styles.n}
      aria-sort={sort.key === key ? (sort.asc ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        onClick={() => setSort((s) => ({ key, asc: s.key === key ? !s.asc : false }))}
      >
        {label}
        {sort.key === key ? (sort.asc ? ' ↑' : ' ↓') : ''}
      </button>
    </th>
  );
  return (
    <section className={styles.card}>
      <header>
        <h3>{t('dep.title')}</h3>
        <span className={clsx(styles.note, styles.r)}>
          {inProfit === null
            ? t('dep.count', { count: depositors })
            : t('dep.sum', {
                count: depositors,
                inProfit: formatFraction(inProfit, 0),
                median: formatSignedFraction(median, 1),
              })}{' '}
          <InfoTip label={t('dep.about')}>{t('dep.note')}</InfoTip>
        </span>
      </header>
      <div className={clsx(styles.cb, styles.tw)}>
        {rows.length ? (
          <table className={styles.tbl}>
            <thead>
              <tr>
                <th>{t('dep.wallet')}</th>
                {th('since', t('dep.since'))}
                {th('putIn', t('dep.putIn'))}
                {th('value', t('dep.value'))}
                {th('result', t('dep.result'))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.account}>
                  <td
                    className={styles.mono}
                    title={r.account}
                  >
                    {r.role === 'depositor' ? shortAddress(r.account) : t(`dep.${r.role}`)}
                  </td>
                  <td className={styles.n}>{r.since ? formatDay(r.since) : '—'}</td>
                  <td className={styles.n}>{r.putIn > 0 ? formatUsdValue(r.putIn - r.takenOut) : '—'}</td>
                  <td className={styles.n}>{formatUsdValue(r.value)}</td>
                  <td className={clsx(styles.n, r.putIn > 0 && (r.earned >= 0 ? styles.up : styles.dn))}>
                    {r.putIn > 0 ? formatSignedFraction(r.result, 1) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <EmptyState title={t('dep.none')}>
            <p>{t('dep.noneBody')}</p>
          </EmptyState>
        )}
      </div>
    </section>
  );
};

/** Daily deposits up and withdrawals down from a middle line, as columns of square dots scaled to the busiest day. */
const DotColumns: React.FC<{ flows: { start: number; in: number; out: number }[]; label: string }> = ({
  flows,
  label,
}) => {
  const rows = 7;
  const cell = 4;
  const gap = 1.5;
  const step = cell + gap;
  const width = flows.length * step;
  const height = (rows * 2 + 1) * step;
  const max = Math.max(1, ...flows.map((f) => Math.max(f.in, f.out)));
  const dots = (value: number) => (value > 0 ? Math.max(1, Math.round((value / max) * rows)) : 0);
  return (
    <svg
      className={styles.cols}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
    >
      {flows.map((f, i) => {
        const up = dots(f.in);
        const down = dots(f.out);
        return (
          <g key={f.start}>
            {Array.from({ length: rows }, (_, k) => (
              <rect
                key={`u${k}`}
                x={i * step}
                y={(rows - 1 - k) * step}
                width={cell}
                height={cell}
                className={k < up ? styles.cu : styles.cf}
              />
            ))}
            {Array.from({ length: rows }, (_, k) => (
              <rect
                key={`d${k}`}
                x={i * step}
                y={(rows + 1 + k) * step}
                width={cell}
                height={cell}
                className={k < down ? styles.cd : styles.cf}
              />
            ))}
          </g>
        );
      })}
    </svg>
  );
};

export default StudioOverview;
