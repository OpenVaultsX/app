'use client';

import React, { useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { useAccount } from 'wagmi';

import { vaultHref } from '@/components/AppShell/appPaths';
import ShareChart from '@/components/ShareChart/ShareChart';
import Sparkline from '@/components/Sparkline/Sparkline';
import {
  DepositAction,
  LeaderMark,
  leaderName,
  RiskBadge,
  SaveButton,
  useGapHint,
} from '@/components/VaultBits/VaultBits';
import { Link } from '@/i18n/routing';
import { useStableRanking } from '@/lib/hooks/useStableRanking';
import {
  formatBps,
  formatCompactUsd,
  formatDrawdown,
  formatDuration,
  formatFraction,
  formatSignedFraction,
} from '@/lib/utils/format';
import {
  curated,
  CURATED_KEYS,
  type CuratedKey,
  depositorsText,
  heroSeries,
  isLedBy,
  RANKED_MIN_TVL,
  riskLevel,
  STAKE_FULL,
  topThisMonth,
  vaultOfTheWeek,
  VOTW_MIN_DAYS,
  VOTW_MIN_DRAWDOWN,
} from '@/lib/vaults/discover';
import type { VaultStats } from '@/lib/vaults/stats';
import { buttonClass } from '@/ui/Button/Button';
import DotBar from '@/ui/DotBar/DotBar';

import styles from './Discover.module.scss';
import VaultCard from './VaultCard';

/** The least value a ranked vault holds and the drawdown floor of the score, as the ranking rules print them. */
const RANKED_MIN_TVL_TEXT = formatCompactUsd(RANKED_MIN_TVL);
const VOTW_FLOOR_TEXT = formatFraction(VOTW_MIN_DRAWDOWN, 0);

/**
 * Vault of the week beside Top this month, then the curated lists over leader cards. Every one of them is a stable
 * ranking (lib/vaults/ranking): computed once the list's sources have all answered (`settled`; skeleton rows before),
 * from that one answer, and re-ranked at most once a minute, so rows never swap while reads land.
 */
const DiscoverTop: React.FC<{ vaults: VaultStats[]; settled: boolean }> = ({ vaults, settled }) => {
  const t = useTranslations('Discover');
  const [tab, setTab] = useState<CuratedKey>('top');
  const candidates = settled ? vaults : null;
  const weekRank = useStableRanking(candidates, (list) => {
    const best = vaultOfTheWeek(list);
    return best ? [best] : [];
  });
  const top = useStableRanking(candidates, (list) => topThisMonth(list));
  // Each tab is its own ranking: switching shows that tab's order at once; only refreshes within a tab are held.
  const list = useStableRanking(candidates, (list) => curated(list, tab), tab);
  if (!top || !weekRank || !list) {
    return (
      <div className={styles.dtop}>
        <section className={styles.votw}>
          <span className={styles.sk} />
          <span className={clsx(styles.sk, styles.skTall)} />
        </section>
        <section className={styles.toplist}>
          <span className={styles.sk} />
          <span className={styles.sk} />
          <span className={styles.sk} />
        </section>
      </div>
    );
  }
  const week = weekRank[0] ?? null;
  const best = Math.max(0.001, ...top.map((v) => v.month ?? 0));

  return (
    <>
      <div className={styles.dtop}>
        {week ? (
          <VaultOfTheWeek vault={week} />
        ) : (
          <section
            className={styles.votw}
            aria-label={t('votw.title')}
          >
            <div className={styles.eyebrow}>
              {t('votw.title')}
              <span>{t('votw.rule', { days: VOTW_MIN_DAYS, tvl: RANKED_MIN_TVL_TEXT, floor: VOTW_FLOOR_TEXT })}</span>
            </div>
            <p className={styles.votwNone}>{t('votw.none', { days: VOTW_MIN_DAYS, tvl: RANKED_MIN_TVL_TEXT })}</p>
          </section>
        )}
        <section
          className={styles.toplist}
          aria-label={t('top.title')}
        >
          {/* The same eyebrow as Vault of the week: the title in the accent, its rule beside it. */}
          <header className={styles.eyebrow}>
            {t('top.title')}
            <span>{t('top.rule', { tvl: RANKED_MIN_TVL_TEXT })}</span>
          </header>
          {top.length === 0 ? <p className={styles.topNone}>{t('top.none', { tvl: RANKED_MIN_TVL_TEXT })}</p> : null}
          {top.map((v, i) => (
            <Link
              key={v.address}
              href={vaultHref(v)}
              className={styles.trow}
            >
              <span className={styles.rk}>{i + 1}</span>
              <LeaderMark vault={v} />
              <span className={styles.t}>
                <b>{v.name}</b>
                <span className={styles.s}>
                  {t('top.sub', { leader: leaderName(v), risk: t(`risk${riskLevel(v)}`) })}
                </span>
                <DotBar
                  value={Math.max(0, v.month ?? 0)}
                  max={best}
                  rows={2}
                  tone={(v.month ?? 0) >= 0 ? 'up' : 'down'}
                  label={t('top.barLabel')}
                  text={t('top.barText', { pct: formatSignedFraction(v.month, 1) })}
                />
              </span>
              <Sparkline
                values={heroSeries(v).map((p) => p.value)}
                times={heroSeries(v).map((p) => p.time)}
                className={styles.trowSpark}
              />
              <span className={clsx(styles.n, (v.month ?? 0) >= 0 ? styles.up : styles.dn)}>
                {formatSignedFraction(v.month, 1)}
              </span>
            </Link>
          ))}
          <div className={styles.tfoot}>
            <a href="#all-vaults">{t('top.all')}</a>
          </div>
        </section>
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

const VaultOfTheWeek: React.FC<{ vault: VaultStats }> = ({ vault: v }) => {
  const t = useTranslations('Discover');
  const { address } = useAccount();
  const href = vaultHref(v);
  const hint = useGapHint();
  const term = (label: string, value: React.ReactNode, tone?: string, extra?: React.ReactNode, why?: string) => (
    <div title={why}>
      <dt className={why ? styles.hlp : undefined}>{label}</dt>
      <dd className={tone}>{value}</dd>
      {extra}
    </div>
  );
  const series = heroSeries(v);
  const profitKnown = v.inProfit !== null && v.inProfit !== undefined;
  return (
    <section
      className={styles.votw}
      aria-label={t('votw.title')}
    >
      <div className={styles.eyebrow}>
        {t('votw.title')}
        <span>{t('votw.rule', { days: VOTW_MIN_DAYS, tvl: RANKED_MIN_TVL_TEXT, floor: VOTW_FLOOR_TEXT })}</span>
      </div>
      <div className={styles.vwho}>
        <LeaderMark vault={v} />
        <div className={styles.vwhoText}>
          <h2>
            <Link href={href}>{v.name}</Link>
          </h2>
          <span>
            {t('votw.by', {
              leader: leaderName(v),
              days: v.ageDays ?? 0,
              mode: t(`mode.${v.mode}`),
            })}
          </span>
        </div>
        <div className={styles.vret}>
          <b className={(v.month ?? 0) >= 0 ? styles.up : styles.dn}>{formatSignedFraction(v.month, 1)}</b>
          <small>{t('votw.last30')}</small>
        </div>
      </div>
      {series.length >= 2 ? (
        <ShareChart
          points={series}
          height={180}
          relative
          zero
          label={t('votw.chart', { name: v.name })}
        />
      ) : null}
      <dl className={styles.vterms}>
        {term(
          t('stat.maxDrawdown'),
          formatDrawdown(v.maxDrawdown),
          v.maxDrawdown ? styles.dn : undefined,
          null,
          hint(v, 'maxDrawdown'),
        )}
        {term(
          t('stat.stake'),
          formatFraction(v.leaderStake, 0),
          undefined,
          <DotBar
            value={v.leaderStake ?? 0}
            max={STAKE_FULL}
            label={t('card.stake')}
            text={t('card.stakeText', { pct: formatFraction(v.leaderStake, 0) })}
          />,
          hint(v, 'leaderStake'),
        )}
        {term(
          t('stat.fee'),
          v.feeBps === null ? '—' : formatBps(v.feeBps),
          undefined,
          null,
          v.feeBps === null ? hint(v, 'feeBps') : t('votw.feeTitle', { fee: formatBps(v.feeBps) }),
        )}
        {term(
          t('stat.lockup'),
          v.lockupSeconds === null ? '—' : v.lockupSeconds ? formatDuration(v.lockupSeconds) : t('votw.none2'),
          undefined,
          null,
          hint(v, 'lockupSeconds'),
        )}
        {profitKnown
          ? term(
              t('stat.inProfit'),
              formatFraction(v.inProfit ?? 0, 0),
              styles.up,
              <DotBar
                value={v.inProfit ?? 0}
                max={1}
                tone="up"
                label={t('card.inProfitLabel')}
                text={t('card.inProfitText', { pct: formatFraction(v.inProfit ?? 0, 0) })}
              />,
            )
          : term(
              t('stat.depositors'),
              depositorsText(v),
              undefined,
              null,
              hint(v, 'inProfit') ?? hint(v, 'depositors'),
            )}
        {term(
          t('stat.risk'),
          <RiskBadge
            vault={v}
            short
          />,
        )}
      </dl>
      <div className={styles.vacts}>
        {isLedBy(v, address) ? (
          <Link
            href={href}
            className={buttonClass({ theme: 'secondary', className: styles.large })}
          >
            {t('card.openYours')}
          </Link>
        ) : (
          <DepositAction
            vault={v}
            href={href}
            size="medium"
            className={styles.large}
          />
        )}
        <SaveButton
          vault={v}
          size="medium"
        />
        <Link
          href={href}
          className={buttonClass({ theme: 'secondary' })}
        >
          {t('votw.full')}
        </Link>
        <span className={styles.note}>
          {profitKnown
            ? t('votw.foot', { tvl: formatCompactUsd(v.tvl), depositors: depositorsText(v) })
            : t('votw.footTvl', { tvl: formatCompactUsd(v.tvl) })}
        </span>
      </div>
    </section>
  );
};

export default DiscoverTop;
