'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import Button from '@/ui/Button/Button';
import Confirm from '@/ui/Confirm/Confirm';

type Props = {
  /** Markets listed now, and how many of the chosen list would be left out. */
  listed: number;
  left: number;
  loading?: boolean;
  onStart: () => void;
};

/** "Start with what's listed now": the list is fixed for good, so it asks first what is left out. */
const StartNow: React.FC<Props> = ({ listed, left, loading, onStart }) => {
  const t = useTranslations('Draft');
  return (
    <Confirm
      title={t('startNow.title', { listed })}
      points={[t('startNow.fixed', { listed }), t('startNow.left', { left }), t('startNow.open')]}
      confirmLabel={t('startNow.confirm')}
      cancelLabel={t('startNow.cancel')}
      onConfirm={onStart}
      trigger={(open) => (
        <Button
          theme="secondary"
          loading={loading}
          onClick={open}
        >
          {t('startNow.button')}
        </Button>
      )}
    />
  );
};

export default StartNow;
