'use client';

import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import { parseEventLogs, type Address } from 'viem';

import { useReadContracts } from 'wagmi';

import { OpenVault } from '@/lib/contracts';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { useNow } from '@/lib/hooks/useNow';
import { useOpenMarkets } from '@/lib/hooks/useOpenMarkets';
import { useStopReason } from '@/lib/hooks/useStopReason';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { txFlow } from '@/lib/txStatus';
import { formatUsd, formatUsdValue } from '@/lib/utils/format';
import { DISTRIBUTE_BATCH, emergencyBandBps, EMERGENCY_STEP_S, MIN_ROUND_USDC } from '@/lib/vaults/math';
import { stopReasonKey } from '@/lib/vaults/stopReason';
import Button from '@/ui/Button/Button';
import Confirm from '@/ui/Confirm/Confirm';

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
  // The panel shows only on a stopped vault; why it stopped names the badge ("Stopped" until the chain answers).
  const reason = stopReasonKey(useStopReason(vault));
  const actions = useVaultActions(vault);
  const account = useCoreAccount(vault);
  const markets = useMarkets();
  const openMarkets = useOpenMarkets(vault);
  const now = useNow(1_000);
  const reads = useReadContracts({
    contracts: [
      { address: vault, abi: OpenVault.emergencyAt, functionName: 'emergencyAt' },
      { address: vault, abi: OpenVault.lastEmergencyCloseAt, functionName: 'lastEmergencyCloseAt' },
      { address: vault, abi: OpenVault.paidPerShare, functionName: 'paidPerShare' },
      { address: vault, abi: OpenVault.distributeCursor, functionName: 'distributeCursor' },
      { address: vault, abi: OpenVault.holderCount, functionName: 'holderCount' },
      { address: vault, abi: OpenVault.idleAssets, functionName: 'idleAssets' },
    ],
    query: { refetchInterval: 5_000 },
  });
  const stoppedAt = Number(reads.data?.[0]?.result ?? 0n);
  const lastStep = Number(reads.data?.[1]?.result ?? 0n);
  const paidPerShare = reads.data?.[2]?.result ?? 0n;
  const paidHolders = Number(reads.data?.[3]?.result ?? 0n);
  const holders = Number(reads.data?.[4]?.result ?? 0n);
  const idle = reads.data?.[5]?.result ?? 0n;
  const nextStepIn = lastStep === 0 ? 0 : Math.max(0, lastStep + EMERGENCY_STEP_S - now);
  const bandBps = emergencyBandBps(now - stoppedAt);
  const positions = account.data?.positions ?? [];
  const orders = account.data?.openOrders ?? [];
  const exposure = positions.reduce((sum, p) => sum + p.positionValue, 0);
  // A round has gone through every holder, and less than a new round's minimum (10 USDC) has arrived since.
  const distributed = paidPerShare > 0n && paidHolders >= holders && idle < MIN_ROUND_USDC;
  const perShare = formatUsd(paidPerShare / 10n ** 12n);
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

  // A call that only asked Hyperliquid for USDC pays nobody: the USDC lands a block later, for the next call.
  const [fundsComing, setFundsComing] = useState(false);
  const distribute = async () => {
    txFlow.start(1);
    setFundsComing(false);
    const receipt = await actions.distribute(DISTRIBUTE_BATCH);
    if (!receipt) return;
    const events = parseEventLogs({
      abi: [...OpenVault.Distributed, ...OpenVault.DistributionRound, ...OpenVault.CoreFundsRequested],
      logs: receipt.logs,
      eventName: ['Distributed', 'DistributionRound', 'CoreFundsRequested'],
    });
    const paid = events.some((e) => e.eventName !== 'CoreFundsRequested');
    const asked = events.some((e) => e.eventName === 'CoreFundsRequested' && e.args.usd > 0n);
    setFundsComing(!paid && asked);
  };

  return (
    <section className={styles.panel}>
      <div className={styles.head}>
        <span className={styles.badge}>{reason ? tr(reason) : t('badge')}</span>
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
            {t('open', { count: positions.length, value: formatUsdValue(exposure) })}{' '}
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
              ? t('distributed', { holders, price: perShare })
              : paidPerShare > 0n && paidHolders < holders
                ? t('distributing', { paid: paidHolders, holders, price: perShare })
                : t('readyToDistribute', { holders })}
          </span>
          {/* Never disabled: USDC that Hyperliquid frees later is only asked for, and paid, by another call. */}
          <Button
            theme="primary"
            loading={actions.pending}
            onClick={() => void distribute()}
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
      {fundsComing ? <p className={styles.note}>{t('fundsComing')}</p> : null}
      {missing.length > 0 ? <p className={styles.error}>{t('noMarket', { coins: missing.join(', ') })}</p> : null}
      {actions.error ? <p className={styles.error}>{actions.error}</p> : null}
    </section>
  );
};

export default EmergencyPanel;
