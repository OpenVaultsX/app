'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import OrdersTable, { type OrderColumn } from '@/components/Positions/OrdersTable';
import PositionsTable, { type PositionColumn } from '@/components/Positions/PositionsTable';
import { hyperliquidAppUrl } from '@/lib/config/network';
import type { Fill } from '@/lib/hooks/useFills';
import type { CoreAccountView, CoreOrderView, CorePositionView } from '@/lib/types/core';
import type { Market } from '@/lib/types/market';
import Confirm from '@/ui/Confirm/Confirm';
import TabBar from '@/ui/TabBar/TabBar';

import ClosePositionDialog, { type CloseOrder } from './ClosePositionDialog';
import TpslDialog, { type TpslRequest } from './TpslDialog';
import styles from './TradeTerminal.module.scss';
import { SECTIONS, useTerminalAccount } from './useTerminalAccount';
import { formatCoinAmount, formatDateTime, formatPrice, formatSignedUsd, formatUsdValue } from '@/lib/utils/format';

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
  const vm = useTerminalAccount({
    account,
    fills,
    onCancel,
    canCancel,
    onClose,
    marketOf,
    midOf,
    strict,
    priceBandBps,
  });
  const { section } = vm;
  // After the shared columns: the position's TP/SL (its resting trigger orders; the dialog edits them) and its close
  // buttons, Close all in the header once there is more than one position.
  const positionColumns: PositionColumn<CorePositionView>[] = [
    {
      key: 'tpsl',
      head: t('col.tpsl'),
      cell: (p) => {
        const legs = vm.tpslOf(p.coin);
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
      },
    },
    {
      key: 'close',
      head: vm.canCloseAll ? (
        <Confirm
          title={t('closeAllTitle')}
          points={t.raw('closeAllPoints') as string[]}
          confirmLabel={t('closeAll')}
          cancelLabel={t('keep')}
          tone="danger"
          onConfirm={vm.closeAll}
          trigger={(open) => (
            <button
              type="button"
              className={styles.linkButton}
              disabled={vm.isWorking('all')}
              onClick={open}
            >
              {vm.isWorking('all') ? t('closing') : t('closeAll')}
            </button>
          )}
        />
      ) : (
        t('col.close')
      ),
      cell: (p) => {
        const market = marketOf(p.coin);
        if (!onClose || !market) return null;
        // The same dialog opened on Limit and on Market: the whole position by default, the slider for part of it;
        // confirm sends the reduce-only order through the terminal's order path.
        return (
          <span className={styles.rowActions}>
            {(['limit', 'market'] as const).map((type) => (
              <ClosePositionDialog
                key={type}
                position={p}
                market={market}
                mid={midOf(p.coin)}
                initialType={type}
                strict={strict}
                priceBandBps={priceBandBps}
                onConfirm={(order) => onClose(p, order)}
                trigger={(open) => (
                  <button
                    type="button"
                    className={styles.linkButton}
                    disabled={vm.isWorking('all')}
                    onClick={open}
                  >
                    {t(type === 'limit' ? 'closeLimit' : 'closeMarket')}
                  </button>
                )}
              />
            ))}
          </span>
        );
      },
    },
  ];
  // After the shared order columns: cancel, Cancel all in the header once more than one order can be cancelled.
  const orderColumns: OrderColumn[] = [
    {
      key: 'cancel',
      head: vm.canCancelAll ? (
        <button
          type="button"
          className={styles.linkButton}
          disabled={vm.isWorking('cancel-all')}
          onClick={vm.cancelAll}
        >
          {vm.isWorking('cancel-all') ? t('cancelling') : t('cancelAll')}
        </button>
      ) : null,
      cell: (o) =>
        vm.canCancelOrder(o) ? (
          <button
            type="button"
            className={styles.linkButton}
            disabled={vm.isWorking(`o${o.oid}`) || vm.isWorking('cancel-all')}
            onClick={() => vm.cancelOrder(o)}
          >
            {vm.isWorking(`o${o.oid}`) ? t('cancelling') : t('cancel')}
          </button>
        ) : null,
    },
  ];

  return (
    <div className={styles.account}>
      <TabBar
        className={styles.accountTabs}
        size="dense"
        value={section}
        options={SECTIONS.map((value) => ({
          value,
          label: `${t(`section.${value}`)}${vm.counts[value] ? ` (${vm.counts[value]})` : ''}`,
        }))}
        onChange={vm.setSection}
      />
      <div className={styles.tableWrap}>
        {section === 'positions' ? (
          <PositionsTable
            positions={account?.positions ?? []}
            variant="terminal"
            onPickCoin={onPickCoin}
            extra={positionColumns}
          />
        ) : null}
        {section === 'orders' ? (
          <OrdersTable
            orders={account?.openOrders ?? []}
            variant="terminal"
            onPickCoin={onPickCoin}
            extra={orderColumns}
          />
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
                        {formatDateTime(f.time)}
                      </a>
                    ) : (
                      formatDateTime(f.time)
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
                    {formatCoinAmount(f.sz)} {f.coin}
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
              {vm.balances.map((b) => (
                <tr key={b.coin}>
                  <td>{b.coin}</td>
                  <td>{formatCoinAmount(b.total, 2)}</td>
                  <td>{formatCoinAmount(b.available, 2)}</td>
                  <td>{b.value === null ? '—' : formatUsdValue(b.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {vm.empty ? <p className={styles.emptyRow}>{t(`empty.${section}`)}</p> : null}
        {vm.error ? <p className={styles.cancelError}>{vm.error}</p> : null}
      </div>
    </div>
  );
};

export default TerminalAccount;
