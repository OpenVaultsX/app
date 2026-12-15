'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';

import { isTermsDeclined } from '@/lib/hooks/useTermsAcceptance';

import styles from './LeverageDialog.module.scss';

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
  const dialog = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setValue(current), [current, coin]);

  const open = () => {
    setValue(current);
    setError(null);
    dialog.current?.showModal();
  };
  const clamp = (next: number) => Math.min(max, Math.max(1, Math.round(next) || 1));
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(value);
      dialog.current?.close();
    } catch (cause) {
      if (isTermsDeclined(cause)) return dialog.current?.close();
      setError(cause instanceof Error ? cause.message : t('failed'));
    } finally {
      setBusy(false);
    }
  };
  const fill = max > 1 ? ((value - 1) / (max - 1)) * 100 : 100;

  return (
    <>
      {trigger(open)}
      <dialog
        ref={dialog}
        className={styles.dialog}
        onClick={(event) => {
          if (event.target === dialog.current) dialog.current?.close();
        }}
      >
        <div className={styles.panel}>
          <button
            type="button"
            className={styles.close}
            aria-label={t('close')}
            onClick={() => dialog.current?.close()}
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
                  value={value}
                  aria-label={t('title')}
                  style={{ '--fill': `${fill}%` } as React.CSSProperties}
                  onChange={(event) => setValue(clamp(Number(event.target.value)))}
                />
                <label className={styles.box}>
                  <input
                    type="number"
                    min={1}
                    max={max}
                    value={value}
                    aria-label={t('value')}
                    onChange={(event) => setValue(clamp(Number(event.target.value)))}
                  />
                  <span>x</span>
                </label>
              </div>
              <button
                type="button"
                className={styles.confirm}
                disabled={busy || value === current}
                onClick={() => void confirm()}
              >
                {busy ? t('saving') : t('confirm')}
              </button>
              {error ? <p className={styles.error}>{error}</p> : null}
            </>
          )}
          <p className={styles.warning}>{t('warning')}</p>
        </div>
      </dialog>
    </>
  );
};

export default LeverageDialog;
