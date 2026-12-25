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
import { ModeTag, SaveButton } from '@/components/VaultBits/VaultBits';
import WrapperPanel from '@/components/WrapperPanel/WrapperPanel';
import { hyperliquidAppUrl } from '@/lib/config/network';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useHyperliquidVault } from '@/lib/hooks/useHyperliquidVault';
import { FOLLOWERS_CAP } from '@/lib/hooks/useHyperliquidVaultFacts';
import { maxDrawdown, returnOver } from '@/lib/performance/metrics';
import {
  formatCompactUsd,
  formatDrawdown,
  formatFraction,
  formatSignedFraction,
  formatSignedUsd,
  formatUsdValue,
  shortAddress,
} from '@/lib/utils/format';
import { depositorsText, STAKE_FULL } from '@/lib/vaults/discover';
import { DAY } from '@/lib/vaults/stats';
import DotBar from '@/ui/DotBar/DotBar';

import styles from './HyperliquidVaultView.module.scss';

/** HLP: deposits stay locked for 4 days; leaders' vaults: 1 day (Hyperliquid's rules, not ours). */
const lockDaysOf = (relationship: string) => (relationship === 'parent' ? 4 : 1);
const TABS = ['positions', 'depositors', 'about'] as const;
type Tab = (typeof TABS)[number];

/**
 * A native Hyperliquid vault in the factsheet layout of our vaults: who leads it and its key numbers, the PnL-based
 * index with its falls from the peak, positions, depositors and its description, and the way in through an OpenVaults
 * account beside them. Its rules are Hyperliquid's: no share price and no contract terms, so those show "—".
 */
const HyperliquidVaultView: React.FC<{ vault: Address }> = ({ vault }) => {
  const t = useTranslations('HyperliquidVault');
  const tf = useTranslations('Factsheet');
  const { data, isLoading, error } = useHyperliquidVault(vault);
  const account = useCoreAccount(vault, true);
  const [tab, setTab] = useState<Tab>('positions');

  if (isLoading) return <p className={fs.note}>{t('loading')}</p>;
  if (error || !data) return <p className={fs.note}>{t('notFound')}</p>;

  const protocol = data.relationship.type === 'parent';
  const lockDays = lockDaysOf(data.relationship.type);
  const points = data.history;
  const tvl = points.at(-1)?.nav ?? 0;
  const month = points.length >= 2 ? returnOver(points, 30 * DAY) : null;
  const drawdown = points.length >= 2 ? maxDrawdown(points) : null;
  const series = points.map((p) => ({ time: p.time, value: p.sharePrice }));
  const followers = data.followers.length;
  const capped = followers >= FOLLOWERS_CAP;
  const positions = account.data?.positions ?? [];

  return (
    <div className={fs.page}>
      <p className={styles.native}>
        {t('native')}{' '}
        <a
          href={`${hyperliquidAppUrl}/vaults/${vault}`}
          target="_blank"
          rel="noreferrer"
        >
          {t('openOnHyperliquid')}
        </a>
      </p>
      <header className={fs.vhead}>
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
            <ModeTag vault={{ mode: 'hyperliquid' }} />
            <span className={fs.pill}>{protocol ? t('protocol') : t('leaderVault')}</span>
            <span className={clsx(fs.pill, data.isClosed && fs.pillStop)}>
              {data.isClosed ? t('closed') : t('open')}
            </span>
          </div>
        </div>
        <div className={fs.vacts}>
          <SaveButton vault={{ address: vault }} />
        </div>
      </header>

      <dl className={fs.kstrip}>
        <KeyFigure
          label={tf('k.price')}
          value="—"
          sub={t('noShares')}
        />
        <KeyFigure
          label={tf('k.tvl')}
          value={formatCompactUsd(tvl)}
          sub={t('tvlSub')}
        />
        <KeyFigure
          label={tf('k.month')}
          value={formatSignedFraction(month, 1)}
          sub={t('pnlBased')}
          tone={month === null ? undefined : month >= 0 ? fs.up : fs.dn}
        />
        <KeyFigure
          label={tf('k.drawdown')}
          value={formatDrawdown(drawdown)}
          sub={t('drawdownSub')}
          tone={drawdown ? fs.dn : undefined}
        />
        <KeyFigure
          label={tf('k.depositors')}
          value={depositorsText({ depositors: followers, depositorsCapped: capped })}
          sub={capped ? t('followersCapped') : undefined}
        />
        <KeyFigure
          label={tf('k.stake')}
          value={formatFraction(data.leaderFraction, 1)}
          sub={t('stakeSub', { usd: formatCompactUsd(data.leaderFraction * tvl) })}
        >
          <DotBar
            value={data.leaderFraction}
            max={STAKE_FULL}
            rows={2}
            label={tf('k.stake')}
            text={formatFraction(data.leaderFraction, 1)}
          />
        </KeyFigure>
        <KeyFigure
          label={t('fee')}
          value={formatFraction(data.leaderCommission, 0)}
          sub={t('feeSub')}
        />
        <KeyFigure
          label={t('lockup')}
          value={t('lockupValue', { days: lockDays })}
          sub={t('lockupSub')}
        />
      </dl>

      <div className={fs.vgrid}>
        <section
          className={fs.vchart}
          aria-label={t('chart')}
        >
          <HistoryChart
            points={series}
            label={t('chart')}
            ariaLabel={t('chartAria', { name: data.name })}
            note={<p className={fs.note}>{t('chartNote')}</p>}
            empty={
              <div className={fs.empty}>
                <h3>{t('noHistory')}</h3>
              </div>
            }
          />
        </section>
        <aside
          className={fs.vside}
          aria-label={t('wayIn')}
        >
          <WrapperPanel
            target={vault}
            lockDays={lockDays}
          />
        </aside>
        <section className={fs.vtabs}>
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
                  <h3>{account.isLoading ? t('loading') : tf('pos.none')}</h3>
                </div>
              )
            ) : null}
            {tab === 'depositors' ? (
              followers ? (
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
                      {data.followers.map((f) => (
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
