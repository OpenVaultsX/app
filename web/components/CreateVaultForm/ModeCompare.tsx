'use client';

import React, { useRef } from 'react';
import { useTranslations } from 'next-intl';

import { Link } from '@/i18n/routing';
import { TradingMode } from '@/lib/types/vault';

import styles from './ModeCompare.module.scss';

const MODES = [
  { mode: TradingMode.Strict, key: 'strict', pros: 3, cons: 3 },
  { mode: TradingMode.Agent, key: 'agent', pros: 3, cons: 2 },
] as const;

/** "What's the difference?" next to the trading-mode switch: both modes side by side, pick one from there. */
const ModeCompare: React.FC<{ current: TradingMode; onPick: (mode: TradingMode) => void }> = ({ current, onPick }) => {
  const t = useTranslations('CreateVault.compare');
  const dialog = useRef<HTMLDialogElement>(null);

  return (
    <>
      <button
        type="button"
        className={styles.open}
        onClick={() => dialog.current?.showModal()}
      >
        {t('open')}
      </button>
      <dialog
        ref={dialog}
        className={styles.dialog}
        aria-labelledby="mode-compare-title"
        onClick={(event) => {
          // A click on the backdrop (the dialog element itself, outside the panel) closes it.
          if (event.target === dialog.current) dialog.current?.close();
        }}
      >
        <div className={styles.panel}>
          <header className={styles.head}>
            <h2 id="mode-compare-title">{t('title')}</h2>
            <button
              type="button"
              className={styles.close}
              aria-label={t('close')}
              onClick={() => dialog.current?.close()}
            >
              ×
            </button>
          </header>
          <div className={styles.columns}>
            {MODES.map(({ mode, key, pros, cons }) => (
              <section
                key={key}
                className={styles.column}
                data-current={mode === current}
              >
                <h3>{t(`${key}.name`)}</h3>
                <p className={styles.tagline}>{t(`${key}.tagline`)}</p>
                <ul className={styles.list}>
                  {Array.from({ length: pros }, (_, i) => (
                    <li
                      key={`p${i}`}
                      className={styles.pro}
                    >
                      {t(`${key}.pro${i + 1}`)}
                    </li>
                  ))}
                  {Array.from({ length: cons }, (_, i) => (
                    <li
                      key={`c${i}`}
                      className={styles.con}
                    >
                      {t(`${key}.con${i + 1}`)}
                    </li>
                  ))}
                </ul>
                <p className={styles.fit}>{t(`${key}.fit`)}</p>
                <button
                  type="button"
                  className={styles.pick}
                  onClick={() => {
                    onPick(mode);
                    dialog.current?.close();
                  }}
                >
                  {mode === current ? t('chosen') : t('choose')}
                </button>
              </section>
            ))}
          </div>
          <Link
            href="/docs/leaders/trading-modes"
            className={styles.more}
          >
            {t('more')}
          </Link>
        </div>
      </dialog>
    </>
  );
};

export default ModeCompare;
