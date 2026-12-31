'use client';

import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { terminalHref } from '@/components/AppShell/appPaths';
import EmergencyPanel from '@/components/EmergencyPanel/EmergencyPanel';
import MoneyPanel from '@/components/MoneyPanel/MoneyPanel';
import OutsideFunds from '@/components/OutsideFunds/OutsideFunds';
import { studioHref } from '@/components/Studio/tabs';
import SuspicionNotice from '@/components/SuspicionNotice/SuspicionNotice';
import { useSyncReport } from '@/components/SyncStatus/SyncStatus';
import Ticket from '@/components/Ticket/Ticket';
import KeyFigure, { KeyStrip } from '@/components/KeyFigure/KeyFigure';
import InkDot from '@/components/VaultArt/InkDot';
import { leaderName, ModeTag, RiskBadge, SaveButton } from '@/components/VaultBits/VaultBits';
import VaultReadiness from '@/components/VaultReadiness/VaultReadiness';
import { Link } from '@/i18n/routing';
import { explorerUrl } from '@/lib/config/network';
import { useOutsideFunds } from '@/lib/hooks/useOutsideFunds';
import { useVault } from '@/lib/hooks/useVault';
import { useOurVaultDetail } from '@/lib/hooks/useVaultDetail';
import { useVaultHistory } from '@/lib/hooks/useVaultHistory';
import { useVaultDraft } from '@/lib/hooks/useVaultDraft';
import { useVaultReadiness } from '@/lib/hooks/useVaultReadiness';
import { useRoleSettled } from '@/lib/hooks/useRoleSettled';
import { useVaultStats } from '@/lib/hooks/useVaultStats';
import { useVaultSuspicion } from '@/lib/hooks/useVaultSuspicion';
import { useOurVaultSync } from '@/lib/hooks/useVaultSync';
import { TradingMode } from '@/lib/types/vault';
import { sameAddress } from '@/lib/utils/address';
import {
  formatCompactUsd,
  formatDrawdown,
  formatFraction,
  formatSignedFraction,
  sharesToNumber,
  shortAddress,
  usdcToNumber,
} from '@/lib/utils/format';
import { kindOfMode } from '@/lib/vaults/kinds';
import { gapOf } from '@/lib/vaults/stats';
import Button, { buttonClass } from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';
import DotBar from '@/ui/DotBar/DotBar';
import Tag from '@/ui/Tag/Tag';

import EmptyState from '@/ui/EmptyState/EmptyState';
import styles from './Factsheet.module.scss';
import FactsheetTabs, { type FactsheetTab } from './FactsheetTabs';
import HistoryChart from './HistoryChart';

/**
 * A vault's page as a factsheet: who leads it, the chart (PnL and share price), four key numbers, the positions,
 * activity, depositors, terms and leader in tabs, and the deposit / withdraw ticket beside them. The leader gets a
 * strip with two ways on: Manage (the studio) and Trade (the terminal).
 */
const Factsheet: React.FC<{ vault: Address }> = ({ vault }) => {
  const t = useTranslations('Factsheet');
  const tc = useTranslations('PerfChart');
  const { details, user, isLoading, error, sync } = useVault(vault);
  const history = useVaultHistory(vault);
  const priceNow = details?.sharePrice != null ? sharesToNumber(details.sharePrice) : null;
  const detail = useOurVaultDetail(vault, details ? kindOfMode(details.state.mode) : 'public', priceNow);
  const { byAddress, stats, sync: listSync } = useVaultStats();
  const stat = byAddress(vault);
  // The shell's sync bar: the vault's reads and the list's (the key figures come from it), the vault's account and
  // its portfolio on Hyperliquid.
  useSyncReport(useOurVaultSync(vault, sync, listSync, { kind: details ? kindOfMode(details.state.mode) : undefined }));
  const [tab, setTab] = useState<FactsheetTab>('positions');
  const [copied, setCopied] = useState(false);
  const tabsRef = useRef<HTMLElement>(null);
  const readiness = useVaultReadiness(vault, details ?? null);
  // A public vault its leader has not started: no deposit, no order, not in the lists.
  const { draft } = useVaultDraft(details?.state.mode === TradingMode.Strict ? vault : undefined);
  const roleSettled = useRoleSettled();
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

  // Who is looking is known once the wallet has reconnected (useRoleSettled); until then the role-dependent parts
  // (the leader's strip and setup block, a visitor's save and share buttons) hold their place and show nothing.
  const isLeader = roleSettled && sameAddress(user, details.state.leader);
  const strict = details.state.mode === TradingMode.Strict;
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
  // The result since launch and the drawdown mix the two sources: the ranked time-weighted figure from the account's
  // portfolio on Hyperliquid, read beside the contract's statistics. Until both answered they stay "—" (the figure
  // would otherwise show one value and then another); once they have, a record without portfolio samples (a vault
  // minutes old) falls back to the share price's own change from $1.0000.
  const mixedPending = !stat || gapOf(stat, 'sinceLaunch') === 'loading';
  const sinceLaunch = mixedPending ? null : (stat.sinceLaunch ?? (priceNow !== null ? priceNow - 1 : null));

  return (
    <div className={styles.page}>
      {isLeader ? (
        <div className={styles.strip}>
          <span>{t('yours')}</span>
          <Link
            href={studioHref(vault)}
            className={buttonClass({ size: 'small' })}
          >
            {t('manage')}
          </Link>
          {!details.state.emergency && !draft ? (
            <Link
              href={terminalHref(vault)}
              className={buttonClass({ size: 'small', theme: 'secondary' })}
            >
              {t('terminal')}
            </Link>
          ) : null}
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
      {isLeader && !details.state.emergency && readiness.loading ? (
        <div
          className={styles.setupPending}
          aria-hidden="true"
        />
      ) : null}
      {isLeader && !details.state.emergency && !readiness.loading && !readiness.ready ? (
        <div id="setup">
          <VaultReadiness
            vault={vault}
            details={details}
            steps={readiness.steps}
            isLeader={isLeader}
            compact
          />
        </div>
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
            <Tag tone={details.state.emergency ? 'down' : draft ? 'info' : 'accent'}>
              {details.state.emergency ? t('stopped') : draft ? t('draft') : t('live')}
            </Tag>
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
        {/* The leader shares from the studio; saving one's own vault means nothing. Until the wallet has reconnected
            the buttons' place is held, so the header does not move when the role is known. */}
        {!roleSettled ? (
          <div
            className={clsx(styles.vacts, styles.pending)}
            aria-hidden="true"
          >
            <span className={buttonClass({ size: 'small', theme: 'secondary' })}>&nbsp;</span>
          </div>
        ) : !isLeader ? (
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
        ) : null}
      </header>

      <div className={styles.vgrid}>
        <section
          className={styles.vchart}
          aria-label={t('chart.label')}
        >
          <HistoryChart
            data={series.byPeriod}
            modes={['pnl', 'price']}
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
              <EmptyState
                title={
                  series.status === 'loading'
                    ? t('chart.loading')
                    : series.status === 'error'
                      ? t('chart.failed')
                      : t('chart.none')
                }
              >
                <p>
                  {series.status === 'error'
                    ? t('chart.failedBody')
                    : series.status === 'ready'
                      ? t('chart.noneBody')
                      : null}
                </p>
              </EmptyState>
            }
          />
        </section>
        <aside
          className={styles.vside}
          aria-label={t('ticket')}
        >
          {draft ? (
            <Card title={t('draftTitle')}>
              <p className={styles.note}>{t(isLeader ? 'draftLeader' : 'draftNote')}</p>
            </Card>
          ) : (
            <Ticket vault={vault} />
          )}
          <button
            type="button"
            className={clsx(styles.lnk, styles.allTerms)}
            onClick={() => openTab('terms')}
          >
            {t('allTerms')}
          </button>
        </aside>
        <KeyStrip className={styles.vkeys}>
          <KeyFigure
            label={t('k.tvl')}
            value={formatCompactUsd(stat?.tvl ?? usdcToNumber(details.netAssets ?? 0n))}
            sub={t('k.tvlSub')}
          />
          <KeyFigure
            label={t('k.all')}
            value={formatSignedFraction(sinceLaunch, 1)}
            sub={stat?.ageDays != null ? t('k.record', { days: stat.ageDays }) : ' '}
            tone={sinceLaunch === null ? undefined : sinceLaunch >= 0 ? styles.up : styles.dn}
          />
          <KeyFigure
            label={t('k.drawdown')}
            value={mixedPending ? '—' : formatDrawdown(stat.maxDrawdown)}
            sub={t('k.drawdownSub')}
            tone={!mixedPending && stat.maxDrawdown ? styles.dn : undefined}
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
        </KeyStrip>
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
      {/* Where the money is and what anyone can do now: below the tabs, public vaults only (an API vault is the leader's trust, no
          tracking of where its key moves money), and only when the vault's record carries a money map. */}
      {kindOfMode(details.state.mode) === 'public' ? (
        <MoneyPanel
          vault={vault}
          kind="public"
          isLeader={isLeader}
        />
      ) : null}
    </div>
  );
};

export default Factsheet;
