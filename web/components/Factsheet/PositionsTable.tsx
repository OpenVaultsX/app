'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import type { CorePositionView } from '@/lib/types/core';
import { formatFraction, formatMultiple, formatSignedUsd, formatUsdValue } from '@/lib/utils/format';
import DotBar from '@/ui/DotBar/DotBar';

import styles from './Factsheet.module.scss';

type Props = {
  positions: readonly Pick<CorePositionView, 'coin' | 'size' | 'positionValue' | 'unrealizedPnl'>[];
  /** The vault's value (USD): each position's exposure is its notional over it. */
  nav: number;
};

/** Open positions on a factsheet: side, notional, share of all notional, exposure in times the vault, and PnL. */
const PositionsTable: React.FC<Props> = ({ positions, nav }) => {
  const t = useTranslations('Factsheet');
  const total = positions.reduce((sum, p) => sum + Math.abs(p.positionValue), 0);
  return (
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
                <td className={styles.n}>{formatMultiple(nav > 0 ? notional / nav : null)}</td>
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
  );
};

export default PositionsTable;
