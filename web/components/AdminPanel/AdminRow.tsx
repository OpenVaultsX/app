'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import Button from '@/ui/Button/Button';

import styles from './AdminPanel.module.scss';
import { useAdminRow } from './useAdminRow';

type Props = {
  label: string;
  hint?: string;
  /** What is set on-chain now, already formatted. */
  current: string;
  /** Owner-only editor; omitted for read-only rows. */
  edit?: {
    placeholder: string;
    /** Turns the typed text into the call; returns null if the input is invalid. */
    save: (input: string) => Promise<unknown> | null;
  };
  canEdit: boolean;
  pending: boolean;
};

/** One platform setting: its name and meaning, the value on-chain and, for the owner, a field to change it. */
const AdminRow: React.FC<Props> = ({ label, hint, current, edit, canEdit, pending }) => {
  const t = useTranslations('Admin');
  const vm = useAdminRow(edit);

  return (
    <div className={styles.row}>
      <div className={styles.what}>
        <span className={styles.label}>{label}</span>
        {hint ? <span className={styles.hint}>{hint}</span> : null}
      </div>
      <span className={styles.current}>{current}</span>
      {edit ? (
        <div className={styles.edit}>
          <input
            className={styles.input}
            value={vm.value}
            placeholder={edit.placeholder}
            disabled={!canEdit}
            aria-label={label}
            aria-invalid={vm.invalid}
            onChange={(event) => vm.change(event.target.value)}
          />
          <Button
            size="small"
            theme="secondary"
            disabled={!canEdit || !vm.value}
            loading={pending}
            onClick={vm.save}
          >
            {t('save')}
          </Button>
          {vm.invalid ? (
            <span className={styles.invalidHint}>{t('invalidInput', { example: edit.placeholder })}</span>
          ) : null}
        </div>
      ) : (
        <span />
      )}
    </div>
  );
};

export default AdminRow;
