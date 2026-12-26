'use client';

import React, { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';

import styles from './Discover.module.scss';

/** A bottom sheet on phones: a modal <dialog>, so focus stays inside, Esc and the backdrop close it. */
const Sheet: React.FC<{ open: boolean; title: string; onClose: () => void; children: React.ReactNode }> = ({
  open,
  title,
  onClose,
  children,
}) => {
  const t = useTranslations('Discover');
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={styles.sheet}
      aria-label={title}
      onClose={onClose}
      onClick={(event) => event.target === ref.current && onClose()}
    >
      <div className={styles.sheetBody}>
        <header className={styles.sheetHead}>
          <h3>{title}</h3>
          <button
            type="button"
            className={styles.sheetClose}
            onClick={onClose}
          >
            {t('sheet.close')}
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
};

export default Sheet;
