'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { formatUsdValue } from '@/lib/utils/format';
import Button from '@/ui/Button/Button';
import Confirm from '@/ui/Confirm/Confirm';

import { useEmergencyPanel } from './useEmergencyPanel';
import styles from './EmergencyPanel.module.scss';

/**
 * A stopped vault, explained: the stopping transaction cancelled the resting orders it was given and sent orders
 * closing every position. While some are still open anyone closes what is left (emergencyClose, at a price band the
 * contract sets); once nothing is open anyone runs the distribution, which pays every holder the same amount per share,
 * in rounds: USDC that reaches the vault later goes out in the next one.
 */
const EmergencyPanel: React.FC<{ vault: Address }> = ({ vault }) => {
  const t = useTranslations('Emergency');
  const tr = useTranslations('StopReason');
  const vm = useEmergencyPanel(vault);
  const { positions, orders, holders, paidHolders, perShare } = vm;

  return (
    <section className={styles.panel}>
      <div className={styles.head}>
        <span className={styles.badge}>{vm.reason ? tr(vm.reason) : t('badge')}</span>
        <h2>{t('title')}</h2>
      </div>
      <div className={styles.columns}>
        <div>
          <h3>{t('didTitle')}</h3>
          <ul className={styles.did}>
            <li>{t('did1')}</li>
            <li>{t('did2')}</li>
            <li>{t('did3')}</li>
          </ul>
        </div>
        <div>
          <h3>{t('notTitle')}</h3>
          <ul className={styles.not}>
            <li>{t('not1')}</li>
            <li>{t('not2')}</li>
          </ul>
        </div>
      </div>
      {positions.length > 0 ? (
        <div className={styles.action}>
          <span>
            {t('open', { count: positions.length, value: formatUsdValue(vm.exposure) })}{' '}
            {t('stepBand', { band: (vm.bandBps / 100).toFixed(1) })}
          </span>
          <Confirm
            title={t('closeConfirm.title')}
            points={t.raw('closeConfirm.points') as string[]}
            confirmLabel={t('closeStep')}
            cancelLabel={t('closeConfirm.cancel')}
            tone="danger"
            onConfirm={vm.closeRest}
            trigger={(open) => (
              <Button
                theme="danger"
                loading={vm.pending}
                disabled={vm.nextStepIn > 0 || !vm.canClose}
                onClick={open}
              >
                {vm.nextStepIn > 0 ? t('nextStepIn', { secs: vm.nextStepIn }) : t('closeStep')}
              </Button>
            )}
          />
        </div>
      ) : (
        <div className={styles.action}>
          <span>
            {vm.phase === 'distributed'
              ? t('distributed', { holders, price: perShare })
              : vm.phase === 'distributing'
                ? t('distributing', { paid: paidHolders, holders, price: perShare })
                : t('readyToDistribute', { holders })}
          </span>
          {/* Never disabled: USDC that Hyperliquid frees later is only asked for, and paid, by another call. */}
          <Button
            theme="primary"
            loading={vm.pending}
            onClick={vm.distribute}
          >
            {t('distribute')}
          </Button>
        </div>
      )}
      {orders.length > 0 ? (
        <div className={styles.action}>
          <span>{t('orders', { count: orders.length })}</span>
          <Button
            theme="secondary"
            loading={vm.pending}
            disabled={!vm.marketsKnown}
            onClick={vm.cancelAll}
          >
            {t('cancelAll')}
          </Button>
        </div>
      ) : null}
      {vm.fundsComing ? <p className={styles.note}>{t('fundsComing')}</p> : null}
      {vm.missing.length > 0 ? <p className={styles.error}>{t('noMarket', { coins: vm.missing.join(', ') })}</p> : null}
      {vm.error ? <p className={styles.error}>{vm.error}</p> : null}
    </section>
  );
};

export default EmergencyPanel;
