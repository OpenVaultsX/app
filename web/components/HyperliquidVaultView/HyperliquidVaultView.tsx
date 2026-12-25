'use client';

import React, { useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import fs from '@/components/Factsheet/Factsheet.module.scss';
import ShareChart, { DrawdownBand, worstDrawdown } from '@/components/ShareChart/ShareChart';
import InkDot from '@/components/VaultArt/InkDot';
import { ModeTag, SaveButton } from '@/components/VaultBits/VaultBits';
import WrapperPanel from '@/components/WrapperPanel/WrapperPanel';
import { hyperliquidAppUrl } from '@/lib/config/network';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useHyperliquidVault } from '@/lib/hooks/useHyperliquidVault';
import { maxDrawdown, returnOver } from '@/lib/performance/metrics';
import {
  formatCompactUsd,
  formatFraction,
  formatSignedFraction,
  formatSignedUsd,
  formatUsdValue,
  shortAddress,
} from '@/lib/utils/format';
import DotBar from '@/ui/DotBar/DotBar';

import styles from './HyperliquidVaultView.module.scss';

/** HLP: deposits stay locked for 4 days; leaders' vaults: 1 day (Hyperliquid's rules, not ours). */
const lockDaysOf = (relationship: string) => (relationship === 'parent' ? 4 : 1);
/** Hyperliquid's vaultDetails lists at most this many followers. */
const FOLLOWERS_LISTED = 100;
const TABS = ['positions', 'depositors', 'about'] as const;
type Tab = (typeof TABS)[number];
const PERIODS = ['7', '30', '90', 'all'] as const;
type Period = (typeof PERIODS)[number];
const DAY = 86_400;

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
  const [period, setPeriod] = useState<Period>('90');

  if (isLoading) return <p className={fs.note}>{t('loading')}</p>;
  if (error || !data) return <p className={fs.note}>{t('notFound')}</p>;

  const protocol = data.relationship.type === 'parent';
  const lockDays = lockDaysOf(data.relationship.type);
  const points = data.history;
  const tvl = points.at(-1)?.nav ?? 0;
  const month = points.length >= 2 ? returnOver(points, 30 * DAY) : null;
  const drawdown = points.length >= 2 ? maxDrawdown(points) : null;
  const series = points.map((p) => ({ time: p.time, value: p.sharePrice }));
  const last = series.at(-1);
  const shown = period === 'all' || !last ? series : series.filter((p) => p.time >= last.time - Number(period) * DAY);
  const chart = shown.length >= 2 ? shown : series;
  const change = chart.length >= 2 ? chart[chart.length - 1].value / chart[0].value - 1 : null;
  const followers = data.followers.length;
  const capped = followers >= FOLLOWERS_LISTED;
  const positions = account.data?.positions ?? [];
  const notional = positions.reduce((sum, p) => sum + Math.abs(p.positionValue), 0);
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
      {sub ? <dd className={fs.ks}>{sub}</dd> : null}
      {extra}
    </div>
  );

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
        {key(tf('k.price'), '—', t('noShares'))}
        {key(tf('k.tvl'), formatCompactUsd(tvl), t('tvlSub'))}
        {key(
          tf('k.month'),
          formatSignedFraction(month, 1),
          t('pnlBased'),
          month === null ? undefined : month >= 0 ? fs.up : fs.dn,
        )}
        {key(
          tf('k.drawdown'),
          drawdown ? `−${formatFraction(drawdown)}` : '—',
          t('drawdownSub'),
          drawdown ? fs.dn : undefined,
        )}
        {key(tf('k.depositors'), `${followers}${capped ? '+' : ''}`, capped ? t('followersCapped') : undefined)}
        {key(
          tf('k.stake'),
          formatFraction(data.leaderFraction, 1),
          t('stakeSub', { usd: formatCompactUsd(data.leaderFraction * tvl) }),
          undefined,
          <DotBar
            value={data.leaderFraction}
            max={0.4}
            rows={2}
            label={tf('k.stake')}
            text={formatFraction(data.leaderFraction, 1)}
          />,
        )}
        {key(t('fee'), formatFraction(data.leaderCommission, 0), t('feeSub'))}
        {key(t('lockup'), t('lockupValue', { days: lockDays }), t('lockupSub'))}
      </dl>

      <div className={fs.vgrid}>
        <section
          className={fs.vchart}
          aria-label={t('chart')}
        >
          <div className={fs.chead}>
            <div>
              <span className={fs.lab}>{t('chart')}</span>
              {change !== null ? (
                <>
                  <span className={clsx(fs.chg, change >= 0 ? fs.up : fs.dn)}>{formatSignedFraction(change)}</span>
                  <span className={fs.per}>
                    {period === 'all' ? tf('chart.sinceLaunch') : tf('chart.over', { days: period })}
                  </span>
                </>
              ) : null}
            </div>
            <span
              className={fs.seg}
              role="group"
              aria-label={tf('chart.period')}
            >
              {PERIODS.map((p) => (
                <button
                  key={p}
                  type="button"
                  aria-pressed={period === p}
                  className={clsx(period === p && fs.on)}
                  onClick={() => setPeriod(p)}
                >
                  {p === 'all' ? tf('chart.all') : tf('chart.days', { days: p })}
                </button>
              ))}
            </span>
          </div>
          {chart.length >= 2 ? (
            <>
              <ShareChart
                points={chart}
                height={270}
                label={t('chartAria', { name: data.name })}
              />
              <div className={fs.ddlab}>
                <span>{tf('chart.drawdown')}</span>
                <b>{tf('chart.worst', { pct: formatFraction(worstDrawdown(chart)) })}</b>
              </div>
              <DrawdownBand
                points={chart}
                label={tf('chart.drawdownAria')}
              />
              <p className={fs.note}>{t('chartNote')}</p>
            </>
          ) : (
            <div className={fs.empty}>
              <h3>{t('noHistory')}</h3>
            </div>
          )}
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
                <div className={fs.tw}>
                  <table className={fs.tbl}>
                    <thead>
                      <tr>
                        <th>{tf('pos.market')}</th>
                        <th>{tf('pos.side')}</th>
                        <th className={fs.n}>{tf('pos.notional')}</th>
                        <th>{tf('pos.share')}</th>
                        <th className={fs.n}>{tf('pos.exposure')}</th>
                        <th className={fs.n}>{tf('pos.pnl')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {positions.map((p) => {
                        const value = Math.abs(p.positionValue);
                        const share = notional ? value / notional : 0;
                        return (
                          <tr key={p.coin}>
                            <td>{p.coin}</td>
                            <td>{p.size > 0 ? tf('pos.long') : tf('pos.short')}</td>
                            <td className={fs.n}>{formatUsdValue(value)}</td>
                            <td>
                              <div className={fs.dcell}>
                                <DotBar
                                  value={value}
                                  max={notional || 1}
                                  tone={p.size > 0 ? 'up' : 'down'}
                                  label={tf('pos.shareLabel', { coin: p.coin })}
                                  text={tf('pos.shareText', { pct: formatFraction(share, 0) })}
                                />
                                <span className={fs.num}>{formatFraction(share, 0)}</span>
                              </div>
                            </td>
                            <td className={fs.n}>{tvl > 0 ? `${(value / tvl).toFixed(2)}x` : '—'}</td>
                            <td className={clsx(fs.n, p.unrealizedPnl >= 0 ? fs.up : fs.dn)}>
                              {formatSignedUsd(p.unrealizedPnl)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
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
