'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import Confirm from '@/ui/Confirm/Confirm';

import styles from './AdminPanel.module.scss';

type Props = {
  label: string;
  paused: boolean;
  /** Title and points of the dialog shown before pausing. */
  confirmTitle: string;
  confirmPoints: string[];
  canEdit: boolean;
  pending: boolean;
  onChange: (paused: boolean) => unknown;
};

/** An open/paused switch: resume is one click, pausing asks for confirmation first. */
const PauseSwitch: React.FC<Props> = ({ label, paused, confirmTitle, confirmPoints, canEdit, pending, onChange }) => {
  const t = useTranslations('Admin');
  return (
    <div className={styles.switch}>
      <span>{label}</span>
      <Badge tone={paused ? 'danger' : 'accent'}>{paused ? t('paused') : t('open')}</Badge>
      {paused ? (
        <Button
          size="small"
          disabled={!canEdit}
          loading={pending}
          onClick={() => onChange(false)}
        >
          {t('resume')}
        </Button>
      ) : (
        <Confirm
          title={confirmTitle}
          points={confirmPoints}
          confirmLabel={t('pause')}
          cancelLabel={t('confirm.cancel')}
          tone="danger"
          onConfirm={() => onChange(true)}
          trigger={(open) => (
            <Button
              size="small"
              theme="danger"
              disabled={!canEdit}
              loading={pending}
              onClick={open}
            >
              {t('pause')}
            </Button>
          )}
        />
      )}
    </div>
  );
};

export default PauseSwitch;
