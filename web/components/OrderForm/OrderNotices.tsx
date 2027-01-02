'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import KeyHere from '@/components/KeyHere/KeyHere';
import { useQueueOwed } from '@/lib/hooks/useQueueOwed';
import type { VaultContract } from '@/lib/vaults/contract';
import { formatUsd, formatUsdValue } from '@/lib/utils/format';

import styles from './OrderForm.module.scss';

type Props = {
  vault: Address;
  status: { tone: 'ok' | 'error'; text: string } | null;
  details: VaultContract;
  isLeader: boolean;
  strict: boolean;
  /** A Hyperliquid exchange client is ready. */
  hasExchange: boolean;
  strictBlocked: boolean;
  tooLarge: boolean;
  /** Below Hyperliquid's minimum order value. */
  tooSmall: boolean;
  /** Reduce only is on with no position on the other side; the coin named in the notice. */
  nothingToReduce: string | null;
  /** Why the Pro types and TP/SL are not offered on this route; null when they are. */
  capabilityNote: string | null;
  strictMax: number | null;
  outOfBand: boolean;
  /** A vault transaction is in flight. */
  pending: boolean;
  onDeploy: () => void;
};

/** The last order's result, idle margin to move to HyperCore, and why orders may be blocked. */
const OrderNotices: React.FC<Props> = ({
  vault,
  status,
  details,
  isLeader,
  strict,
  hasExchange,
  strictBlocked,
  tooLarge,
  tooSmall,
  nothingToReduce,
  capabilityNote,
  strictMax,
  outOfBand,
  pending,
  onDeploy,
}) => {
  const t = useTranslations('OrderForm');
  // Public vaults only: an API vault's key trades on Hyperliquid directly, outside the contract's rule.
  const queueOwed = useQueueOwed(vault, strict && isLeader && !details.state.emergency);

  return (
    <>
      {status ? <p className={status.tone === 'ok' ? styles.ok : styles.error}>{status.text}</p> : null}
      {isLeader && !details.state.emergency && details.state.idleAssets > 0n ? (
        <div className={styles.fund}>
          <span>{t('idleMargin', { amount: formatUsd(details.state.idleAssets) })}</span>
          <button
            type="button"
            className={styles.fundButton}
            disabled={pending}
            onClick={onDeploy}
          >
            {pending ? t('sending') : t('moveToCore', { amount: formatUsd(details.state.idleAssets) })}
          </button>
        </div>
      ) : null}
      {details.state.emergency ? <p className={styles.warning}>{t('emergencyBlocked')}</p> : null}
      {!isLeader ? <p className={styles.note}>{t('leaderOnly')}</p> : null}
      {isLeader && !strict && !hasExchange && !details.state.emergency ? (
        <KeyHere
          vault={vault}
          agent={details.state.agent}
        />
      ) : null}
      {strict ? <p className={styles.note}>{t('strictNote')}</p> : null}
      {queueOwed ? <p className={styles.warning}>{t('queueOwed')}</p> : null}
      {strictBlocked ? <p className={styles.warning}>{t('notAllowed')}</p> : null}
      {tooLarge && strictMax !== null ? (
        <p className={styles.warning}>
          {t('tooLarge', { max: formatUsdValue(strictMax), pct: details.maxOrderNotionalBps / 100 })}
        </p>
      ) : null}
      {outOfBand ? <p className={styles.warning}>{t('outOfBand', { pct: details.priceBandBps / 100 })}</p> : null}
      {tooSmall ? <p className={styles.warning}>{t('tooSmall')}</p> : null}
      {nothingToReduce ? <p className={styles.warning}>{t('nothingToReduce', { coin: nothingToReduce })}</p> : null}
      {capabilityNote && isLeader ? <p className={styles.note}>{capabilityNote}</p> : null}
      {strict && strictMax !== null && !tooLarge ? (
        <p className={styles.note}>
          {t('strictLimits', { max: formatUsdValue(strictMax), band: details.priceBandBps / 100 })}
        </p>
      ) : null}
    </>
  );
};

export default OrderNotices;
