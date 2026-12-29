'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { vaultHref } from '@/components/AppShell/appPaths';
import InkDot from '@/components/VaultArt/InkDot';
import TradesTable, { useTradesClock } from '@/components/Trades/TradesTable';
import { LeaderMark, ModeTag } from '@/components/VaultBits/VaultBits';
import WithdrawalsPanel from '@/components/WithdrawalsPanel/WithdrawalsPanel';
import { Link } from '@/i18n/routing';
import { explorerUrl, feeHolders } from '@/lib/config/network';
import { factoryConstants as F } from '@/lib/contracts/generated/constants';
import {
  holderResultsOf,
  holderRowsOf,
  useActivity,
  useAllDepositors,
  useFills,
  useTrades,
  type HolderRow,
} from '@/lib/data';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { usePlatformTunables } from '@/lib/hooks/usePlatformTunables';
import type { VaultDetails } from '@/lib/hooks/useVault';
import type { VaultHistory } from '@/lib/hooks/useVaultHistory';
import { TradingMode } from '@/lib/types/vault';
import {
  DATE_LOCALE,
  formatBps,
  formatPpm,
  formatCompactUsd,
  formatDay,
  formatDuration,
  formatFraction,
  formatSignedFraction,
  formatUsd,
  formatUsdValue,
  sharesToNumber,
  shortAddress,
  usdcToNumber,
} from '@/lib/utils/format';
import { exposureCap, hasMonth, ledBy } from '@/lib/vaults/discover';
import { kindOfMode } from '@/lib/vaults/kinds';
import { drawdownStopOff } from '@/lib/vaults/math';
import { depositorFigures, holderResults, type VaultStats } from '@/lib/vaults/stats';
import Button from '@/ui/Button/Button';
import DotBar from '@/ui/DotBar/DotBar';
import InfoTip from '@/ui/InfoTip/InfoTip';

import styles from './Factsheet.module.scss';
import HoldingsTables from './HoldingsTables';
import PositionsTable from './PositionsTable';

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
  const nav = usdcToNumber(details.netAssets ?? 0n);
  const total = positions.reduce((sum, p) => sum + Math.abs(p.positionValue), 0);
  const cap = stat ? exposureCap(stat) : null;
  if (core.isLoading) return <p className={styles.note}>{t('pos.loading')}</p>;
  const holdings = (
    <HoldingsTables
      spot={core.data?.spot ?? []}
      orders={core.data?.openOrders ?? []}
    />
  );
  if (!positions.length)
    return (
      <>
        <div className={styles.empty}>
          <h3>{t('pos.none')}</h3>
          <p>{details.state.emergency ? t('pos.noneStopped') : t('pos.noneFlat')}</p>
        </div>
        {holdings}
      </>
    );
  return (
    <>
      <PositionsTable positions={positions} />
      <p className={styles.sumline}>
        {t('pos.sum', { notional: formatCompactUsd(total), nav: formatCompactUsd(nav) })}{' '}
        {cap !== null ? (
          <InfoTip label={t('pos.capAbout')}>
            {cap === 'offchain' ? t('pos.capApi') : cap === 'none' ? t('pos.capNone') : t('pos.cap', { x: cap })}
          </InfoTip>
        ) : null}
      </p>
      {holdings}
    </>
  );
};

const Activity: React.FC<Props> = ({ vault, details, user }) => {
  const t = useTranslations('Factsheet');
  // The account's fills and the vault's own events through the data-source protocol (lib/data): every fill the
  // indexer's node saw and the full event history where it answers, page by page; else the API's latest fills and the
  // event log the page read.
  const feed = useActivity(vault, 10);
  // Trades (fills grouped per burst, every one of this vault's) where the indexer answers; its raw fills otherwise,
  // read only then.
  const trades = useTrades({ vault, all: true, limit: 10 });
  const now = useTradesClock();
  const viaIndexer = trades.served && !trades.failed;
  const fills = useFills(viaIndexer ? undefined : vault, 10);
  const recent = fills.rows;
  const flows = feed.rows.filter((a) => a.kind !== 'paid');
  return (
    <>
      {viaIndexer ? (
        <div
          className={styles.tw}
          title={t('act.tradesHint')}
        >
          <TradesTable
            rows={trades.answered ? trades.rows : null}
            limit={5}
            showVault={false}
            emptyText={t('act.noTradesIdx')}
            now={now}
          />
          {trades.hasMore ? (
            <p className={styles.note}>
              <Button
                size="small"
                theme="secondary"
                loading={trades.loading}
                onClick={trades.more}
              >
                {t('act.more')}
              </Button>
            </p>
          ) : null}
        </div>
      ) : recent.length ? (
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
          {fills.hasMore ? (
            <p className={styles.note}>
              <Button
                size="small"
                theme="secondary"
                loading={fills.loading}
                onClick={fills.more}
              >
                {t('act.more')}
              </Button>
            </p>
          ) : null}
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
              <time>{formatDay(a.time)}</time>
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.note}>{t('act.quiet')}</p>
      )}
      {feed.hasMore ? (
        <p className={styles.note}>
          <Button
            size="small"
            theme="secondary"
            loading={feed.loading}
            onClick={feed.more}
          >
            {t('act.more')}
          </Button>
        </p>
      ) : null}
      <h4>{t('act.queue')}</h4>
      <WithdrawalsPanel
        vault={vault}
        details={details}
        user={user}
      />
    </>
  );
};

const Depositors: React.FC<Props> = ({ vault, details, history, stat }) => {
  const t = useTranslations('Factsheet');
  const price = details.sharePrice ? sharesToNumber(details.sharePrice) : 0;
  // The depositors through the data-source protocol (lib/data): the full record where a source has one, else the
  // event log the page read.
  const rows = useAllDepositors({
    address: vault,
    kind: kindOfMode(details.state.mode),
    leader: details.state.leader,
    price,
  });
  const results = rows
    ? holderResultsOf(rows)
    : history
      ? holderResults(history.holderEvents, price, details.state.leader, feeHolders)
      : [];
  const figures = depositorFigures(results);
  const tvl = stat?.tvl ?? usdcToNumber(details.netAssets ?? 0n);
  // The leader's row first (the seed and later deposits), the ten largest depositors, the platform's fee shares last.
  const holders: HolderRow[] = rows ? holderRowsOf(rows) : results.map((r) => ({ ...r, role: 'depositor' as const }));
  const top = [
    ...holders.filter((h) => h.role === 'leader'),
    ...holders.filter((h) => h.role === 'depositor').slice(0, 10),
    ...holders.filter((h) => h.role === 'platform'),
  ];
  const largest = Math.max(1, ...top.map((h) => h.value));
  if (!history && !rows) return <p className={styles.note}>{t('dep.loading')}</p>;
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
        })}{' '}
        <InfoTip label={t('dep.methodAbout')}>{t('dep.method')}</InfoTip>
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
                  <td
                    className={styles.mono}
                    title={r.account}
                  >
                    {r.role === 'depositor' ? shortAddress(r.account) : t(`dep.${r.role}`)}
                  </td>
                  <td className={styles.n}>{r.since ? formatDay(r.since) : '—'}</td>
                  <td className={styles.n}>{formatUsdValue(r.value)}</td>
                  <td>
                    <div className={styles.dcell}>
                      <DotBar
                        value={r.value}
                        max={largest}
                        label={t('dep.shareLabel')}
                        text={t('dep.shareText', { pct: formatFraction(share, 2) })}
                      />
                      <span className={styles.num}>{formatFraction(share, 1)}</span>
                    </div>
                  </td>
                  <td className={clsx(styles.n, r.putIn > 0 && (r.result >= 0 ? styles.up : styles.dn))}>
                    {r.putIn > 0 ? formatSignedFraction(r.result, 1) : '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
};

const Terms: React.FC<Props> = ({ vault, details, stat }) => {
  const t = useTranslations('Factsheet');
  const tunables = usePlatformTunables();
  const strict = details.state.mode === TradingMode.Strict;
  const cap = stat ? exposureCap(stat) : null;
  const explorer = explorerUrl('address', vault);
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
          {row(t('terms.payout'), t('terms.payoutValue'), t('terms.payoutHelp'))}
          {row(
            t('terms.stake'),
            stat?.leaderStake !== null && stat?.leaderStake !== undefined
              ? t('terms.stakeValue', {
                  pct: formatFraction(stat.leaderStake, 0),
                  usd: formatCompactUsd(stat.leaderStakeUsd ?? 0),
                })
              : '—',
            t('terms.stakeHelp'),
          )}
          {row(t('terms.performance'), formatBps(details.performanceFeeBps), t('terms.performanceHelp'))}
          {row(t('terms.entry'), formatBps(details.entryFeeBps), t('terms.entryHelp'))}
          {row(t('terms.platformEntry'), formatPpm(details.platformEntryFeePpm), t('terms.platformEntryHelp'))}
          {strict && details.features.tradeFee
            ? row(
                t('terms.tradeFee'),
                tunables
                  ? t(tunables.chargeLimitOrders ? 'terms.tradeFeeAll' : 'terms.tradeFeeMarket', {
                      fee: formatBps(tunables.platformTradeFeeBps),
                    })
                  : '—',
                t('terms.tradeFeeHelp', { max: formatBps(Number(F.MAX_PLATFORM_TRADE_FEE_BPS)) }),
              )
            : null}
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
                href={explorer}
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
      <h4>
        {t('terms.platform')} <InfoTip label={t('terms.platformAbout')}>{t('terms.platformNote')}</InfoTip>
      </h4>
      <table className={styles.kvt}>
        <tbody>
          {row(
            t('terms.minWithdrawal'),
            tunables ? formatUsd(tunables.minWithdrawal) : '—',
            t('terms.minWithdrawalHelp', {
              min: formatUsd(F.MIN_MIN_WITHDRAWAL),
              max: formatUsd(F.MAX_MIN_WITHDRAWAL),
            }),
          )}
          {row(
            t('terms.taker'),
            tunables ? formatBps(tunables.takerFeeBps) : '—',
            t('terms.takerHelp', { min: formatBps(0), max: formatBps(Number(F.MAX_TAKER_FEE_BPS)) }),
          )}
          {strict
            ? row(
                t('terms.slippageCap'),
                tunables ? formatBps(tunables.closeSlippageCapBps) : '—',
                t('terms.slippageCapHelp', {
                  min: formatBps(Number(F.MIN_CLOSE_SLIPPAGE_CAP_BPS)),
                  max: formatBps(Number(F.MAX_CLOSE_SLIPPAGE_CAP_BPS)),
                }),
              )
            : null}
          {row(
            t('terms.retry'),
            tunables ? formatDuration(tunables.closeRetryDelay) : '—',
            t('terms.retryHelp', {
              min: formatDuration(Number(F.MIN_CLOSE_RETRY_DELAY)),
              max: formatDuration(Number(F.MAX_CLOSE_RETRY_DELAY)),
            }),
          )}
          {row(
            t('terms.credit'),
            tunables ? t('terms.blocks', { n: tunables.coreCreditBlocks }) : '—',
            t('terms.creditHelp', { min: Number(F.MIN_CORE_CREDIT_BLOCKS), max: Number(F.MAX_CORE_CREDIT_BLOCKS) }),
          )}
          {strict
            ? row(
                t('terms.ttl'),
                tunables ? formatDuration(tunables.maxTraderTtl) : '—',
                t('terms.ttlHelp', {
                  min: formatDuration(Number(F.MIN_MAX_TRADER_TTL)),
                  max: formatDuration(Number(F.MAX_MAX_TRADER_TTL)),
                }),
              )
            : null}
        </tbody>
      </table>
    </>
  );
};

const Leader: React.FC<Props> = ({ details, stat, all }) => {
  const t = useTranslations('Factsheet');
  const leader = details.state.leader;
  const others = ledBy(all, leader).filter((v) => v.address !== stat?.address);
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
