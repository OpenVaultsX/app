'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { vaultHref } from '@/components/AppShell/AppShell';
import InkDot from '@/components/VaultArt/InkDot';
import { LeaderMark, ModeTag } from '@/components/VaultBits/VaultBits';
import WithdrawalsPanel from '@/components/WithdrawalsPanel/WithdrawalsPanel';
import { Link } from '@/i18n/routing';
import { chain, deployment } from '@/lib/config/network';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useFills } from '@/lib/hooks/useFills';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { usePlatformTunables } from '@/lib/hooks/usePlatformTunables';
import type { VaultDetails } from '@/lib/hooks/useVault';
import type { VaultHistory } from '@/lib/hooks/useVaultHistory';
import { TradingMode } from '@/lib/types/vault';
import {
  DATE_LOCALE,
  formatBps,
  formatCompactUsd,
  formatDuration,
  formatFraction,
  formatSignedFraction,
  formatSignedUsd,
  formatUsd,
  formatUsdValue,
  shortAddress,
} from '@/lib/utils/format';
import { exposureCap, hasMonth } from '@/lib/vaults/discover';
import { drawdownStopOff } from '@/lib/vaults/math';
import { depositorFigures, holderResults, type VaultStats } from '@/lib/vaults/stats';
import DotBar from '@/ui/DotBar/DotBar';

import styles from './Factsheet.module.scss';

export type FactsheetTab = 'positions' | 'activity' | 'depositors' | 'terms' | 'leader';
const TABS: FactsheetTab[] = ['positions', 'activity', 'depositors', 'terms', 'leader'];

type Props = {
  vault: Address;
  details: VaultDetails;
  history: VaultHistory | undefined;
  stat: VaultStats | undefined;
  all: VaultStats[];
  user: Address | undefined;
  tab: FactsheetTab;
  onTab: (tab: FactsheetTab) => void;
};

const date = (time: number) =>
  new Date(time * 1000).toLocaleDateString(DATE_LOCALE, { month: 'short', day: 'numeric' });

const FactsheetTabs: React.FC<Props> = (props) => {
  const t = useTranslations('Factsheet');
  const { tab, onTab } = props;
  return (
    <>
      <div
        className={styles.tabs}
        role="tablist"
      >
        {TABS.map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={clsx(tab === key && styles.on)}
            onClick={() => onTab(key)}
          >
            {t(`tabs.${key}`)}
          </button>
        ))}
      </div>
      <div
        className={styles.tpane}
        role="tabpanel"
      >
        {tab === 'positions' ? <Positions {...props} /> : null}
        {tab === 'activity' ? <Activity {...props} /> : null}
        {tab === 'depositors' ? <Depositors {...props} /> : null}
        {tab === 'terms' ? <Terms {...props} /> : null}
        {tab === 'leader' ? <Leader {...props} /> : null}
      </div>
    </>
  );
};

const Positions: React.FC<Props> = ({ vault, details, stat }) => {
  const t = useTranslations('Factsheet');
  const core = useCoreAccount(vault);
  const positions = core.data?.positions ?? [];
  const nav = Number(details.netAssets ?? 0n) / 1e6;
  const total = positions.reduce((sum, p) => sum + Math.abs(p.positionValue), 0);
  const cap = stat ? exposureCap(stat) : null;
  if (core.isLoading) return <p className={styles.note}>{t('pos.loading')}</p>;
  if (!positions.length)
    return (
      <div className={styles.empty}>
        <h3>{t('pos.none')}</h3>
        <p>{details.state.emergency ? t('pos.noneStopped') : t('pos.noneFlat')}</p>
      </div>
    );
  return (
    <>
      <div className={styles.tw}>
        <table className={styles.tbl}>
          <thead>
            <tr>
              <th>{t('pos.market')}</th>
              <th>{t('pos.side')}</th>
              <th className={styles.n}>{t('pos.notional')}</th>
              <th>{t('pos.share')}</th>
              <th className={styles.n}>{t('pos.exposure')}</th>
              <th className={styles.n}>{t('pos.pnl')}</th>
            </tr>
          </thead>
          <tbody>
            {positions.map((p) => {
              const notional = Math.abs(p.positionValue);
              const share = total ? notional / total : 0;
              const long = p.size > 0;
              return (
                <tr key={p.coin}>
                  <td>{p.coin}</td>
                  <td>{long ? t('pos.long') : t('pos.short')}</td>
                  <td className={styles.n}>{formatUsdValue(notional)}</td>
                  <td>
                    <div className={styles.dcell}>
                      <DotBar
                        value={notional}
                        max={total || 1}
                        tone={long ? 'up' : 'down'}
                        label={t('pos.shareLabel', { coin: p.coin })}
                        text={t('pos.shareText', { pct: formatFraction(share, 0) })}
                      />
                      <span className={styles.num}>{formatFraction(share, 0)}</span>
                    </div>
                  </td>
                  <td className={styles.n}>{nav > 0 ? `${(notional / nav).toFixed(2)}x` : '—'}</td>
                  <td
                    className={clsx(
                      styles.n,
                      p.unrealizedPnl > 0 ? styles.up : p.unrealizedPnl < 0 ? styles.dn : undefined,
                    )}
                  >
                    {formatSignedUsd(p.unrealizedPnl)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className={styles.sumline}>
        {t('pos.sum', { notional: formatCompactUsd(total), nav: formatCompactUsd(nav) })}{' '}
        {cap === 'offchain'
          ? t('pos.capApi')
          : cap === 'none'
            ? t('pos.capNone')
            : typeof cap === 'number'
              ? t('pos.cap', { x: cap })
              : null}
      </p>
    </>
  );
};

const Activity: React.FC<Props> = ({ vault, details, history, user }) => {
  const t = useTranslations('Factsheet');
  const markets = useMarkets();
  const fills = useFills(vault, markets.data);
  const recent = (fills.data ?? []).slice(0, 10);
  const flows = (history?.activity ?? []).filter((a) => a.kind !== 'paid').slice(0, 10);
  return (
    <>
      {recent.length ? (
        <div className={styles.tw}>
          <table className={styles.tbl}>
            <thead>
              <tr>
                <th>{t('act.market')}</th>
                <th>{t('act.dir')}</th>
                <th className={styles.n}>{t('act.notional')}</th>
                <th className={styles.n}>{t('act.when')}</th>
              </tr>
            </thead>
            <tbody>
              {recent.map((f, i) => (
                <tr key={`${f.hash ?? i}-${i}`}>
                  <td>{f.coin}</td>
                  <td className={f.side === 'B' ? styles.up : styles.dn}>{f.dir}</td>
                  <td className={styles.n}>{formatUsdValue(f.px * f.sz)}</td>
                  <td className={styles.n}>{f.time ? new Date(f.time).toLocaleString(DATE_LOCALE) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className={styles.empty}>
          <h3>{t('act.noTrades')}</h3>
          <p>{t('act.noTradesBody')}</p>
        </div>
      )}
      <h4>{t('act.flows')}</h4>
      {flows.length ? (
        <ul className={styles.feed}>
          {flows.map((a) => (
            <li key={`${a.txHash}-${a.kind}-${a.account}`}>
              <i className={a.kind === 'withdrawal' ? styles.out : undefined} />
              <span>
                <span className={styles.mono}>{shortAddress(a.account)}</span> {t(`act.kind.${a.kind}`)}{' '}
                <b className={styles.num}>{a.kind === 'emergency' ? '' : formatUsd(a.amount)}</b>
              </span>
              <time>{date(a.time)}</time>
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.note}>{t('act.quiet')}</p>
      )}
      <h4>{t('act.queue')}</h4>
      <WithdrawalsPanel
        vault={vault}
        details={details}
        user={user}
      />
    </>
  );
};

const Depositors: React.FC<Props> = ({ details, history, stat }) => {
  const t = useTranslations('Factsheet');
  const price = details.sharePrice ? Number(details.sharePrice) / 1e18 : 0;
  const results = history
    ? holderResults(history.holderEvents, price, details.state.leader, deployment ? [deployment.feeRouter] : [])
    : [];
  const figures = depositorFigures(results);
  const tvl = stat?.tvl ?? Number(details.netAssets ?? 0n) / 1e6;
  const top = results.slice(0, 10);
  if (!history) return <p className={styles.note}>{t('dep.loading')}</p>;
  if (!results.length)
    return (
      <div className={styles.empty}>
        <h3>{t('dep.none')}</h3>
        <p>{t('dep.noneBody')}</p>
      </div>
    );
  return (
    <>
      <p className={styles.sumline}>
        {t('dep.sum', {
          count: results.length,
          inProfit: formatFraction(figures.inProfit, 0),
          median: formatSignedFraction(figures.median, 1),
        })}
      </p>
      <div className={styles.tw}>
        <table className={styles.tbl}>
          <thead>
            <tr>
              <th>{t('dep.wallet')}</th>
              <th className={styles.n}>{t('dep.since')}</th>
              <th className={styles.n}>{t('dep.value')}</th>
              <th>{t('dep.share')}</th>
              <th className={styles.n}>{t('dep.result')}</th>
            </tr>
          </thead>
          <tbody>
            {top.map((r) => {
              const share = tvl ? r.value / tvl : 0;
              return (
                <tr key={r.account}>
                  <td className={styles.mono}>{shortAddress(r.account)}</td>
                  <td className={styles.n}>{r.since ? date(r.since) : '—'}</td>
                  <td className={styles.n}>{formatUsdValue(r.value)}</td>
                  <td>
                    <div className={styles.dcell}>
                      <DotBar
                        value={r.value}
                        max={top[0].value || 1}
                        label={t('dep.shareLabel')}
                        text={t('dep.shareText', { pct: formatFraction(share, 2) })}
                      />
                      <span className={styles.num}>{formatFraction(share, 1)}</span>
                    </div>
                  </td>
                  <td className={clsx(styles.n, r.result >= 0 ? styles.up : styles.dn)}>
                    {formatSignedFraction(r.result, 1)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className={styles.note}>{t('dep.method')}</p>
    </>
  );
};

const Terms: React.FC<Props> = ({ vault, details, stat }) => {
  const t = useTranslations('Factsheet');
  const tunables = usePlatformTunables();
  const strict = details.state.mode === TradingMode.Strict;
  const cap = stat ? exposureCap(stat) : null;
  const explorer = chain.blockExplorers?.default.url;
  const row = (k: string, v: React.ReactNode, help?: string, warn?: boolean) => (
    <tr
      key={k}
      className={clsx(warn && styles.warnRow)}
    >
      <th>
        {help ? (
          <span
            className={styles.hlp}
            title={help}
          >
            {k}
          </span>
        ) : (
          k
        )}
      </th>
      <td>{v}</td>
    </tr>
  );
  return (
    <>
      <table className={styles.kvt}>
        <tbody>
          {row(
            t('terms.mode'),
            strict ? t('terms.public') : t('terms.api'),
            strict ? t('terms.publicHelp') : t('terms.apiHelp'),
            !strict,
          )}
          {row(t('terms.performance'), formatBps(details.performanceFeeBps), t('terms.performanceHelp'))}
          {row(t('terms.entry'), formatBps(details.entryFeeBps), t('terms.entryHelp'))}
          {row(t('terms.platformEntry'), formatBps(details.platformEntryFeeBps), t('terms.platformEntryHelp'))}
          {row(t('terms.close'), formatBps(details.closeFeeBps), t('terms.closeHelp'))}
          {strict ? row(t('terms.slippage'), formatBps(details.closeSlippageBps), t('terms.slippageHelp')) : null}
          {row(
            t('terms.lockup'),
            details.lockupSeconds ? formatDuration(details.lockupSeconds) : t('terms.none'),
            t('terms.lockupHelp'),
          )}
          {row(t('terms.minShare'), formatBps(details.minLeaderShareBps), t('terms.minShareHelp'))}
          {row(
            t('terms.drawdown'),
            drawdownStopOff(details.maxDrawdownBps) ? t('terms.off') : formatBps(details.maxDrawdownBps),
            t('terms.drawdownHelp'),
          )}
          {strict
            ? row(
                t('terms.exposure'),
                cap === 'none' ? t('terms.noCap') : typeof cap === 'number' ? `${cap}x` : '—',
                t('terms.exposureHelp'),
              )
            : null}
          {strict ? row(t('terms.band'), formatBps(details.priceBandBps), t('terms.bandHelp')) : null}
          {strict ? row(t('terms.order'), formatBps(details.maxOrderNotionalBps), t('terms.orderHelp')) : null}
          {strict ? row(t('terms.markets'), stat?.markets?.join(', ') || '—') : null}
          {row(t('terms.buffer'), formatBps(details.liquidityBufferBps), t('terms.bufferHelp'))}
          {row(
            t('terms.contract'),
            explorer ? (
              <a
                href={`${explorer}/address/${vault}`}
                target="_blank"
                rel="noreferrer"
              >
                {shortAddress(vault)}
              </a>
            ) : (
              shortAddress(vault)
            ),
          )}
        </tbody>
      </table>
      <h4>{t('terms.platform')}</h4>
      <p className={styles.sumline}>{t('terms.platformNote')}</p>
      <table className={styles.kvt}>
        <tbody>
          {row(
            t('terms.minWithdrawal'),
            tunables ? formatUsd(tunables.minWithdrawal) : '—',
            t('terms.minWithdrawalHelp'),
          )}
          {row(t('terms.taker'), tunables ? formatBps(tunables.takerFeeBps) : '—', t('terms.takerHelp'))}
          {strict
            ? row(
                t('terms.slippageCap'),
                tunables ? formatBps(tunables.closeSlippageCapBps) : '—',
                t('terms.slippageCapHelp'),
              )
            : null}
          {row(t('terms.retry'), tunables ? formatDuration(tunables.closeRetryDelay) : '—', t('terms.retryHelp'))}
          {row(
            t('terms.credit'),
            tunables ? t('terms.blocks', { n: tunables.coreCreditBlocks }) : '—',
            t('terms.creditHelp'),
          )}
          {strict
            ? row(t('terms.ttl'), tunables ? formatDuration(tunables.maxTraderTtl) : '—', t('terms.ttlHelp'))
            : null}
        </tbody>
      </table>
    </>
  );
};

const Leader: React.FC<Props> = ({ details, stat, all }) => {
  const t = useTranslations('Factsheet');
  const leader = details.state.leader;
  const others = all.filter(
    (v) => v.mode !== 'hyperliquid' && v.leader.toLowerCase() === leader.toLowerCase() && v.address !== stat?.address,
  );
  return (
    <div className={styles.lead}>
      <div className={styles.lh}>
        <LeaderMark vault={{ leader, profile: stat?.profile }} />
        <div>
          {stat?.profile ? <b>{stat.profile.name}</b> : null}
          <b className={styles.mono}>{leader}</b>
          <span>{t('leader.record', { days: stat?.ageDays ?? 0 })}</span>
        </div>
      </div>
      {stat?.profile?.pitch ? <p className={styles.leadPitch}>{stat.profile.pitch}</p> : null}
      <table className={styles.kvt}>
        <tbody>
          <tr>
            <th>{t('leader.own')}</th>
            <td>
              {stat?.leaderStake !== null && stat?.leaderStake !== undefined
                ? t('leader.ownValue', {
                    usd: formatUsdValue(stat.leaderStakeUsd ?? 0),
                    pct: formatFraction(stat.leaderStake, 1),
                  })
                : '—'}
            </td>
          </tr>
          <tr>
            <th>{t('leader.inProfit')}</th>
            <td>{formatFraction(stat?.inProfit ?? null, 0)}</td>
          </tr>
          <tr>
            <th>{t('leader.minShare')}</th>
            <td>{formatBps(details.minLeaderShareBps)}</td>
          </tr>
        </tbody>
      </table>
      {others.length ? (
        <>
          <h4>{t('leader.others')}</h4>
          <table className={styles.tbl}>
            <tbody>
              {others.map((o) => (
                <tr key={o.address}>
                  <td>
                    <Link
                      href={vaultHref(o)}
                      className={styles.vn}
                    >
                      <InkDot
                        seed={o.address}
                        monthReturn={o.month}
                      />
                      <b>{o.name}</b>
                      <ModeTag vault={o} />
                    </Link>
                  </td>
                  <td className={clsx(styles.n, o.stopped ? styles.dn : (o.month ?? 0) >= 0 ? styles.up : styles.dn)}>
                    {o.stopped ? t('leader.stopped') : hasMonth(o) ? formatSignedFraction(o.month, 1) : t('leader.new')}
                  </td>
                  <td className={styles.n}>{formatCompactUsd(o.tvl)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
    </div>
  );
};

export default FactsheetTabs;
