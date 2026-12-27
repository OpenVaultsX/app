'use client';

import React, { useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import fs from '@/components/Factsheet/Factsheet.module.scss';
import HistoryChart from '@/components/Factsheet/HistoryChart';
import KeyFigure from '@/components/Factsheet/KeyFigure';
import PositionsTable from '@/components/Factsheet/PositionsTable';
import InkDot from '@/components/VaultArt/InkDot';
import { ModeTag, SaveButton, useGapHint } from '@/components/VaultBits/VaultBits';
import WrapperPanel from '@/components/WrapperPanel/WrapperPanel';
import { hyperliquidAppUrl } from '@/lib/config/network';
import { useHyperliquidVaultDetail } from '@/lib/hooks/useVaultDetail';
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
import { DAY } from '@/lib/vaults/stats';
import { buttonClass } from '@/ui/Button/Button';

import styles from './HyperliquidVaultView.module.scss';

const TABS = ['positions', 'depositors', 'about'] as const;
type Tab = (typeof TABS)[number];

/**
 * A native Hyperliquid vault in the factsheet layout of our vaults: who leads it and its key numbers, the PnL-based
 * index with its falls from the peak, positions, depositors and its description, and the way in through an OpenVaults
 * account beside them. The key numbers are its VaultStats from the Hyperliquid adapter, the same ones Discover,
 * the sidebar and compare show; a figure Hyperliquid does not give shows "—" with the reason.
 */
const HyperliquidVaultView: React.FC<{ vault: Address }> = ({ vault }) => {
  const t = useTranslations('HyperliquidVault');
  const tf = useTranslations('Factsheet');
  const tc = useTranslations('PerfChart');
  const { data, isLoading, error } = useHyperliquidVault(vault);
  const list = useHyperliquidVaults();
  const now = useNow(60_000);
  const hint = useGapHint();
  const detail = useHyperliquidVaultDetail(vault);
  const [tab, setTab] = useState<Tab>('positions');

  if (isLoading) return <p className={fs.note}>{t('loading')}</p>;
  if (error || !data) return <p className={fs.note}>{t('notFound')}</p>;

  const protocol = data.relationship.type === 'parent';
  // The stats-file row adds the creation time; the same adapter as Discover makes every figure below.
  const row = list.data?.find((v) => sameAddress(v.address, vault)) ?? null;
  const stat = hyperliquidStats(
    { address: vault, name: data.name, leader: data.leader, relationship: data.relationship.type },
    row,
    { status: 'ready', figures: data.figures },
    now,
  );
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
        label={tf('k.month')}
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
        label={tf('k.stake')}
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
            <span className={fs.pill}>{protocol ? t('protocol') : t('leaderVault')}</span>
            <span className={clsx(fs.pill, (data.isClosed || stat.depositsClosed) && fs.pillStop)}>
              {data.isClosed ? t('closed') : stat.depositsClosed ? t('depositsOff') : t('open')}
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
          <WrapperPanel
            target={vault}
            lockDays={lockDays}
          />
        </aside>
        {keys}
        <section className={styles.tabs}>
          <div
            className={fs.tabs}
            role="tablist"
          >
            {TABS.map((k) => (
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
            {tab === 'depositors' ? (
              data.followers.length ? (
                <div className={fs.tw}>
                  <table className={fs.tbl}>
                    <thead>
                      <tr>
                        <th>{t('dep.wallet')}</th>
                        <th className={fs.n}>{t('dep.equity')}</th>
                        <th className={fs.n}>{t('dep.pnl')}</th>
                        <th className={fs.n}>{t('dep.days')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.followers
                        .filter((f) => Number(f.vaultEquity) > 0)
                        .map((f) => (
                          <tr key={f.user}>
                            <td
                              className={fs.num}
                              title={f.user}
                            >
                              {f.user === 'Leader' ? t('dep.leader') : shortAddress(f.user)}
                            </td>
                            <td className={fs.n}>{formatUsdValue(Number(f.vaultEquity))}</td>
                            <td className={clsx(fs.n, Number(f.allTimePnl) >= 0 ? fs.up : fs.dn)}>
                              {formatSignedUsd(Number(f.allTimePnl))}
                            </td>
                            <td className={fs.n}>{f.daysFollowing}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                  {capped ? <p className={fs.note}>{t('followersCapped')}</p> : null}
                </div>
              ) : (
                <div className={fs.empty}>
                  <h3>{t('dep.none')}</h3>
                </div>
              )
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
