'use client';

import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { terminalHref } from '@/components/AppShell/appPaths';
import EmergencyPanel from '@/components/EmergencyPanel/EmergencyPanel';
import OutsideFunds from '@/components/OutsideFunds/OutsideFunds';
import { studioHref } from '@/components/Studio/tabs';
import SuspicionNotice from '@/components/SuspicionNotice/SuspicionNotice';
import Ticket from '@/components/Ticket/Ticket';
import InkDot from '@/components/VaultArt/InkDot';
import { leaderName, ModeTag, RiskBadge, SaveButton } from '@/components/VaultBits/VaultBits';
import VaultReadiness from '@/components/VaultReadiness/VaultReadiness';
import { Link } from '@/i18n/routing';
import { explorerUrl } from '@/lib/config/network';
import { useOutsideFunds } from '@/lib/hooks/useOutsideFunds';
import { useVault } from '@/lib/hooks/useVault';
import { useOurVaultDetail } from '@/lib/hooks/useVaultDetail';
import { useVaultHistory } from '@/lib/hooks/useVaultHistory';
import { useVaultReadiness } from '@/lib/hooks/useVaultReadiness';
import { useVaultStats } from '@/lib/hooks/useVaultStats';
import { useVaultSuspicion } from '@/lib/hooks/useVaultSuspicion';
import { TradingMode } from '@/lib/types/vault';
import { sameAddress } from '@/lib/utils/address';
import {
  formatCompactUsd,
  formatDrawdown,
  formatFraction,
  formatSharePrice,
  formatSignedFraction,
  sharesToNumber,
  shortAddress,
  usdcToNumber,
} from '@/lib/utils/format';
import { kindOfMode } from '@/lib/vaults/kinds';
import { hasMonth, STAKE_FULL } from '@/lib/vaults/discover';
import { DAY } from '@/lib/vaults/stats';
import Button from '@/ui/Button/Button';
import DotBar from '@/ui/DotBar/DotBar';

import styles from './Factsheet.module.scss';
import FactsheetTabs, { type FactsheetTab } from './FactsheetTabs';
import HistoryChart from './HistoryChart';
import KeyFigure from './KeyFigure';
import Protect from './Protect';

/**
 * A vault's page as a factsheet: who leads it and its key numbers, the share price with its falls from the peak, the
 * positions, activity, depositors, terms and leader in tabs, and the deposit / withdraw ticket beside them with what
 * the contract protects. The leader's own tools (settings, API key, readiness) stay on the page as before.
 */
const Factsheet: React.FC<{ vault: Address }> = ({ vault }) => {
  const t = useTranslations('Factsheet');
  const tc = useTranslations('PerfChart');
  const { details, user, isLoading, error } = useVault(vault);
  const history = useVaultHistory(vault);
  const priceNow = details?.sharePrice != null ? sharesToNumber(details.sharePrice) : null;
  const detail = useOurVaultDetail(vault, details ? kindOfMode(details.state.mode) : 'public', priceNow);
  const { byAddress, stats } = useVaultStats();
  const stat = byAddress(vault);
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

  const isLeader = sameAddress(user, details.state.leader);
  const strict = details.state.mode === TradingMode.Strict;
  // The share price's 24-hour change from the samples (with the price now as the last point); a vault younger than a
  // day shows its change since launch instead (shares start at $1.0000), whatever the samples did.
  const points = detail.series.byPeriod.allTime.price ?? [];
  const last = points.at(-1);
  const dayAgo = last ? points.filter((p) => p.time <= last.time - DAY).at(-1) : undefined;
  const day = last && dayAgo ? last.value / dayAgo.value - 1 : null;
  const sinceLaunch = priceNow !== null ? priceNow - 1 : null;
  const series = detail.series;
  const failedSamples = series.priceSamples?.failed ?? 0;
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
  const explorer = explorerUrl('address', vault);
  const inProfit = stat?.inProfit ?? null;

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
          <Link
            href={terminalHref(vault)}
            className={styles.stripLink}
          >
            {t('terminal')}
          </Link>
        </div>
      ) : null}
      {details.state.emergency ? <EmergencyPanel vault={vault} /> : null}
      <SuspicionNotice suspicion={suspicion} />
      {/* An API vault is on the leader's conscience: no "outside the share price" warning (owner, 2026-12-27). */}
      {details.state.mode === TradingMode.Strict ? (
        <OutsideFunds
          vault={vault}
          items={outside.items}
          total={outside.total}
        />
      ) : null}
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
                href={explorer}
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

      <div className={styles.vgrid}>
        <section
          className={styles.vchart}
          aria-label={t('chart.label')}
        >
          <HistoryChart
            data={series.byPeriod}
            valueLabel={series.source === 'portfolio' ? tc('accountValue') : tc('tvl')}
            ariaLabel={t('chart.aria', { name: details.name })}
            captions={
              series.source === 'portfolio' && series.scope === 'perp'
                ? { pnl: t('chart.captionPnl'), value: t('chart.captionValue'), return: t('chart.captionReturn') }
                : undefined
            }
            note={(_period, mode) =>
              mode === 'price'
                ? failedSamples > 0
                  ? t('chart.samplesFailed', { failed: failedSamples, asked: series.priceSamples?.asked ?? 0 })
                  : t('chart.priceNote')
                : series.source === 'portfolio'
                  ? t('chart.accountNote')
                  : series.status === 'error'
                    ? t('chart.accountFailed')
                    : null
            }
            empty={
              <div className={styles.empty}>
                <h3>
                  {series.status === 'loading'
                    ? t('chart.loading')
                    : series.status === 'error'
                      ? t('chart.failed')
                      : t('chart.none')}
                </h3>
                <p>
                  {series.status === 'error'
                    ? t('chart.failedBody')
                    : series.status === 'ready'
                      ? t('chart.noneBody')
                      : null}
                </p>
              </div>
            }
          />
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
        <dl className={clsx(styles.kstrip, styles.vkeys)}>
          <KeyFigure
            label={t('k.price')}
            value={details.sharePrice ? formatSharePrice(details.sharePrice) : '—'}
            sub={
              day !== null ? (
                <>
                  <span className={day >= 0 ? styles.up : styles.dn}>{formatSignedFraction(day, 1)}</span> {t('k.day')}
                </>
              ) : sinceLaunch !== null ? (
                <>
                  <span className={sinceLaunch >= 0 ? styles.up : styles.dn}>
                    {formatSignedFraction(sinceLaunch, 2)}
                  </span>{' '}
                  {t('k.sinceLaunch')}
                </>
              ) : (
                t('k.priceStart')
              )
            }
          />
          <KeyFigure
            label={t('k.tvl')}
            value={formatCompactUsd(stat?.tvl ?? usdcToNumber(details.netAssets ?? 0n))}
            sub={t('k.tvlSub')}
          />
          <KeyFigure
            label={t('k.month')}
            value={
              stat && hasMonth(stat) && !stat.stopped
                ? formatSignedFraction(stat.month, 1)
                : stat?.stopped
                  ? '—'
                  : t('k.new')
            }
            sub={stat && !hasMonth(stat) && !stat.stopped ? t('k.days', { days: stat.ageDays ?? 0 }) : t('k.monthSub')}
            tone={
              stat && hasMonth(stat) && !stat.stopped ? ((stat.month ?? 0) >= 0 ? styles.up : styles.dn) : undefined
            }
          />
          <KeyFigure
            label={t('k.all')}
            value={formatSignedFraction(stat?.sinceLaunch ?? null, 1)}
            sub={t('k.record', { days: stat?.ageDays ?? 0 })}
            tone={(stat?.sinceLaunch ?? 0) >= 0 ? styles.up : styles.dn}
          />
          <KeyFigure
            label={t('k.drawdown')}
            value={formatDrawdown(stat?.maxDrawdown)}
            sub={t('k.drawdownSub')}
            tone={stat?.maxDrawdown ? styles.dn : undefined}
          />
          <KeyFigure
            label={t('k.depositors')}
            value={stat?.depositors ?? '—'}
            sub={inProfit !== null ? t('k.inProfit', { pct: formatFraction(inProfit, 0) }) : undefined}
          >
            {inProfit !== null ? (
              <DotBar
                value={inProfit}
                max={1}
                rows={2}
                tone="up"
                label={t('k.inProfitLabel')}
                text={t('k.inProfit', { pct: formatFraction(inProfit, 0) })}
              />
            ) : null}
          </KeyFigure>
          <KeyFigure
            label={t('k.stake')}
            value={formatFraction(stat?.leaderStake ?? null, 0)}
            sub={
              stat?.leaderStakeUsd != null ? t('k.stakeSub', { usd: formatCompactUsd(stat.leaderStakeUsd) }) : undefined
            }
          >
            {stat?.leaderStake ? (
              <DotBar
                value={stat.leaderStake}
                max={STAKE_FULL}
                rows={2}
                label={t('k.stake')}
                text={t('k.stakeText', { pct: formatFraction(stat.leaderStake, 0) })}
              />
            ) : null}
          </KeyFigure>
        </dl>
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
