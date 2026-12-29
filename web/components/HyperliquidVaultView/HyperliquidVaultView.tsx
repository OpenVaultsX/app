'use client';

import React, { useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import fs from '@/components/Factsheet/Factsheet.module.scss';
import HistoryChart from '@/components/Factsheet/HistoryChart';
import KeyFigure from '@/components/Factsheet/KeyFigure';
import PositionsTable from '@/components/Factsheet/PositionsTable';
import { useSyncReport } from '@/components/SyncStatus/SyncStatus';
import TradesTable, { useTradesClock } from '@/components/Trades/TradesTable';
import InkDot from '@/components/VaultArt/InkDot';
import { ModeTag, SaveButton, useDepositReason, useGapHint } from '@/components/VaultBits/VaultBits';
import WrapperPanel from '@/components/WrapperPanel/WrapperPanel';
import { hyperliquidAppUrl } from '@/lib/config/network';
import { useDepositors, useTrades, useVault, withHlRecord } from '@/lib/data';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useHyperliquidVaultDetail } from '@/lib/hooks/useVaultDetail';
import { fromQuery, mergeStates } from '@/lib/sync/status';
import { useHyperliquidVault } from '@/lib/hooks/useHyperliquidVault';
import { useHyperliquidVaults } from '@/lib/hooks/useHyperliquidVaults';
import { useNow } from '@/lib/hooks/useNow';
import { sameAddress } from '@/lib/utils/address';
import {
  formatBps,
  formatCompactUsd,
  formatDrawdown,
  formatFraction,
  formatSignedFraction,
  formatSignedUsd,
  formatUsdValue,
  shortAddress,
} from '@/lib/utils/format';
import { formatAxisDate, LONG_SPAN } from '@/lib/utils/chartAxis';
import { hyperliquidStats } from '@/lib/vaults/adapters/hyperliquid';
import { depositorsText } from '@/lib/vaults/discover';
import { depositStateOfDetails } from '@/lib/vaults/depositGate';
import { DAY } from '@/lib/vaults/stats';
import Button, { buttonClass } from '@/ui/Button/Button';

import styles from './HyperliquidVaultView.module.scss';

const TABS = ['positions', 'trades', 'depositors', 'about'] as const;
type Tab = (typeof TABS)[number];

/**
 * A native Hyperliquid vault in the factsheet layout of our vaults: who leads it and its key numbers, the PnL-based
 * index with its falls from the peak, positions, depositors and its description, and the way in through an OpenVaults
 * account beside them. The key numbers are its VaultStats from the Hyperliquid adapter, the same ones Discover,
 * the sidebar and compare show; a figure Hyperliquid does not give shows "—" with the reason. A child vault (an
 * internal strategy of a parent such as HLP, which takes money only from its parent) gets a note and the way to the
 * parent instead of a way in: nobody deposits there.
 */
const HyperliquidVaultView: React.FC<{ vault: Address }> = ({ vault }) => {
  const t = useTranslations('HyperliquidVault');
  const tf = useTranslations('Factsheet');
  const tc = useTranslations('PerfChart');
  const details = useHyperliquidVault(vault);
  const { data, isLoading, error } = details;
  const list = useHyperliquidVaults();
  // Everything here is Hyperliquid's: vaultDetails, the stats file and the vault's account (the detail hook's read).
  const account = useCoreAccount(vault, true);
  useSyncReport({ hyperliquid: mergeStates([fromQuery(details), fromQuery(list), fromQuery(account)]) });
  const now = useNow(60_000);
  const hint = useGapHint();
  const depositReason = useDepositReason();
  const detail = useHyperliquidVaultDetail(vault);
  const [tab, setTab] = useState<Tab>('positions');
  // The vault's trades (its fills grouped per burst) from the indexer; the tab exists only where it answers.
  const trades = useTrades({ vault, all: true, limit: 10 });
  const tradesClock = useTradesClock();
  const tabs = trades.served ? TABS : TABS.filter((k) => k !== 'trades');
  // The vault's record and its depositors through the data-source protocol (lib/data): every depositor from the
  // vault's ledger on the indexer's node (the API lists at most 100), with put-in, taken-out and the equity read per
  // wallet, a page at a time; else the API's follower list (equity and PnL only). For a child vault the record names
  // the parent.
  const ref = { address: vault, kind: 'hyperliquid' as const };
  const { record } = useVault(ref);
  const parentOfChild = record?.parent ?? null;
  const depositorPages = useDepositors(ref);

  if (isLoading) return <p className={fs.note}>{t('loading')}</p>;
  if (error || !data) return <p className={fs.note}>{t('notFound')}</p>;

  const protocol = data.relationship.type === 'parent';
  const child = data.relationship.type === 'child';
  // The deposit verdict from this page's own vaultDetails read (lib/math/deposits): the header pill, the way in and
  // the deep link (#deposit) all follow it.
  const deposits = depositStateOfDetails(vault, data);
  // The stats-file row adds the creation time; the same adapter as Discover makes every figure below.
  const row = list.data?.find((v) => sameAddress(v.address, vault)) ?? null;
  const stat = withHlRecord(
    hyperliquidStats(
      { address: vault, name: data.name, leader: data.leader, relationship: data.relationship.type },
      row,
      { status: 'ready', figures: data.figures },
      now,
    ),
    record,
  );
  const ledger = record?.ledger ?? null;
  const fullList = depositorPages.answered
    ? depositorPages.rows.filter((d) => d.role === 'depositor' && (d.holding || (d.putIn ?? 0) > 0))
    : null;
  const holdersNow = ledger?.holders ?? record?.depositors?.count ?? null;
  const lockDays = Math.round((stat.lockupSeconds ?? 0) / DAY);
  const { tvl, month } = stat;
  const capped = stat.depositorsCapped === true;
  const positions = detail.account?.positions ?? [];

  const keys = (
    <dl className={clsx(fs.kstrip, styles.keys)}>
      <KeyFigure
        label={tf('k.tvl')}
        value={formatCompactUsd(tvl)}
        hint={t('hint.tvl')}
      />
      <KeyFigure
        label={t('k.month')}
        value={formatSignedFraction(month, 1)}
        sub={
          data.figures.apr !== null ? t('sub.monthApr', { apr: formatFraction(data.figures.apr, 1) }) : t('sub.month')
        }
        hint={hint(stat, 'month') ?? t('hint.month')}
        tone={month === null ? undefined : month >= 0 ? fs.up : fs.dn}
      />
      <KeyFigure
        label={tf('k.all')}
        value={formatSignedFraction(stat.sinceLaunch, 1)}
        sub={t('sub.all')}
        hint={hint(stat, 'sinceLaunch') ?? t('hint.all')}
        tone={stat.sinceLaunch === null ? undefined : stat.sinceLaunch >= 0 ? fs.up : fs.dn}
      />
      <KeyFigure
        label={tf('k.drawdown')}
        value={formatDrawdown(stat.maxDrawdown)}
        sub={t('sub.drawdown')}
        hint={hint(stat, 'maxDrawdown') ?? t('hint.drawdown')}
        tone={stat.maxDrawdown ? fs.dn : undefined}
      />
      <KeyFigure
        label={tf('k.depositors')}
        value={depositorsText(stat)}
        sub={
          stat.inProfit !== null && stat.inProfit !== undefined
            ? tf('k.inProfit', { pct: formatFraction(stat.inProfit, 0) })
            : capped
              ? t('sub.capped')
              : undefined
        }
        hint={capped ? t('followersCapped') : (hint(stat, 'depositors') ?? t('hint.depositors'))}
      />
      <KeyFigure
        label={t('k.stake')}
        value={formatFraction(stat.leaderStake, 1)}
        sub={stat.leaderStakeUsd !== null ? formatCompactUsd(stat.leaderStakeUsd) : undefined}
        hint={hint(stat, 'leaderStake') ?? t('hint.stake')}
      />
      <KeyFigure
        label={t('fee')}
        value={stat.feeBps === null ? '—' : formatBps(stat.feeBps)}
        sub={t('sub.fee')}
        hint={hint(stat, 'feeBps') ?? t('hint.fee')}
      />
      <KeyFigure
        label={t('lockup')}
        value={t('lockupValue', { days: lockDays })}
        sub={t('sub.lockup')}
        hint={t('hint.lockup')}
      />
      <KeyFigure
        label={t('age')}
        value={stat.ageDays === null ? '—' : t('ageValue', { days: stat.ageDays })}
        sub={
          stat.createdAt !== null ? t('sub.since', { date: formatAxisDate(stat.createdAt, LONG_SPAN + 1) }) : undefined
        }
        hint={hint(stat, 'ageDays')}
      />
    </dl>
  );

  return (
    <div className={fs.page}>
      <header className={clsx(fs.vhead, styles.head)}>
        <InkDot
          seed={vault}
          monthReturn={month}
          className={fs.vmark}
        />
        <div className={fs.vtitle}>
          <h1>{data.name}</h1>
          <div className={fs.vmeta}>
            <span>
              {t('by')}{' '}
              <a
                className={fs.lnk}
                href={`${hyperliquidAppUrl}/explorer/address/${data.leader}`}
                target="_blank"
                rel="noreferrer"
              >
                {shortAddress(data.leader)}
              </a>
            </span>
            <span title={t('native')}>
              <ModeTag vault={{ mode: 'hyperliquid' }} />
            </span>
            <span className={fs.pill}>{child ? t('childVault') : protocol ? t('protocol') : t('leaderVault')}</span>
            <span
              className={clsx(fs.pill, deposits.state !== 'open' && fs.pillStop)}
              title={deposits.reason ? depositReason({ depositReason: deposits.reason }) : undefined}
            >
              {deposits.state === 'closed'
                ? t('closed')
                : deposits.state === 'refused'
                  ? t('depositsOff')
                  : deposits.state === 'unknown'
                    ? t('checking')
                    : t('open')}
            </span>
          </div>
        </div>
        <div className={fs.vacts}>
          <a
            href={`${hyperliquidAppUrl}/vaults/${vault}`}
            target="_blank"
            rel="noreferrer"
            className={buttonClass({ theme: 'secondary', size: 'small' })}
          >
            {t('openOnHyperliquid')}
          </a>
          <SaveButton vault={{ address: vault }} />
        </div>
      </header>

      <div className={styles.grid}>
        <section
          className={styles.chart}
          aria-label={t('chart')}
        >
          <HistoryChart
            data={detail.series.byPeriod}
            valueLabel={tc('accountValue')}
            ariaLabel={t('chartAria', { name: data.name })}
            note={(period, mode) => (period === 'allTime' && mode !== 'value' ? t('chartNote') : null)}
            empty={
              <div className={fs.empty}>
                <h3>{t('noHistory')}</h3>
              </div>
            }
          />
        </section>
        <aside
          className={styles.side}
          aria-label={t('wayIn')}
        >
          {child ? (
            <div className={fs.empty}>
              <h3>{t('childVault')}</h3>
              <p className={fs.note}>{t('childNote', { name: data.name })}</p>
              {parentOfChild ? (
                <p className={fs.note}>
                  <a
                    className={fs.lnk}
                    href={`/hyperliquid/${parentOfChild}`}
                  >
                    {t('childParent', { address: shortAddress(parentOfChild) })}
                  </a>
                </p>
              ) : null}
            </div>
          ) : (
            <WrapperPanel
              target={vault}
              lockDays={lockDays}
              deposits={deposits}
            />
          )}
        </aside>
        {keys}
        <section className={styles.tabs}>
          <div
            className={fs.tabs}
            role="tablist"
          >
            {tabs.map((k) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={tab === k}
                className={clsx(tab === k && fs.on)}
                onClick={() => setTab(k)}
              >
                {t(`tabs.${k}`)}
              </button>
            ))}
          </div>
          <div
            className={fs.tpane}
            role="tabpanel"
          >
            {tab === 'positions' ? (
              positions.length ? (
                <PositionsTable
                  positions={positions}
                  nav={tvl}
                />
              ) : (
                <div className={fs.empty}>
                  <h3>{detail.account === null ? t('loading') : tf('pos.none')}</h3>
                </div>
              )
            ) : null}
            {tab === 'trades' ? (
              <div className={fs.tw}>
                <TradesTable
                  rows={trades.failed ? [] : trades.answered ? trades.rows : null}
                  limit={5}
                  showVault={false}
                  emptyText={trades.failed ? t('tradesUnavailable') : t('tradesNone')}
                  now={tradesClock}
                />
                {trades.hasMore ? (
                  <p className={fs.note}>
                    <Button
                      size="small"
                      theme="secondary"
                      loading={trades.loading}
                      onClick={trades.more}
                    >
                      {tf('act.more')}
                    </Button>
                  </p>
                ) : null}
              </div>
            ) : null}
            {tab === 'depositors' && child ? (
              <div className={fs.empty}>
                <h3>{t('dep.child')}</h3>
              </div>
            ) : null}
            {tab === 'depositors' && !child && fullList ? (
              fullList.length ? (
                <div className={fs.tw}>
                  <p className={fs.note}>
                    {ledger
                      ? t('dep.fullList', {
                          count: holdersNow ?? fullList.filter((d) => d.holding).length,
                          ever: ledger.everDepositors ?? fullList.length,
                        })
                      : t('dep.apiList')}
                    {ledger && !ledger.complete ? ` ${t('dep.partial')}` : ''}
                    {ledger && ledger.unknownDeposits.count > 0
                      ? ` ${t('dep.unknown', { count: ledger.unknownDeposits.count, usd: formatUsdValue(ledger.unknownDeposits.usd) })}`
                      : ''}
                  </p>
                  <table className={fs.tbl}>
                    <thead>
                      <tr>
                        <th>{t('dep.wallet')}</th>
                        <th className={fs.n}>{t('dep.since')}</th>
                        <th className={fs.n}>{t('dep.putIn')}</th>
                        <th className={fs.n}>{t('dep.takenOut')}</th>
                        <th className={fs.n}>{t('dep.equity')}</th>
                        <th className={fs.n}>{t('dep.result')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {fullList.map((d) => (
                        <tr key={d.account}>
                          <td
                            className={fs.num}
                            title={d.account}
                          >
                            {shortAddress(d.account)}
                          </td>
                          <td className={fs.n}>{d.since ? formatAxisDate(d.since, LONG_SPAN + 1) : '—'}</td>
                          <td className={fs.n}>{d.putIn ? formatUsdValue(d.putIn) : '—'}</td>
                          <td className={fs.n}>{d.takenOut ? formatUsdValue(d.takenOut) : '—'}</td>
                          <td className={fs.n}>
                            {d.holding && d.value !== null ? formatUsdValue(d.value) : t('dep.left')}
                          </td>
                          <td className={clsx(fs.n, d.result !== null && (d.result >= 0 ? fs.up : fs.dn))}>
                            {d.result !== null && (d.putIn === null || d.putIn > 0) ? formatSignedUsd(d.result) : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {depositorPages.hasMore ? (
                    <p className={fs.note}>
                      <button
                        type="button"
                        className={buttonClass({ theme: 'secondary', size: 'small' })}
                        onClick={depositorPages.more}
                        disabled={depositorPages.loading}
                      >
                        {t('dep.more', { shown: fullList.length })}
                      </button>
                    </p>
                  ) : null}
                  {!ledger && capped ? <p className={fs.note}>{t('followersCapped')}</p> : null}
                </div>
              ) : (
                <div className={fs.empty}>
                  <h3>{t('dep.none')}</h3>
                </div>
              )
            ) : null}
            {tab === 'depositors' && !child && !fullList ? (
              <div className={fs.empty}>
                <h3>{depositorPages.failed ? t('dep.none') : t('loading')}</h3>
              </div>
            ) : null}
            {tab === 'about' ? (
              <div className={styles.about}>
                <p>{data.description || t('noDescription')}</p>
                <p className={fs.note}>{t('aboutRules', { days: lockDays })}</p>
              </div>
            ) : null}
          </div>
        </section>
      </div>
    </div>
  );
};

export default HyperliquidVaultView;
