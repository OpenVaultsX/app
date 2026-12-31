'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import NoticeBar from '@/components/NoticeBar/NoticeBar';
import { useFactoryStatus } from '@/lib/hooks/useFactoryStatus';

import styles from './MaintenanceBar.module.scss';

/**
 * The maintenance notice under the top bar of every page (landing, app, docs, vault pages) while the current
 * factory's `creationPaused` is true: new vaults cannot be created, existing ones work as usual. Read from the
 * chain, refreshed every minute; nothing while the chain has not answered or the read failed.
 */
const MaintenanceBar: React.FC = () => {
  const t = useTranslations('App');
  const { creationPaused } = useFactoryStatus();
  if (!creationPaused) return null;
  return (
    <NoticeBar
      tone="warning"
      className={styles.bar}
    >
      {t('maintenance')}
    </NoticeBar>
  );
};

export default MaintenanceBar;
