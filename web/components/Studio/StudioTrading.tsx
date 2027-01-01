'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { terminalHref } from '@/components/AppShell/appPaths';
import PositionsTable from '@/components/Positions/PositionsTable';
import { Link } from '@/i18n/routing';
import { vaultConstants } from '@/lib/contracts/generated/constants';
import { formatBps, formatMultiple, formatUsdValue } from '@/lib/utils/format';
import { buttonClass } from '@/ui/Button/Button';
import DotBar from '@/ui/DotBar/DotBar';

import type { StudioProps } from './Studio';
import EmptyState from '@/ui/EmptyState/EmptyState';
import { useStudioTrading } from './useStudioTrading';
import styles from './Studio.module.scss';

const MAX_ACTIVE = Number(vaultConstants.MAX_ACTIVE);

/**
 * Trading: exposure as the contract checks it (open perp notional plus counted resting orders) against the vault's
 * cap, the active set against MAX_ACTIVE (Public vaults), the limits on every order, and the open positions.
 */
const StudioTrading: React.FC<StudioProps> = ({ vault, details, stat }) => {
  const t = useTranslations('Studio');
  const { strict, resting, active, loading, positions, notional, exposure, cap, capX, hot, label } = useStudioTrading({
    vault,
    details,
    stat,
  });

  return (
    <div className={styles.grid}>
      <section className={clsx(styles.card, styles.c4)}>
        <header>
          <h3>{t('trade.limits')}</h3>
        </header>
        <div className={styles.cb}>
          <div className={styles.row}>
            <span>{t('trade.exposure')}</span>
            <b className={clsx(styles.num, hot && styles.warn)}>
              {formatMultiple(exposure.ofNav)}
              {capX !== null ? ` ${t('trade.of', { x: capX })}` : ''}
            </b>
          </div>
          {capX !== null && exposure.ofNav !== null ? (
            <div className={styles.meter}>
              <DotBar
                value={exposure.ofNav}
                max={capX}
                tone={hot ? 'warn' : 'accent'}
                label={t('trade.exposure')}
                text={t('trade.exposureText', { x: exposure.ofNav.toFixed(2), cap: capX })}
              />
            </div>
          ) : null}
          <p className={styles.note}>
            {cap === 'offchain'
              ? t('trade.capApi')
              : cap === 'none'
                ? t('trade.capNone')
                : t('trade.capNote', { resting: formatUsdValue(resting) })}
          </p>
          <table className={styles.kvt}>
            <tbody>
              {strict ? (
                <>
                  <tr>
                    <th>{t('trade.active')}</th>
                    <td>{active === null ? '—' : t('trade.activeValue', { n: active, max: MAX_ACTIVE })}</td>
                  </tr>
                  <tr>
                    <th>{t('trade.listed')}</th>
                    <td>{details.markets.length}</td>
                  </tr>
                  <tr>
                    <th>{t('terms.band')}</th>
                    <td>{t('terms.bandValue', { pct: formatBps(details.priceBandBps) })}</td>
                  </tr>
                  <tr>
                    <th>{t('terms.orderCap')}</th>
                    <td>{t('terms.orderCapValue', { pct: formatBps(details.maxOrderNotionalBps) })}</td>
                  </tr>
                </>
              ) : (
                <tr>
                  <th>{t('terms.mode')}</th>
                  <td>{t('terms.apiNote')}</td>
                </tr>
              )}
            </tbody>
          </table>
          {strict ? <p className={styles.note}>{t('trade.contractNote')}</p> : null}
          {!details.state.emergency ? (
            <Link
              href={terminalHref(vault)}
              className={buttonClass({ size: 'small', className: styles.meter })}
            >
              {t('terminal')}
            </Link>
          ) : null}
        </div>
      </section>
      <section className={clsx(styles.card, styles.c8)}>
        <header>
          <h3>{t('trade.positions')}</h3>
          <span className={clsx(styles.note, styles.r)}>
            {positions.length ? t('trade.notional', { usd: formatUsdValue(notional) }) : ''}
          </span>
        </header>
        <div className={clsx(styles.cb, styles.tw)}>
          {positions.length ? (
            <PositionsTable positions={positions} />
          ) : (
            <EmptyState title={loading ? t('loading') : t('trade.none')}>
              {loading ? null : <p>{t('trade.noneBody')}</p>}
            </EmptyState>
          )}
          {strict && details.markets.length ? (
            <p className={styles.note}>{t('trade.listedAll', { list: details.markets.map(label).join(', ') })}</p>
          ) : null}
        </div>
      </section>
    </div>
  );
};

export default StudioTrading;
