'use client';

import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import EmergencyPanel from '@/components/EmergencyPanel/EmergencyPanel';
import OutsideFunds from '@/components/OutsideFunds/OutsideFunds';
import { studioHref } from '@/components/Studio/tabs';
import ShareChart, { DrawdownBand, worstDrawdown } from '@/components/ShareChart/ShareChart';
import SuspicionNotice from '@/components/SuspicionNotice/SuspicionNotice';
import Ticket from '@/components/Ticket/Ticket';
import InkDot from '@/components/VaultArt/InkDot';
import { leaderName, ModeTag, RiskBadge, SaveButton } from '@/components/VaultBits/VaultBits';
import VaultReadiness from '@/components/VaultReadiness/VaultReadiness';
import { Link } from '@/i18n/routing';
import { chain } from '@/lib/config/network';
import { useOutsideFunds } from '@/lib/hooks/useOutsideFunds';
import { useVault } from '@/lib/hooks/useVault';
import { useVaultHistory } from '@/lib/hooks/useVaultHistory';
import { useVaultReadiness } from '@/lib/hooks/useVaultReadiness';
import { useVaultStats } from '@/lib/hooks/useVaultStats';
import { useVaultSuspicion } from '@/lib/hooks/useVaultSuspicion';
import { TradingMode } from '@/lib/types/vault';
import {
  formatCompactUsd,
  formatFraction,
  formatSharePrice,
  formatSignedFraction,
  shortAddress,
} from '@/lib/utils/format';
import { hasMonth } from '@/lib/vaults/discover';
import Button from '@/ui/Button/Button';
import DotBar from '@/ui/DotBar/DotBar';

import styles from './Factsheet.module.scss';
import FactsheetTabs, { type FactsheetTab } from './FactsheetTabs';
import Protect from './Protect';

const PERIODS = ['7', '30', '90', 'all'] as const;
type Period = (typeof PERIODS)[number];
const DAY = 86_400;

/**
 * A vault's page as a factsheet: who leads it and its key numbers, the share price with its falls from the peak, the
 * positions, activity, depositors, terms and leader in tabs, and the deposit / withdraw ticket beside them with what
 * the contract protects. The leader's own tools (settings, API key, readiness) stay on the page as before.
 */
const Factsheet: React.FC<{ vault: Address }> = ({ vault }) => {
  const t = useTranslations('Factsheet');
  const { details, user, isLoading, error } = useVault(vault);
  const history = useVaultHistory(vault);
  const { byAddress, stats } = useVaultStats();
  const stat = byAddress(vault);
  const [period, setPeriod] = useState<Period>('90');
  const [tab, setTab] = useState<FactsheetTab>('positions');
  const [copied, setCopied] = useState(false);
  const tabsRef = useRef<HTMLElement>(null);
  const readiness = useVaultReadiness(vault, details ?? null);
  const outside = useOutsideFunds(vault, details ?? null);
  const suspicion = useVaultSuspicion(vault, {
    hasKey: details?.state.mode === TradingMode.Agent,
    trackedVaults: outside.trackedVaults,
    outside: outside.items,
  });

  // From a Deposit link (#deposit, #withdraw): the ticket exists once the vault has loaded; go there then.
  const jumped = useRef(false);
  const loaded = Boolean(details);
  useEffect(() => {
    if (!loaded || jumped.current) return;
    const hash = window.location.hash;
    if (hash !== '#deposit' && hash !== '#withdraw') return;
    jumped.current = true;
    document.getElementById('deposit')?.scrollIntoView({ block: 'start' });
    document
      .getElementById(hash === '#withdraw' ? 'withdraw-amount' : 'deposit-amount')
      ?.focus({ preventScroll: true });
  }, [loaded]);

  if (isLoading) return <p className={styles.note}>{t('loading')}</p>;
  if (error || !details) return <p className={styles.note}>{t('notFound')}</p>;

  const isLeader = user?.toLowerCase() === details.state.leader.toLowerCase();
  const strict = details.state.mode === TradingMode.Strict;
  const points = (history.data?.points ?? []).map((p) => ({ time: p.time, value: p.sharePrice }));
  const last = points.at(-1);
  const shown = period === 'all' || !last ? points : points.filter((p) => p.time >= last.time - Number(period) * DAY);
  const series = shown.length >= 2 ? shown : points;
  const change = series.length >= 2 ? series[series.length - 1].value / series[0].value - 1 : null;
  const dayAgo = last ? points.filter((p) => p.time <= last.time - DAY).at(-1) : undefined;
  const day = last && dayAgo ? last.value / dayAgo.value - 1 : null;
  const fresh = points.length < 2;
  const openTab = (next: FactsheetTab) => {
    setTab(next);
    tabsRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };
  const share = () => {
    void navigator.clipboard?.writeText(window.location.href).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  const explorer = chain.blockExplorers?.default.url;
  const key = (
    label: string,
    value: React.ReactNode,
    sub?: React.ReactNode,
    tone?: string,
    extra?: React.ReactNode,
  ) => (
    <div>
      <dt>{label}</dt>
      <dd className={tone}>{value}</dd>
      {sub ? <dd className={styles.ks}>{sub}</dd> : null}
      {extra}
    </div>
  );

  return (
    <div className={styles.page}>
      {isLeader ? (
        <div className={styles.strip}>
          <span>{t('yours')}</span>
          <Link
            href={studioHref(vault)}
            className={styles.stripLink}
          >
            {t('studio')}
          </Link>
          <Link
            href={studioHref(vault, 'settings')}
            className={styles.stripLink}
          >
            {strict ? t('manage') : t('apiKey')}
          </Link>
          {strict ? (
            <Link
              href={`/vault/${vault}/trade`}
              className={styles.stripLink}
            >
              {t('terminal')}
            </Link>
          ) : null}
        </div>
      ) : null}
      {details.state.emergency ? <EmergencyPanel vault={vault} /> : null}
      <SuspicionNotice suspicion={suspicion} />
      <OutsideFunds
        vault={vault}
        items={outside.items}
        total={outside.total}
      />
      {isLeader && !readiness.ready && !readiness.loading && !details.state.emergency ? (
        <VaultReadiness
          vault={vault}
          details={details}
          steps={readiness.steps}
          isLeader={isLeader}
          compact
        />
      ) : null}

      <header className={styles.vhead}>
        <InkDot
          seed={vault}
          monthReturn={stat?.month ?? null}
          className={styles.vmark}
        />
        <div className={styles.vtitle}>
          <h1>{details.name}</h1>
          <div className={styles.vmeta}>
            <span>
              {t('by')}{' '}
              <button
                type="button"
                className={styles.lnk}
                onClick={() => openTab('leader')}
              >
                {stat ? leaderName(stat) : shortAddress(details.state.leader)}
              </button>
            </span>
            <ModeTag vault={{ mode: strict ? 'public' : 'api' }} />
            <span className={clsx(styles.pill, details.state.emergency && styles.pillStop)}>
              {details.state.emergency ? t('stopped') : t('live')}
            </span>
            {stat ? <RiskBadge vault={stat} /> : null}
            {explorer ? (
              <a
                className={styles.ver}
                href={`${explorer}/address/${vault}`}
                target="_blank"
                rel="noreferrer"
              >
                {t('contract')}
              </a>
            ) : null}
          </div>
        </div>
        <div className={styles.vacts}>
          <SaveButton vault={{ address: vault }} />
          <Button
            size="small"
            theme="secondary"
            onClick={share}
          >
            {copied ? t('copied') : t('share')}
          </Button>
        </div>
      </header>

      <dl className={styles.kstrip}>
        {key(
          t('k.price'),
          details.sharePrice ? formatSharePrice(details.sharePrice) : '—',
          fresh ? (
            t('k.priceStart')
          ) : (
            <>
              <span className={(day ?? 0) >= 0 ? styles.up : styles.dn}>{formatSignedFraction(day)}</span> {t('k.day')}
            </>
          ),
        )}
        {key(t('k.tvl'), formatCompactUsd(stat?.tvl ?? Number(details.netAssets ?? 0n) / 1e6), t('k.tvlSub'))}
        {key(
          t('k.month'),
          stat && hasMonth(stat) && !stat.stopped
            ? formatSignedFraction(stat.month, 1)
            : stat?.stopped
              ? '—'
              : t('k.new'),
          stat && !hasMonth(stat) && !stat.stopped ? t('k.days', { days: stat.ageDays ?? 0 }) : t('k.monthSub'),
          stat && hasMonth(stat) && !stat.stopped ? ((stat.month ?? 0) >= 0 ? styles.up : styles.dn) : undefined,
        )}
        {key(
          t('k.all'),
          formatSignedFraction(stat?.sinceLaunch ?? null, 1),
          t('k.record', { days: stat?.ageDays ?? 0 }),
          (stat?.sinceLaunch ?? 0) >= 0 ? styles.up : styles.dn,
        )}
        {key(
          t('k.drawdown'),
          stat?.maxDrawdown ? `−${formatFraction(stat.maxDrawdown)}` : '—',
          t('k.drawdownSub'),
          stat?.maxDrawdown ? styles.dn : undefined,
        )}
        {key(
          t('k.depositors'),
          stat?.depositors ?? '—',
          stat?.inProfit !== null && stat?.inProfit !== undefined
            ? t('k.inProfit', { pct: formatFraction(stat.inProfit, 0) })
            : undefined,
          undefined,
          stat?.inProfit !== null && stat?.inProfit !== undefined ? (
            <DotBar
              value={stat.inProfit}
              max={1}
              rows={2}
              tone="up"
              label={t('k.inProfitLabel')}
              text={t('k.inProfit', { pct: formatFraction(stat.inProfit, 0) })}
            />
          ) : null,
        )}
        {key(
          t('k.stake'),
          formatFraction(stat?.leaderStake ?? null, 0),
          stat?.leaderStakeUsd !== null && stat?.leaderStakeUsd !== undefined
            ? t('k.stakeSub', { usd: formatCompactUsd(stat.leaderStakeUsd) })
            : undefined,
          undefined,
          stat?.leaderStake ? (
            <DotBar
              value={stat.leaderStake}
              max={0.4}
              rows={2}
              label={t('k.stake')}
              text={t('k.stakeText', { pct: formatFraction(stat.leaderStake, 0) })}
            />
          ) : null,
        )}
      </dl>

      <div className={styles.vgrid}>
        <section
          className={styles.vchart}
          aria-label={t('chart.label')}
        >
          <div className={styles.chead}>
            <div>
              <span className={styles.lab}>{t('k.price')}</span>
              <span className={styles.px}>{details.sharePrice ? formatSharePrice(details.sharePrice) : '—'}</span>
              {!fresh ? (
                <>
                  <span className={clsx(styles.chg, (change ?? 0) >= 0 ? styles.up : styles.dn)}>
                    {formatSignedFraction(change)}
                  </span>
                  <span className={styles.per}>
                    {period === 'all' ? t('chart.sinceLaunch') : t('chart.over', { days: period })}
                  </span>
                </>
              ) : null}
            </div>
            <span
              className={styles.seg}
              role="group"
              aria-label={t('chart.period')}
            >
              {PERIODS.map((p) => (
                <button
                  key={p}
                  type="button"
                  aria-pressed={period === p}
                  className={clsx(period === p && styles.on)}
                  onClick={() => setPeriod(p)}
                >
                  {p === 'all' ? t('chart.all') : t('chart.days', { days: p })}
                </button>
              ))}
            </span>
          </div>
          {fresh ? (
            <div className={styles.empty}>
              <h3>{history.isLoading ? t('chart.loading') : t('chart.none')}</h3>
              {history.isLoading ? null : <p>{t('chart.noneBody')}</p>}
            </div>
          ) : (
            <>
              <ShareChart
                points={series}
                height={270}
                label={t('chart.aria', { name: details.name })}
              />
              <div className={styles.ddlab}>
                <span>{t('chart.drawdown')}</span>
                <b>{t('chart.worst', { pct: formatFraction(worstDrawdown(series)) })}</b>
              </div>
              <DrawdownBand
                points={series}
                label={t('chart.drawdownAria')}
              />
            </>
          )}
        </section>
        <aside
          className={styles.vside}
          aria-label={t('ticket')}
        >
          <Ticket vault={vault} />
          <Protect
            details={details}
            stat={stat}
            onTerms={() => openTab('terms')}
          />
        </aside>
        <section
          ref={tabsRef}
          className={styles.vtabs}
        >
          <FactsheetTabs
            vault={vault}
            details={details}
            history={history.data}
            stat={stat}
            all={stats}
            user={user}
            tab={tab}
            onTab={setTab}
          />
        </section>
      </div>
    </div>
  );
};

export default Factsheet;
