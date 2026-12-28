import React from 'react';
import { useTranslations } from 'next-intl';

import { contractsRepoUrl } from '@/lib/config/network';

import styles from './UnderConstruction.module.scss';

/** Shown instead of the whole site while `MAINTENANCE` is on (lib/config/constants.ts). */
const UnderConstruction: React.FC = () => {
  const t = useTranslations('UnderConstruction');
  return (
    <section className={styles.root}>
      <p className={styles.brand}>OpenVaults</p>
      <h1 className={styles.title}>{t('title')}</h1>
      <p className={styles.text}>{t('text')}</p>
      {contractsRepoUrl ? (
        <a
          className={styles.link}
          href={contractsRepoUrl}
          target="_blank"
          rel="noreferrer"
        >
          {t('repo')}
        </a>
      ) : null}
    </section>
  );
};

export default UnderConstruction;
