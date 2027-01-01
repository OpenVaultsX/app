'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { terminalHref } from '@/components/AppShell/appPaths';
import EmergencyPanel from '@/components/EmergencyPanel/EmergencyPanel';
import MoneyPanel from '@/components/MoneyPanel/MoneyPanel';
import OutsideFunds from '@/components/OutsideFunds/OutsideFunds';
import { studioHref } from '@/components/Studio/tabs';
import Ticket from '@/components/Ticket/Ticket';
import InkDot from '@/components/VaultArt/InkDot';
import { leaderName, ModeTag, RiskBadge, SaveButton } from '@/components/VaultBits/VaultBits';
import VaultReadiness from '@/components/VaultReadiness/VaultReadiness';
import { Link } from '@/i18n/routing';
import { TradingMode } from '@/lib/types/vault';
import { shortAddress } from '@/lib/utils/format';
import Button, { buttonClass } from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';
import Tag from '@/ui/Tag/Tag';

import EmptyState from '@/ui/EmptyState/EmptyState';
import styles from './Factsheet.module.scss';
import FactsheetKeys from './FactsheetKeys';
import FactsheetTabs from './FactsheetTabs';
import HistoryChart from './HistoryChart';
import { useFactsheet } from './useFactsheet';

/**
 * A vault's page as a factsheet: who leads it, the chart (PnL and share price), four key numbers, the positions,
 * activity, depositors, terms and leader in tabs, and the deposit / withdraw ticket beside them. The leader gets a
 * strip with two ways on: Manage (the studio) and Trade (the terminal).
 */
const Factsheet: React.FC<{ vault: Address }> = ({ vault }) => {
  const t = useTranslations('Factsheet');
  const tc = useTranslations('PerfChart');
  const vm = useFactsheet(vault);

  if (vm.state === 'loading') return <p className={styles.note}>{t('loading')}</p>;
  if (vm.state === 'missing') return <p className={styles.note}>{t('notFound')}</p>;
  const { details, stat, isLeader, draft, readiness, series } = vm;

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
      {/* An API vault is on the leader's conscience: no "outside the share price" warning (owner, 2026-12-27). */}
      {details.state.mode === TradingMode.Strict ? (
        <OutsideFunds
          vault={vault}
          items={vm.outside.items}
          total={vm.outside.total}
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
                onClick={() => vm.openTab('leader')}
              >
                {stat ? leaderName(stat) : shortAddress(details.state.leader)}
              </button>
            </span>
            <ModeTag vault={{ mode: vm.strict ? 'public' : 'api' }} />
            <Tag tone={details.state.emergency ? 'down' : draft ? 'info' : 'accent'}>
              {details.state.emergency ? t('stopped') : draft ? t('draft') : t('live')}
            </Tag>
            {stat ? <RiskBadge vault={stat} /> : null}
            {vm.explorer ? (
              <a
                className={styles.ver}
                href={vm.explorer}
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
        {!vm.roleSettled ? (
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
              onClick={vm.share}
            >
              {vm.copied ? t('copied') : t('share')}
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
                ? vm.failedSamples > 0
                  ? t('chart.samplesFailed', { failed: vm.failedSamples, asked: series.priceSamples?.asked ?? 0 })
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
            onClick={() => vm.openTab('terms')}
          >
            {t('allTerms')}
          </button>
        </aside>
        <FactsheetKeys vm={vm} />
        <section
          ref={vm.tabsRef}
          className={styles.vtabs}
        >
          <FactsheetTabs
            vault={vault}
            details={details}
            history={vm.history}
            stat={stat}
            all={vm.stats}
            user={vm.user}
            tab={vm.tab}
            onTab={vm.setTab}
          />
        </section>
      </div>
      {/* Where the money is and what anyone can do now: below the tabs, public vaults only (an API vault is the leader's trust, no
          tracking of where its key moves money), and only when the vault's record carries a money map. */}
      {vm.isPublic ? (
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
