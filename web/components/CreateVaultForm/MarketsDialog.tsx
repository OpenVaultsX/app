'use client';

import React, { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';

import { TradingMode } from '@/lib/types/vault';
import Button from '@/ui/Button/Button';

import MarketPicker from './MarketPicker';
import type { Picking } from './Settings';
import { planTransactions } from '@/lib/create/draftPlan';

import { planOf } from '@/lib/create/confirmations';
import styles from './MarketPicker.module.scss';

type Props = Omit<Picking, 'setOpen'> & {
  selected: readonly number[];
  onChange: (next: number[]) => void;
  onClose: () => void;
};

/** The leader's own market list, ticked in an exchange's table over the form. */
const MarketsDialog: React.FC<Props> = ({ open, onClose, selected, onChange, ...picker }) => {
  const t = useTranslations('CreateVault.markets');
  const dialog = useRef<HTMLDialogElement>(null);
  // Past what the creation holds, the list is set up in more transactions (said, not capped).
  const plan = open ? planOf({ mode: TradingMode.Strict, markets: [...selected] }) : null;
  const split = plan?.batches.length ? planTransactions(plan) : 0;

  useEffect(() => {
    const el = dialog.current;
    if (open && !el?.open) el?.showModal();
    else if (!open && el?.open) el.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby="create-markets-title"
      // Escape and Done alike.
      onClose={onClose}
      onClick={(event) => {
        // A click on the backdrop lands on the dialog element itself.
        if (event.target === dialog.current) dialog.current.close();
      }}
    >
      {open ? (
        <div className={styles.panel}>
          <header className={styles.dialogHead}>
            <h2 id="create-markets-title">{t('dialog')}</h2>
            <button
              type="button"
              aria-label={t('close')}
              onClick={() => dialog.current?.close()}
            >
              ×
            </button>
          </header>
          <MarketPicker
            {...picker}
            selected={selected}
            onChange={onChange}
          />
          <footer className={styles.dialogFoot}>
            <span>
              {t('count', { count: selected.length })} {split ? t('countSplit', { count: split }) : null}
            </span>
            <Button onClick={() => dialog.current?.close()}>{t('done')}</Button>
          </footer>
        </div>
      ) : null}
    </dialog>
  );
};

export default MarketsDialog;
