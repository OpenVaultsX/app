'use client';

import React, { useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useFills } from '@/lib/hooks/useFills';
import { useMarkets } from '@/lib/hooks/useMarkets';
import type { CorePositionView } from '@/lib/types/core';
import {
  formatCompactUsd,
  formatPrice,
  formatSignedFraction,
  formatSignedUsd,
  formatUsdValue,
} from '@/lib/utils/format';

import { haptic, useIndicator } from '@/ui/Tabs/useIndicator';

import styles from './VaultBoard.module.scss';

export type BoardTab = { value: string; label: string; count?: number; content: ReactNode };

type Props = {
  vault: Address;
  /** Read Hyperliquid even on the devnet (native Hyperliquid vaults). */
  live?: boolean;
  /** Tabs after the account ones (withdrawals, activity, depositors...). */
  extra: BoardTab[];
  /** Shown above the tables (e.g. USDC not yet on Hyperliquid). */
  notice?: ReactNode;
};

/** Coin logo from Hyperliquid's app, a letter when there is none. */
const CoinIcon: React.FC<{ coin: string }> = ({ coin }) => {
  const [failed, setFailed] = useState(false);
  if (failed) return <span className={styles.coinFallback}>{coin.slice(0, 1)}</span>;
  return (
    <img
      className={styles.coinIcon}
      src={`https://app.hyperliquid.xyz/coins/${coin}.svg`}
      alt=""
      width={22}
      height={22}
      onError={() => setFailed(true)}
    />
  );
};

const PositionRow: React.FC<{ position: CorePositionView }> = ({ position: p }) => {
  const t = useTranslations('CoreAccount');
  const long = p.size > 0;
  const distance = p.liquidationPx === null ? null : Math.abs(p.markPx - p.liquidationPx) / p.markPx;
  return (
    <tr>
      <td>
        <span className={styles.coin}>
          <CoinIcon coin={p.coin} />
          {p.coin}
        </span>
      </td>
      <td>
        <span className={styles.sideCell}>
          <span className={clsx(styles.side, long ? styles.long : styles.short)}>{long ? t('long') : t('short')}</span>
          <span className={styles.muted}>
            {p.leverage}x {t(p.leverageType)}
          </span>
        </span>
      </td>
      <td className={styles.num}>
        <span className={styles.main}>{formatCompactUsd(p.positionValue)}</span>
        <span className={styles.sub}>
          {Math.abs(p.size).toLocaleString('en-US', { maximumFractionDigits: 6 })} {p.coin}
        </span>
      </td>
      <td className={styles.num}>{formatPrice(p.entryPx)}</td>
      <td className={styles.num}>{formatPrice(p.markPx)}</td>
      <td className={clsx(styles.num, p.unrealizedPnl >= 0 ? styles.up : styles.down)}>
        <span className={styles.main}>{formatSignedUsd(p.unrealizedPnl, true)}</span>
        <span className={styles.sub}>{formatSignedFraction(p.roe)}</span>
      </td>
      <td className={clsx(styles.num, p.funding !== null && (p.funding >= 0 ? styles.up : styles.down))}>
        {p.funding === null ? '—' : formatSignedUsd(p.funding, true)}
      </td>
      <td className={styles.num}>
        {p.liquidationPx === null || distance === null ? (
          '—'
        ) : (
          <>
            <span className={styles.main}>{formatPrice(p.liquidationPx)}</span>
            <span className={styles.distance}>
              <span className={styles.meter}>
                <span style={{ width: `${Math.min(100, distance * 100)}%` }} />
              </span>
              {(distance * 100).toFixed(1)}%
            </span>
          </>
        )}
      </td>
    </tr>
  );
};

/**
 * The bottom of a vault page: the vault's Hyperliquid account (positions, open orders, spot balances) and the
 * vault's own tabs, in one board with pill tabs and a live margin line.
 */
const VaultBoard: React.FC<Props> = ({ vault, live = false, extra, notice }) => {
  const t = useTranslations('CoreAccount');
  const { data, isLoading, error } = useCoreAccount(vault, live);
  const [tab, setTab] = useState('positions');
  const markets = useMarkets();
  const fills = useFills(vault, markets.data, live);
  const indicator = useIndicator<HTMLDivElement>(tab);

  const tabs: { value: string; label: string; count?: number }[] = [
    { value: 'positions', label: t('positions'), count: data?.positions.length },
    { value: 'orders', label: t('openOrders'), count: data?.openOrders.length || undefined },
    { value: 'trades', label: t('tradeHistory') },
    { value: 'balances', label: t('balances') },
    ...extra.map(({ value, label, count }) => ({ value, label, count })),
  ];

  const state = isLoading ? t('loading') : error || !data ? t('error') : null;

  return (
    <section className={styles.board}>
      <div className={styles.bar}>
        <div
          ref={indicator.container}
          className={styles.tabs}
          role="tablist"
        >
          <span
            className={styles.lens}
            style={indicator.style}
            aria-hidden="true"
          />
          {tabs.map((item) => (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={tab === item.value}
              className={clsx(styles.tab, tab === item.value && styles.active)}
              onClick={() => {
                if (item.value !== tab) haptic();
                setTab(item.value);
              }}
            >
              {item.label}
              {item.count ? <span className={styles.count}>{item.count}</span> : null}
            </button>
          ))}
        </div>
        {data && ['positions', 'orders', 'trades', 'balances'].includes(tab) ? (
          <div className={styles.live}>
            <span
              className={styles.dot}
              aria-hidden="true"
            />
            <span className={styles.liveLabel}>{t('live')}</span>
            <span>{t('liveNote')}</span>
          </div>
        ) : null}
      </div>

      <div
        className={styles.panel}
        key={tab}
        role="tabpanel"
      >
        {notice ? <div className={styles.notice}>{notice}</div> : null}
        {tab === 'positions' || tab === 'orders' || tab === 'trades' || tab === 'balances' ? (
          state ? (
            <p className={styles.empty}>{state}</p>
          ) : data ? (
            <div className={styles.scroll}>
              {tab === 'positions' ? (
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>{t('coin')}</th>
                      <th>{t('side')}</th>
                      <th className={styles.num}>{t('value')}</th>
                      <th className={styles.num}>{t('entry')}</th>
                      <th className={styles.num}>{t('mark')}</th>
                      <th className={styles.num}>{t('pnlRoe')}</th>
                      <th className={styles.num}>{t('funding')}</th>
                      <th className={styles.num}>{t('liquidation')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.positions.length === 0 ? (
                      <tr>
                        <td
                          colSpan={8}
                          className={styles.empty}
                        >
                          {t('noPositions')}
                        </td>
                      </tr>
                    ) : (
                      data.positions.map((position) => (
                        <PositionRow
                          key={position.coin}
                          position={position}
                        />
                      ))
                    )}
                  </tbody>
                </table>
              ) : null}
              {tab === 'orders' ? (
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>{t('coin')}</th>
                      <th>{t('direction')}</th>
                      <th className={styles.num}>{t('price')}</th>
                      <th className={styles.num}>{t('size')}</th>
                      <th className={styles.num}>{t('type')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.openOrders.length === 0 ? (
                      <tr>
                        <td
                          colSpan={5}
                          className={styles.empty}
                        >
                          {t('noOrders')}
                        </td>
                      </tr>
                    ) : (
                      data.openOrders.map((order) => (
                        <tr key={order.oid}>
                          <td>
                            <span className={styles.coin}>
                              <CoinIcon coin={order.coin} />
                              {order.coin}
                            </span>
                          </td>
                          <td>
                            <span className={clsx(styles.side, order.side === 'B' ? styles.long : styles.short)}>
                              {order.side === 'B' ? t('buy') : t('sell')}
                            </span>
                          </td>
                          <td className={styles.num}>{order.limitPx}</td>
                          <td className={styles.num}>{order.sz}</td>
                          <td className={styles.num}>{order.orderType}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              ) : null}
              {tab === 'trades' ? (
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>{t('time')}</th>
                      <th>{t('coin')}</th>
                      <th>{t('direction')}</th>
                      <th className={styles.num}>{t('price')}</th>
                      <th className={styles.num}>{t('tradeValue')}</th>
                      <th className={styles.num}>{t('fee')}</th>
                      <th className={styles.num}>{t('closedPnl')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {!fills.data?.length ? (
                      <tr>
                        <td
                          colSpan={7}
                          className={styles.empty}
                        >
                          {fills.isLoading ? t('loading') : t('noTrades')}
                        </td>
                      </tr>
                    ) : (
                      fills.data.map((f, i) => (
                        <tr key={`${f.time}-${f.coin}-${i}`}>
                          <td className={styles.muted}>
                            {f.time
                              ? new Date(f.time).toLocaleString(undefined, {
                                  month: 'short',
                                  day: 'numeric',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })
                              : '—'}
                          </td>
                          <td>
                            <span className={styles.coin}>
                              <CoinIcon coin={f.coin} />
                              {f.coin}
                            </span>
                          </td>
                          <td>
                            <span className={clsx(styles.side, f.side === 'B' ? styles.long : styles.short)}>
                              {f.dir}
                            </span>
                          </td>
                          <td className={styles.num}>{formatPrice(f.px)}</td>
                          <td className={styles.num}>
                            <span className={styles.main}>{formatUsdValue(f.px * f.sz)}</span>
                            <span className={styles.sub}>
                              {f.sz.toLocaleString('en-US', { maximumFractionDigits: 6 })} {f.coin}
                            </span>
                          </td>
                          <td className={styles.num}>{f.fee === null ? '—' : formatUsdValue(f.fee)}</td>
                          <td
                            className={clsx(
                              styles.num,
                              f.closedPnl ? (f.closedPnl > 0 ? styles.up : styles.down) : undefined,
                            )}
                          >
                            {f.closedPnl === null
                              ? '—'
                              : f.closedPnl
                                ? formatSignedUsd(f.closedPnl, true)
                                : formatUsdValue(0)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              ) : null}
              {tab === 'balances' ? (
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>{t('coin')}</th>
                      <th className={styles.num}>{t('total')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>
                        <span className={styles.coin}>
                          <CoinIcon coin="USDC" />
                          {t('perpUsdc')}
                        </span>
                      </td>
                      <td className={styles.num}>{formatUsdValue(data.accountValue)}</td>
                    </tr>
                    {data.spot
                      .filter((balance) => !(balance.coin === 'HYPE' && balance.total <= 0.1))
                      .map((balance) => (
                        <tr key={balance.coin}>
                          <td>
                            <span className={styles.coin}>
                              <CoinIcon coin={balance.coin} />
                              {balance.coin}
                            </span>
                          </td>
                          <td className={styles.num}>
                            {balance.total.toLocaleString('en-US', { maximumFractionDigits: 6 })}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              ) : null}
            </div>
          ) : null
        ) : (
          <div className={styles.extra}>{extra.find((item) => item.value === tab)?.content}</div>
        )}
      </div>
    </section>
  );
};

export default VaultBoard;
