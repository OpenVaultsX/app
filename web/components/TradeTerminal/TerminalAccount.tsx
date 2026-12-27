'use client';

import React, { useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { marketSlippage } from '@/components/OrderForm/orderMath';
import { hyperliquidAppUrl } from '@/lib/config/network';
import type { Fill } from '@/lib/hooks/useFills';
import { isTermsDeclined } from '@/lib/hooks/useTermsAcceptance';
import { formatSize, marketPrice } from '@/lib/hyperliquid/precision';
import type { CoreAccountView, CoreOrderView, CorePositionView } from '@/lib/types/core';
import type { Market } from '@/lib/types/market';
import Confirm from '@/ui/Confirm/Confirm';

import { CORE_GAS_HYPE } from '@/lib/config/constants';

import ClosePositionDialog, { type CloseOrder } from './ClosePositionDialog';
import TpslDialog, { type TpslRequest } from './TpslDialog';
import styles from './TradeTerminal.module.scss';
import { formatPrice, formatSignedUsd, formatUsdValue, NUMBER_LOCALE } from '@/lib/utils/format';

type Props = {
  account: CoreAccountView | undefined;
  fills: Fill[] | undefined;
  /** Resolves once the cancel went through, throws with the reason otherwise. */
  onCancel?: (order: CoreOrderView) => Promise<void>;
  canCancel?: (order: CoreOrderView) => boolean;
  /** Sends a reduce-only order against the position (limit or market, part or all of it); throws with the reason. */
  onClose?: (position: CorePositionView, order: CloseOrder) => Promise<void>;
  /** TP/SL for a position: offered when `reason` is null, otherwise the reason it is not. */
  tpsl?: { reason: string | null; onConfirm: (position: CorePositionView, request: TpslRequest) => Promise<void> };
  marketOf: (coin: string) => Market | undefined;
  /** Live mid of a coin; null while unknown. */
  midOf: (coin: string) => number | null;
  strict: boolean;
  priceBandBps: number;
  onPickCoin: (coin: string) => void;
};

/** A position's resting TP/SL: its reduce-only trigger orders, take-profits and stops apart. */
const tpslOf = (orders: CoreOrderView[] | undefined, coin: string) => {
  const legs = (orders ?? []).filter((o) => o.coin === coin && o.trigger !== null && o.reduceOnly);
  return {
    legs,
    tp: legs.find((o) => o.orderType.startsWith('Take Profit')) ?? null,
    sl: legs.find((o) => o.orderType.startsWith('Stop')) ?? null,
  };
};

type Section = 'positions' | 'orders' | 'history' | 'balances';
const SECTIONS: Section[] = ['positions', 'orders', 'history', 'balances'];

const num = (value: number, digits = 4) => value.toLocaleString(NUMBER_LOCALE, { maximumFractionDigits: digits });
const clock = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

/** As Hyperliquid labels a resting order: reduce-only orders close the opposite side. */
const orderDirection = (o: CoreOrderView) =>
  o.reduceOnly ? (o.side === 'B' ? 'Close Short' : 'Close Long') : o.side === 'B' ? 'Long' : 'Short';

/** The vault account under the chart: positions (with close), resting orders, trade history and spot balances. */
const TerminalAccount: React.FC<Props> = ({
  account,
  fills,
  onCancel,
  canCancel,
  onClose,
  tpsl,
  marketOf,
  midOf,
  strict,
  priceBandBps,
  onPickCoin,
}) => {
  const t = useTranslations('Terminal');
  const [section, setSection] = useState<Section>('positions');
  const [working, setWorking] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const track = async (key: string, task: () => Promise<void>) => {
    setError(null);
    setWorking((list) => [...list, key]);
    try {
      await task();
    } catch (cause) {
      if (!isTermsDeclined(cause)) setError(cause instanceof Error ? cause.message : t('cancelFailed'));
    } finally {
      setWorking((list) => list.filter((item) => item !== key));
    }
  };
  // The whole position at market: a reduce-only IOC within the usual slippage of the mid (strict vaults: within
  // their price band), as the Market button and Close all send it.
  const wholeAtMarket = (p: CorePositionView): CloseOrder | null => {
    const market = marketOf(p.coin);
    const mid = midOf(p.coin) ?? p.markPx;
    if (!market || !(mid > 0)) return null;
    return {
      type: 'market',
      price: marketPrice(mid, p.size < 0, marketSlippage(strict, priceBandBps), market.szDecimals, market.kind),
      size: formatSize(Math.abs(p.size), market.szDecimals),
    };
  };
  const closeWhole = async (p: CorePositionView) => {
    const order = wholeAtMarket(p);
    if (!order || !onClose) throw new Error(t('unknownMarket', { coin: p.coin }));
    await onClose(p, order);
  };
  // Balances as on Hyperliquid: the perp account's USDC first (all trades settle into it), then spot tokens.
  const balances = account
    ? [
        {
          coin: t('perpUsdc'),
          total: account.accountValue,
          available: account.withdrawable,
          value: account.accountValue,
        },
        ...account.spot
          .filter((b) => !(b.coin === 'HYPE' && b.total <= CORE_GAS_HYPE))
          .map((b) => ({
            coin: b.coin === 'USDC' ? t('spotUsdc') : b.coin,
            total: b.total,
            available: b.total,
            value: b.coin === 'USDC' ? b.total : null,
          })),
      ]
    : [];
  const cancellable = (account?.openOrders ?? []).filter((o) => onCancel && (canCancel?.(o) ?? true));
  const counts: Record<Section, number> = {
    positions: account?.positions.length ?? 0,
    orders: account?.openOrders.length ?? 0,
    history: 0,
    balances: balances.length,
  };
  const empty = section === 'history' ? (fills?.length ?? 0) === 0 : counts[section] === 0;

  return (
    <div className={styles.account}>
      <div
        className={styles.accountTabs}
        role="tablist"
      >
        {SECTIONS.map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={section === value}
            className={clsx(styles.accountTab, section === value && styles.accountTabActive)}
            onClick={() => setSection(value)}
          >
            {t(`section.${value}`)}
            {counts[value] ? ` (${counts[value]})` : ''}
          </button>
        ))}
      </div>
      <div className={styles.tableWrap}>
        {section === 'positions' ? (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>{t('col.market')}</th>
                <th>{t('col.size')}</th>
                <th>{t('col.value')}</th>
                <th>{t('col.entry')}</th>
                <th>{t('col.mark')}</th>
                <th>{t('col.pnl')}</th>
                <th>{t('col.liq')}</th>
                <th>{t('col.margin')}</th>
                <th>{t('col.funding')}</th>
                <th>{t('col.tpsl')}</th>
                <th>
                  {onClose && (account?.positions.length ?? 0) > 1 ? (
                    <Confirm
                      title={t('closeAllTitle')}
                      points={t.raw('closeAllPoints') as string[]}
                      confirmLabel={t('closeAll')}
                      cancelLabel={t('keep')}
                      tone="danger"
                      onConfirm={() =>
                        void track('all', async () => {
                          for (const p of account?.positions ?? []) await closeWhole(p);
                        })
                      }
                      trigger={(open) => (
                        <button
                          type="button"
                          className={styles.linkButton}
                          disabled={working.includes('all')}
                          onClick={open}
                        >
                          {working.includes('all') ? t('closing') : t('closeAll')}
                        </button>
                      )}
                    />
                  ) : (
                    t('col.close')
                  )}
                </th>
              </tr>
            </thead>
            <tbody>
              {account?.positions.map((p) => (
                <tr key={p.coin}>
                  <td>
                    <button
                      type="button"
                      className={clsx(styles.coin, p.size > 0 ? styles.longEdge : styles.shortEdge)}
                      onClick={() => onPickCoin(p.coin)}
                    >
                      {p.coin} <span>{p.leverage}x</span>
                    </button>
                  </td>
                  <td className={p.size > 0 ? styles.up : styles.down}>
                    {num(p.size)} {p.coin}
                  </td>
                  <td>{formatUsdValue(p.positionValue)}</td>
                  <td>{formatPrice(p.entryPx)}</td>
                  <td>{formatPrice(p.markPx)}</td>
                  <td className={p.unrealizedPnl >= 0 ? styles.up : styles.down}>
                    {p.unrealizedPnl >= 0 ? '+' : ''}
                    {formatUsdValue(p.unrealizedPnl)} <span>({(p.roe * 100).toFixed(1)}%)</span>
                  </td>
                  <td>{p.liquidationPx === null ? '—' : formatPrice(p.liquidationPx)}</td>
                  <td>
                    {formatUsdValue(p.positionValue / (p.leverage || 1))}{' '}
                    <span className={styles.muted}>({p.leverageType === 'cross' ? t('cross') : t('isolated')})</span>
                  </td>
                  <td className={p.funding === null ? undefined : p.funding >= 0 ? styles.up : styles.down}>
                    {p.funding === null ? '—' : formatUsdValue(p.funding)}
                  </td>
                  <td>
                    {(() => {
                      const legs = tpslOf(account?.openOrders, p.coin);
                      const market = marketOf(p.coin);
                      const label = `${legs.tp ? formatPrice(legs.tp.triggerPx ?? 0) : '—'} / ${legs.sl ? formatPrice(legs.sl.triggerPx ?? 0) : '—'}`;
                      if (!tpsl || !market) return <span className={styles.muted}>{label}</span>;
                      if (tpsl.reason) {
                        return (
                          <span
                            className={styles.muted}
                            title={tpsl.reason}
                          >
                            {label}
                          </span>
                        );
                      }
                      return (
                        <TpslDialog
                          position={p}
                          market={market}
                          mark={p.markPx}
                          existing={legs.legs}
                          onConfirm={(request) => tpsl.onConfirm(p, request)}
                          trigger={(open) => (
                            <button
                              type="button"
                              className={styles.linkButton}
                              aria-label={t('editTpsl', { coin: p.coin })}
                              onClick={open}
                            >
                              {label} ✎
                            </button>
                          )}
                        />
                      );
                    })()}
                  </td>
                  <td>
                    <span className={styles.rowActions}>
                      {onClose && marketOf(p.coin) ? (
                        <ClosePositionDialog
                          position={p}
                          market={marketOf(p.coin) as Market}
                          mid={midOf(p.coin)}
                          initialType="limit"
                          strict={strict}
                          priceBandBps={priceBandBps}
                          onConfirm={(order) => onClose(p, order)}
                          trigger={(open) => (
                            <button
                              type="button"
                              className={styles.linkButton}
                              disabled={working.includes(p.coin) || working.includes('all')}
                              onClick={open}
                            >
                              {t('closeLimit')}
                            </button>
                          )}
                        />
                      ) : null}
                      {onClose && wholeAtMarket(p) ? (
                        <Confirm
                          title={t('closeMarketTitle', { coin: p.coin })}
                          points={[
                            t('closeMarketSize', {
                              size: num(Math.abs(p.size)),
                              coin: p.coin,
                              value: formatUsdValue(p.positionValue),
                            }),
                            t('closeMarketPrice', { price: formatPrice(p.markPx) }),
                            t('closeMarketPnl', { pnl: formatUsdValue(p.unrealizedPnl) }),
                          ]}
                          confirmLabel={t('closeMarket')}
                          cancelLabel={t('keep')}
                          tone="danger"
                          onConfirm={() => void track(p.coin, () => closeWhole(p))}
                          trigger={(open) => (
                            <button
                              type="button"
                              className={styles.linkButton}
                              disabled={working.includes(p.coin) || working.includes('all')}
                              onClick={open}
                            >
                              {working.includes(p.coin) ? t('closing') : t('closeMarket')}
                            </button>
                          )}
                        />
                      ) : null}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {section === 'orders' ? (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>{t('col.time')}</th>
                <th>{t('col.type')}</th>
                <th>{t('col.market')}</th>
                <th>{t('col.direction')}</th>
                <th>{t('col.size')}</th>
                <th>{t('col.origSize')}</th>
                <th>{t('col.orderValue')}</th>
                <th>{t('col.price')}</th>
                <th>{t('col.reduceOnly')}</th>
                <th>{t('col.trigger')}</th>
                <th>
                  {cancellable.length > 1 ? (
                    <button
                      type="button"
                      className={styles.linkButton}
                      disabled={working.includes('cancel-all')}
                      onClick={() =>
                        void track('cancel-all', async () => {
                          for (const o of cancellable) await onCancel!(o);
                        })
                      }
                    >
                      {working.includes('cancel-all') ? t('cancelling') : t('cancelAll')}
                    </button>
                  ) : null}
                </th>
              </tr>
            </thead>
            <tbody>
              {account?.openOrders.map((o) => (
                <tr key={o.oid}>
                  <td className={styles.muted}>{o.timestamp === null ? '—' : clock(o.timestamp)}</td>
                  <td>{o.orderType}</td>
                  <td>
                    <button
                      type="button"
                      className={clsx(styles.coin, o.side === 'B' ? styles.longEdge : styles.shortEdge)}
                      onClick={() => onPickCoin(o.coin)}
                    >
                      {o.coin}
                    </button>
                  </td>
                  <td className={o.side === 'B' ? styles.up : styles.down}>{orderDirection(o)}</td>
                  <td>{num(Number(o.sz))}</td>
                  <td>{num(Number(o.origSz))}</td>
                  <td>{formatUsdValue(Number(o.limitPx) * Number(o.sz))}</td>
                  <td>{formatPrice(Number(o.limitPx))}</td>
                  <td>{o.reduceOnly ? t('yes') : t('no')}</td>
                  <td className={styles.muted}>{o.trigger ?? '—'}</td>
                  <td>
                    {onCancel && (canCancel?.(o) ?? true) ? (
                      <button
                        type="button"
                        className={styles.linkButton}
                        disabled={working.includes(`o${o.oid}`) || working.includes('cancel-all')}
                        onClick={() => void track(`o${o.oid}`, () => onCancel(o))}
                      >
                        {working.includes(`o${o.oid}`) ? t('cancelling') : t('cancel')}
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {section === 'history' ? (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>{t('col.time')}</th>
                <th>{t('col.market')}</th>
                <th>{t('col.direction')}</th>
                <th>{t('col.price')}</th>
                <th>{t('col.size')}</th>
                <th>{t('col.tradeValue')}</th>
                <th>{t('col.fee')}</th>
                <th>{t('col.closedPnl')}</th>
              </tr>
            </thead>
            <tbody>
              {fills?.map((f, i) => (
                <tr key={`${f.time}-${f.coin}-${i}`}>
                  <td className={styles.muted}>
                    {f.time === null ? (
                      '—'
                    ) : f.hash ? (
                      <a
                        href={`${hyperliquidAppUrl}/explorer/tx/${f.hash}`}
                        target="_blank"
                        rel="noreferrer"
                        className={styles.timeLink}
                      >
                        {clock(f.time)}
                      </a>
                    ) : (
                      clock(f.time)
                    )}
                  </td>
                  <td>
                    <button
                      type="button"
                      className={clsx(styles.coin, f.side === 'B' ? styles.longEdge : styles.shortEdge)}
                      onClick={() => onPickCoin(f.coin)}
                    >
                      {f.coin}
                    </button>
                  </td>
                  <td className={clsx(f.side === 'B' ? styles.up : styles.down, f.liquidation && styles.liquidation)}>
                    {f.dir}
                  </td>
                  <td>{formatPrice(f.px)}</td>
                  <td>
                    {num(f.sz)} {f.coin}
                  </td>
                  <td>{formatUsdValue(f.px * f.sz)}</td>
                  <td>{f.fee === null ? '—' : formatUsdValue(f.fee)}</td>
                  <td className={f.closedPnl ? (f.closedPnl > 0 ? styles.up : styles.down) : undefined}>
                    {f.closedPnl === null || f.closedPnl === 0 ? '—' : formatSignedUsd(f.closedPnl)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {section === 'balances' ? (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>{t('col.coin')}</th>
                <th>{t('col.total')}</th>
                <th>{t('col.available')}</th>
                <th>{t('col.usdValue')}</th>
              </tr>
            </thead>
            <tbody>
              {balances.map((b) => (
                <tr key={b.coin}>
                  <td>{b.coin}</td>
                  <td>{num(b.total, 2)}</td>
                  <td>{num(b.available, 2)}</td>
                  <td>{b.value === null ? '—' : formatUsdValue(b.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {empty ? <p className={styles.emptyRow}>{t(`empty.${section}`)}</p> : null}
        {error ? <p className={styles.cancelError}>{error}</p> : null}
      </div>
    </div>
  );
};

export default TerminalAccount;
