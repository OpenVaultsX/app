'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import Spinner from '@/ui/Spinner/Spinner';

import styles from './TxToasts.module.scss';
import { useTxToasts } from './useTxToasts';

/** Corner status of the transactions in progress: which step, what it does, and what the wallet is waiting for. */
const TxToasts: React.FC = () => {
  const t = useTranslations('Tx');
  const vm = useTxToasts();

  return (
    <div
      ref={vm.root}
      popover="manual"
      className={styles.stack}
      aria-live="polite"
    >
      {vm.toasts.map((toast) => (
        <div
          key={toast.id}
          className={clsx(styles.toast, styles[toast.phase])}
          role="status"
        >
          {toast.phase === 'done' || toast.phase === 'error' ? (
            <span
              className={styles.icon}
              aria-hidden="true"
            />
          ) : (
            <Spinner className={styles.icon} />
          )}
          <div className={styles.body}>
            <div className={styles.top}>
              {toast.step && toast.of ? (
                <span className={styles.step}>{t('stepOf', { step: toast.step, of: toast.of })}</span>
              ) : null}
              <strong>{toast.title}</strong>
            </div>
            <span className={styles.phase}>
              {toast.phase === 'error' ? (toast.error === 'rejected' ? t('rejected') : toast.error) : t(toast.phase)}
            </span>
            {toast.note && toast.phase !== 'error' && toast.phase !== 'done' ? (
              <span className={styles.note}>{toast.note}</span>
            ) : null}
          </div>
          {toast.phase === 'error' || toast.phase === 'done' ? (
            <button
              type="button"
              className={styles.close}
              aria-label={t('dismiss')}
              onClick={() => vm.dismiss(toast.id)}
            >
              ×
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
};

export default TxToasts;
