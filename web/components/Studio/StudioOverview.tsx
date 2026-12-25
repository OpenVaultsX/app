'use client';

import React, { useMemo, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import ShareChart from '@/components/ShareChart/ShareChart';
import { Link } from '@/i18n/routing';
import { deployment } from '@/lib/config/network';
import { useNow } from '@/lib/hooks/useNow';
import {
  formatCompactUsd,
  formatFraction,
  formatSignedFraction,
  formatSignedUsd,
  formatUsdValue,
  shortAddress,
} from '@/lib/utils/format';
import { hasMonth } from '@/lib/vaults/discover';
import { depositorFigures, holderResults } from '@/lib/vaults/stats';
import { dailyFlows, leaderFeeShares } from '@/lib/vaults/studio';
import { buttonClass } from '@/ui/Button/Button';
import DotBar from '@/ui/DotBar/DotBar';

import type { StudioProps } from './Studio';
import { studioHref } from './tabs';
import styles from './Studio.module.scss';

const PERIODS = [7, 30, 90] as const;
type Period = (typeof PERIODS)[number];
const DAY = 86_400;
/** The stake bar is full at this share of the vault (as on the cards). */
const STAKE_FULL = 0.4;

/** Overview: size and its change, depositors, flows as dot columns, fee earned, the stake, recent activity. */
const StudioOverview: React.FC<StudioProps> = ({ vault, details, history, stat }) => {
  const t = useTranslations('Studio');
  const now = useNow(60_000);
  const [period, setPeriod] = useState<Period>(30);
  const points = history?.points ?? [];
  const nav = points.map((p) => ({ time: p.time, value: p.nav }));
  const shown = nav.filter((p) => p.time >= now - period * DAY);
  const tvl = stat?.tvl ?? Number(details.netAssets ?? 0n) / 1e6;
  const before = nav.filter((p) => p.time <= now - period * DAY).at(-1)?.value;
  const change = before && before > 0 ? tvl / before - 1 : null;
  const flows = useMemo(() => dailyFlows(history?.activity ?? [], now, period), [history?.activity, now, period]);
  const totalIn = flows.reduce((s, f) => s + f.in, 0);
  const totalOut = flows.reduce((s, f) => s + f.out, 0);
  const price = details.sharePrice !== null ? Number(details.sharePrice) / 1e18 : null;
  const feeShares = history ? leaderFeeShares(history.holderEvents, details.state.leader) : null;
  const feeUsd = feeShares !== null && price !== null ? feeShares * price : null;
  const results =
    history && price !== null
      ? holderResults(history.holderEvents, price, details.state.leader, deployment ? [deployment.feeRouter] : [])
      : null;
  const figures = results ? depositorFigures(results) : null;
  const newDepositors = useMemo(() => {
    if (!history) return null;
    const leader = details.state.leader.toLowerCase();
    const first = new Map<string, number>();
    for (const e of [...history.holderEvents].sort((a, b) => a.time - b.time))
      if (e.kind === 'in' && e.account.toLowerCase() !== leader && !first.has(e.account.toLowerCase()))
        first.set(e.account.toLowerCase(), e.time);
    return [...first.values()].filter((time) => time >= now - period * DAY).length;
  }, [history, details.state.leader, now, period]);
  const recent = [...(history?.activity ?? [])]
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

  return (
    <>
      <div className={styles.acts}>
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
      </div>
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
          <b>{stat?.depositors ?? '—'}</b>
          <em>{newDepositors === null ? '—' : t('kpi.new', { count: newDepositors, days: period })}</em>
        </div>
        <div className={styles.kpi}>
          <span>{t('kpi.flows', { days: period })}</span>
          <b className={totalIn - totalOut >= 0 ? styles.up : styles.dn}>{formatSignedUsd(totalIn - totalOut, true)}</b>
          <em>{t('kpi.flowsSub', { in: formatCompactUsd(totalIn), out: formatCompactUsd(totalOut) })}</em>
        </div>
        <div className={styles.kpi}>
          <span>{t('kpi.fee')}</span>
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
                      {t(`activity.${a.kind}`, { amount: formatUsdValue(Number(a.amount) / 1e6) })}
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
        <section className={clsx(styles.card, styles.c4)}>
          <header>
            <h3>{t('fee.title')}</h3>
          </header>
          <div className={styles.cb}>
            <dl className={styles.kv}>
              <dt>{t('fee.rate')}</dt>
              <dd>{formatFraction(details.performanceFeeBps / 10_000, 1)}</dd>
              <dt>{t('fee.shares')}</dt>
              <dd>{feeShares === null ? '—' : feeShares.toFixed(4)}</dd>
              <dt>{t('fee.value')}</dt>
              <dd>{feeUsd === null ? '—' : formatUsdValue(feeUsd)}</dd>
            </dl>
            <p className={styles.note}>{t('fee.note')}</p>
          </div>
        </section>
        <section className={clsx(styles.card, styles.c4)}>
          <header>
            <h3>{t('stake.title')}</h3>
          </header>
          <div className={styles.cb}>
            <div className={styles.row}>
              <b className={styles.num}>{stat?.leaderStakeUsd != null ? formatUsdValue(stat.leaderStakeUsd) : '—'}</b>
              <span>{t('stake.ofVault', { pct: formatFraction(stake, 1) })}</span>
            </div>
            <div className={styles.meter}>
              <DotBar
                value={stake ?? 0}
                max={STAKE_FULL}
                label={t('kpi.stake')}
                text={t('stakeText', { pct: formatFraction(stake, 0) })}
              />
            </div>
            <p className={styles.note}>
              {t('stake.min', { pct: formatFraction(details.minLeaderShareBps / 10_000, 0) })}
            </p>
            {!details.state.emergency ? (
              <Link
                href={`/vault/${vault}#deposit`}
                className={buttonClass({ theme: 'secondary', size: 'small', className: styles.meter })}
              >
                {t('stake.add')}
              </Link>
            ) : null}
          </div>
        </section>
        <section className={clsx(styles.card, styles.c4)}>
          <header>
            <h3>{t('results.title')}</h3>
          </header>
          <div className={styles.cb}>
            {figures?.inProfit != null ? (
              <>
                <div className={styles.row}>
                  <span>{t('results.inProfit')}</span>
                  <b className={styles.num}>{formatFraction(figures.inProfit, 0)}</b>
                </div>
                <div className={styles.meter}>
                  <DotBar
                    value={figures.inProfit}
                    max={1}
                    tone="up"
                    label={t('results.inProfit')}
                    text={formatFraction(figures.inProfit, 0)}
                  />
                </div>
              </>
            ) : (
              <p className={styles.empty}>{t('results.none')}</p>
            )}
            <dl className={styles.kv}>
              <dt>{t('results.median')}</dt>
              <dd>{formatSignedFraction(figures?.median ?? null, 1)}</dd>
              <dt>{t('results.month')}</dt>
              <dd>{stat && hasMonth(stat) ? formatSignedFraction(stat.month, 1) : '—'}</dd>
              <dt>{t('results.drawdown')}</dt>
              <dd>{stat?.maxDrawdown ? `−${formatFraction(stat.maxDrawdown)}` : '—'}</dd>
            </dl>
            <Link
              href={studioHref(vault, 'depositors')}
              className={buttonClass({ theme: 'secondary', size: 'small', className: styles.meter })}
            >
              {t('results.see')}
            </Link>
          </div>
        </section>
      </div>
    </>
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
