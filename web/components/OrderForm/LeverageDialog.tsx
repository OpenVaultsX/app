'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import styles from './LeverageDialog.module.scss';
import { useLeverageDialog } from './useLeverageDialog';

type Props = {
  coin: string;
  current: number;
  max: number;
  /** Why the leverage cannot be changed here, or null when it can. */
  blocked: string | null;
  onConfirm: (leverage: number) => Promise<void>;
  trigger: (open: () => void) => React.ReactNode;
};

/** Hyperliquid's "Adjust leverage": a slider up to the market's maximum, the exact value, confirm. */
const LeverageDialog: React.FC<Props> = ({ coin, current, max, blocked, onConfirm, trigger }) => {
  const t = useTranslations('Leverage');
  const vm = useLeverageDialog({ coin, current, max, onConfirm });

  return (
    <>
      {trigger(vm.open)}
      <dialog
        ref={vm.dialog}
        className={styles.dialog}
        onClick={(event) => vm.backdropClick(event.target)}
      >
        <div className={styles.panel}>
          <button
            type="button"
            className={styles.close}
            aria-label={t('close')}
            onClick={vm.close}
          >
            ×
          </button>
          <h3>{t('title')}</h3>
          <p className={styles.lead}>{t('lead', { coin, max })}</p>
          {blocked ? (
            <p className={styles.blocked}>{blocked}</p>
          ) : (
            <>
              <div className={styles.row}>
                <input
                  type="range"
                  min={1}
                  max={max}
                  step={1}
                  value={vm.value}
                  aria-label={t('title')}
                  style={{ '--fill': `${vm.fill}%` } as React.CSSProperties}
                  onChange={(event) => vm.pick(Number(event.target.value))}
                />
                <label className={styles.box}>
                  <input
                    type="number"
                    min={1}
                    max={max}
                    value={vm.value}
                    aria-label={t('value')}
                    onChange={(event) => vm.pick(Number(event.target.value))}
                  />
                  <span>x</span>
                </label>
              </div>
              <button
                type="button"
                className={styles.confirm}
                disabled={!vm.canConfirm}
                onClick={vm.confirm}
              >
                {vm.busy ? t('saving') : t('confirm')}
              </button>
              {vm.error ? <p className={styles.error}>{vm.error}</p> : null}
            </>
          )}
          <p className={styles.warning}>{t('warning')}</p>
        </div>
      </dialog>
    </>
  );
};

export default LeverageDialog;
