'use client';

import React, { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';

import type { CountedOrder } from '@/lib/hooks/useReleaseRestingOrders';
import { RELEASE_BLOCKS, RELEASE_SECONDS, type TrackedOrder } from '@/lib/vaults/restingOrders';
import Button from '@/ui/Button/Button';

import styles from './TradeTerminal.module.scss';

type Props = {
  orders: CountedOrder[];
  coinOf: (asset: number) => string;
  /** With the trading key the terminal sends the release itself; without it the leader presses Release. */
  keyActive: boolean;
  onRelease?: (order: TrackedOrder) => Promise<void>;
};

/**
 * Cancelled or filled resting orders the vault still counts against its exposure cap (and against pruning their
 * market) until a cancel past the release floors: when each frees, and the release itself.
 */
const CountedOrders: React.FC<Props> = ({ orders, coinOf, keyActive, onRelease }) => {
  const t = useTranslations('Terminal');
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<string | null>(null);
  const waiting = orders.filter((o) => !o.inBook || o.cancelSent);
  // The countdowns tick while any order waits.
  useEffect(() => {
    if (!waiting.length) return;
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, [waiting.length]);
  if (!waiting.length) return null;

  /** Seconds until the order frees; null while it is not known. */
  const secondsLeft = (o: CountedOrder) =>
    o.freesAt === null ? null : Math.max(0, Math.ceil((o.freesAt - now) / 1000));
  const release = async (o: CountedOrder) => {
    setBusy(o.cloid);
    try {
      await onRelease?.(o);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className={styles.counted}
      role="status"
    >
      <p className={styles.countedHead}>{t('counted.title')}</p>
      <ul>
        {waiting.map((o) => {
          const left = secondsLeft(o);
          return (
            <li key={o.cloid}>
              <span>{coinOf(o.asset)}</span>
              <span className={styles.muted}>
                {left === null
                  ? t('counted.checking')
                  : left > 0
                    ? t('counted.freesIn', { seconds: left })
                    : keyActive
                      ? t('counted.releasing')
                      : t('counted.ready')}
              </span>
              {!keyActive && left === 0 && onRelease ? (
                <Button
                  size="small"
                  theme="secondary"
                  loading={busy === o.cloid}
                  onClick={() => void release(o)}
                >
                  {t('counted.release')}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      <p className={styles.muted}>
        {t(keyActive ? 'counted.hintKey' : 'counted.hintWallet', { blocks: RELEASE_BLOCKS, seconds: RELEASE_SECONDS })}
      </p>
    </div>
  );
};

export default CountedOrders;
