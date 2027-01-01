'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import OrderBook from '@/components/OrderBook/OrderBook';
import OrderForm from '@/components/OrderForm/OrderForm';
import SetupLine from '@/components/VaultReadiness/SetupLine';
import PriceChart from '@/components/PriceChart/PriceChart';
import { Link } from '@/i18n/routing';
import { formatMultiple, formatSignedUsd, formatUsd, formatUsdValue } from '@/lib/utils/format';

import FavoritesBar from './FavoritesBar';
import MarketBar from './MarketBar';
import TraderKeyBar from '@/components/TraderKeyBar/TraderKeyBar';

import CountedOrders from './CountedOrders';
import DexMargin from './DexMargin';
import TerminalAccount from './TerminalAccount';
import styles from './TradeTerminal.module.scss';
import { INTERVALS, useTradeTerminal } from './useTradeTerminal';

/**
 * Full-screen trading view for a vault's HyperCore account, in the layout traders know from exchanges: market strip,
 * chart, book and tape, order form, and the account underneath. Market data comes straight from Hyperliquid;
 * orders go through the vault's API key (or the vault contract in strict mode).
 */

const TradeTerminal: React.FC<{ vault: Address }> = ({ vault }) => {
  const t = useTranslations('Terminal');
  const ts = useTranslations('Setup');
  const vm = useTradeTerminal(vault);
  const { details, summary, market, isLeader, strict } = vm;

  if (!details) return <p className={styles.note}>{vm.isLoading ? t('loading') : t('notFound')}</p>;

  return (
    <div className={styles.terminal}>
      {/* Whose terminal this is (view-only, or "trading for") is the shell's notice bar: RouteAddress TradeRoute. */}
      {isLeader && strict ? (
        <TraderKeyBar
          traderKey={vm.traderKey}
          hypeUsd={vm.hypeUsd}
        />
      ) : null}
      <FavoritesBar
        markets={vm.tradable}
        selected={market}
        onSelect={vm.select}
      />
      <div className={styles.top}>
        <MarketBar
          markets={vm.pickerMarkets}
          market={market}
          mids={vm.mids}
          stats={vm.stats}
          priceDecimals={vm.priceDecimals}
          onSelect={vm.select}
          adder={vm.adder}
        />
        <Link
          href={`/vault/${vault}`}
          className={styles.vaultLink}
        >
          <span className={styles.muted}>{t('tradingFor')}</span> {details.name}
          <span className={clsx(styles.modeDot, strict && styles.modeStrict)}>{strict ? t('strict') : t('agent')}</span>
        </Link>
      </div>

      <section className={styles.chartPanel}>
        <div className={styles.chartTools}>
          {INTERVALS.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={vm.interval === value}
              className={clsx(styles.interval, vm.interval === value && styles.intervalActive)}
              onClick={() => vm.setCandleInterval(value)}
            >
              {value}
            </button>
          ))}
        </div>
        <div className={styles.chartBody}>
          <PriceChart
            coin={market?.coin}
            interval={vm.interval}
            fills={vm.marketFills}
            position={vm.chartPosition}
            orders={vm.chartOrders}
            priceDecimals={vm.priceDecimals}
          />
        </div>
      </section>

      <section className={styles.bookPanel}>
        <OrderBook
          coin={market?.coin ?? ''}
          mid={vm.mid}
          aggregation={vm.aggregation}
          onAggregation={vm.setAggregation}
          priceDecimals={vm.priceDecimals}
          sizeDecimals={vm.sizeDecimals}
          onPick={vm.pick}
        />
      </section>

      <section className={styles.orderPanel}>
        {!market ? null : vm.ticketPending ? (
          // Who is looking, and whether their vault is ready, is not known yet: hold the panel's place.
          <div
            className={styles.pendingPanel}
            aria-hidden="true"
          />
        ) : vm.needsSetup ? (
          <SetupLine
            vault={vault}
            steps={vm.readiness.steps}
            className={styles.setupLine}
          />
        ) : isLeader && vm.referralSettling ? (
          <p
            className={styles.setupLine}
            aria-live="polite"
          >
            {ts('settingReferral')}
          </p>
        ) : (
          <OrderForm
            vault={vault}
            details={details}
            market={market}
            mid={vm.mid}
            pickedPrice={vm.pickedPrice}
            exchange={vm.exchange}
            isLeader={isLeader}
            account={summary}
          />
        )}
        {market && market.dex ? (
          <DexMargin
            vault={vault}
            market={market}
            strict={strict}
            canMove={vm.canMoveMargin}
            traderKey={strict ? vm.traderKey : undefined}
            exchange={strict ? undefined : vm.exchange}
            dex={vm.dexMargin}
            main={vm.mainMargin}
            onMoved={vm.refetchAccount}
          />
        ) : null}
      </section>

      <section className={styles.accountPanel}>
        {isLeader && strict ? (
          <CountedOrders
            orders={vm.counted}
            coinOf={vm.coinOf}
            keyActive={vm.traderKey.active}
            onRelease={vm.releaseNow}
          />
        ) : null}
        <TerminalAccount
          account={summary}
          fills={vm.fills}
          onClose={vm.closePosition}
          tpsl={vm.tpsl}
          marketOf={vm.marketOf}
          midOf={vm.midOf}
          strict={strict}
          priceBandBps={details.priceBandBps}
          onCancel={vm.cancel}
          canCancel={vm.canCancel}
          onPickCoin={vm.pickCoin}
        />
      </section>

      <section className={styles.summaryPanel}>
        <h2 className={styles.summaryTitle}>{t('vaultAccount')}</h2>
        <dl className={styles.summaryList}>
          <div>
            <dt>{t('accountValue')}</dt>
            <dd>{summary ? formatUsdValue(summary.accountValue) : '—'}</dd>
          </div>
          <div>
            <dt>{t('unrealizedPnl')}</dt>
            <dd className={vm.unrealized > 0 ? styles.up : vm.unrealized < 0 ? styles.down : undefined}>
              {summary ? formatSignedUsd(vm.unrealized) : '—'}
            </dd>
          </div>
          <div>
            <dt>{t('marginUsed')}</dt>
            <dd>{summary ? formatUsdValue(summary.marginUsed) : '—'}</dd>
          </div>
          <div title={t('maintenanceHint')}>
            <dt>{t('maintenanceMargin')}</dt>
            <dd>{summary?.maintenanceMargin != null ? formatUsdValue(summary.maintenanceMargin) : '—'}</dd>
          </div>
          <div>
            <dt>{t('withdrawable')}</dt>
            <dd>{summary ? formatUsdValue(summary.withdrawable) : '—'}</dd>
          </div>
          <div>
            <dt>{t('accountLeverage')}</dt>
            <dd>
              {formatMultiple(summary && summary.accountValue > 0 ? summary.exposure / summary.accountValue : null)}
            </dd>
          </div>
          <div>
            <dt>{t('vaultNav')}</dt>
            <dd>{details.netAssets !== null ? formatUsd(details.netAssets) : '—'}</dd>
          </div>
        </dl>
      </section>
    </div>
  );
};

export default TradeTerminal;
