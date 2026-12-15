'use client';

import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { useReadContracts } from 'wagmi';

import { openVaultAbi } from '@/lib/contracts';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { useNow } from '@/lib/hooks/useNow';
import { useOpenMarkets } from '@/lib/hooks/useOpenMarkets';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { txFlow } from '@/lib/txStatus';
import { formatUsd } from '@/lib/utils/format';
import { DISTRIBUTE_BATCH, emergencyBandBps, EMERGENCY_STEP_S } from '@/lib/vaults/math';
import Button from '@/ui/Button/Button';
import Confirm from '@/ui/Confirm/Confirm';

import styles from './EmergencyPanel.module.scss';

/**
 * A stopped vault, explained: the stopping transaction cancelled the resting orders it was given and sent orders
 * closing every position. While some are still open anyone closes what is left (emergencyClose, at a price band the
 * contract sets); once nothing is open anyone runs the distribution, which pays every holder at one final price.
 */
const EmergencyPanel: React.FC<{ vault: Address }> = ({ vault }) => {
  const t = useTranslations('Emergency');
  const actions = useVaultActions(vault);
  const account = useCoreAccount(vault);
  const markets = useMarkets();
  const openMarkets = useOpenMarkets(vault);
  const now = useNow(1_000);
  const reads = useReadContracts({
    contracts: [
      { address: vault, abi: openVaultAbi, functionName: 'emergencyAt' },
      { address: vault, abi: openVaultAbi, functionName: 'lastEmergencyCloseAt' },
      { address: vault, abi: openVaultAbi, functionName: 'finalPrice' },
      { address: vault, abi: openVaultAbi, functionName: 'distributeCursor' },
      { address: vault, abi: openVaultAbi, functionName: 'holderCount' },
    ],
    query: { refetchInterval: 5_000 },
  });
  const stoppedAt = Number(reads.data?.[0]?.result ?? 0n);
  const lastStep = Number(reads.data?.[1]?.result ?? 0n);
  const finalPrice = reads.data?.[2]?.result ?? 0n;
  const paidHolders = Number(reads.data?.[3]?.result ?? 0n);
  const holders = Number(reads.data?.[4]?.result ?? 0n);
  const nextStepIn = lastStep === 0 ? 0 : Math.max(0, lastStep + EMERGENCY_STEP_S - now);
  const bandBps = emergencyBandBps(now - stoppedAt);
  const positions = account.data?.positions ?? [];
  const orders = account.data?.openOrders ?? [];
  const exposure = positions.reduce((sum, p) => sum + p.positionValue, 0);
  const distributed = finalPrice > 0n && paidHolders >= holders;
  // Coins the page could not match to a market, so it could not send their order: said instead of skipped.
  const [missing, setMissing] = useState<string[]>([]);

  const cancelAll = async () => {
    const found = orders.flatMap((order) => {
      const market = markets.data?.find((m) => m.coin === order.coin);
      return market ? [{ asset: market.asset, oid: order.oid }] : [];
    });
    setMissing([...new Set(orders.filter((o) => !markets.data?.some((m) => m.coin === o.coin)).map((o) => o.coin))]);
    txFlow.start(found.length);
    for (const { asset, oid } of found) {
      if (!(await actions.emergencyCancel(asset, BigInt(oid)))) break;
    }
  };

  const closeRest = () => {
    txFlow.start(1);
    void actions.emergencyClose(openMarkets);
  };

  const distribute = () => {
    txFlow.start(1);
    void actions.distribute(DISTRIBUTE_BATCH);
  };

  return (
    <section className={styles.panel}>
      <div className={styles.head}>
        <span className={styles.badge}>{t('badge')}</span>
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
            {t('open', { count: positions.length, value: formatUsd(BigInt(Math.round(exposure * 1e6))) })}{' '}
            {t('stepBand', { band: (bandBps / 100).toFixed(1) })}
          </span>
          <Confirm
            title={t('closeConfirm.title')}
            points={t.raw('closeConfirm.points') as string[]}
            confirmLabel={t('closeStep')}
            cancelLabel={t('closeConfirm.cancel')}
            tone="danger"
            onConfirm={closeRest}
            trigger={(open) => (
              <Button
                theme="danger"
                loading={actions.pending}
                disabled={nextStepIn > 0 || openMarkets.length === 0}
                onClick={open}
              >
                {nextStepIn > 0 ? t('nextStepIn', { secs: nextStepIn }) : t('closeStep')}
              </Button>
            )}
          />
        </div>
      ) : (
        <div className={styles.action}>
          <span>
            {distributed
              ? t('distributed', { holders })
              : finalPrice > 0n
                ? t('distributing', {
                    paid: paidHolders,
                    holders,
                    price: formatUsd(finalPrice / 10n ** 12n),
                  })
                : t('readyToDistribute', { holders })}
          </span>
          <Button
            theme="primary"
            loading={actions.pending}
            disabled={distributed}
            onClick={distribute}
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
            loading={actions.pending}
            disabled={!markets.data}
            onClick={cancelAll}
          >
            {t('cancelAll')}
          </Button>
        </div>
      ) : null}
      {missing.length > 0 ? <p className={styles.error}>{t('noMarket', { coins: missing.join(', ') })}</p> : null}
      {actions.error ? <p className={styles.error}>{actions.error}</p> : null}
    </section>
  );
};

export default EmergencyPanel;
