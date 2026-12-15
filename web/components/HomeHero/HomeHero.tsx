'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import { Link } from '@/i18n/routing';
import { useListedVaults } from '@/lib/hooks/useListedVaults';

import PlatformStats from './PlatformStats';
import styles from './HomeHero.module.scss';

/** The landing page: what a OpenVault is, the platform's figures, and the way into the app. */
const HomeHero: React.FC = () => {
  const t = useTranslations('HomeHero');
  const { ourListed, hyperliquid } = useListedVaults();

  return (
    <section className={styles.hero}>
      <div className={styles.pitch}>
        <h1 className={styles.title}>{t('title')}</h1>
        <p className={styles.lead}>{t('lead')}</p>
        <ul className={styles.points}>
          <li>{t('point1')}</li>
          <li>{t('point2')}</li>
          <li>{t('point3')}</li>
        </ul>
        <div className={styles.actions}>
          <Link
            href="/app"
            className={styles.primary}
          >
            {t('openApp')}
          </Link>
          <Link
            href="/create"
            className={styles.secondary}
          >
            {t('create')}
          </Link>
          <Link
            href="/how-it-works"
            className={styles.textLink}
          >
            {t('howItWorks')}
          </Link>
        </div>
        <PlatformStats
          ours={ourListed}
          hyperliquid={hyperliquid.data ?? null}
        />
      </div>
    </section>
  );
};

export default HomeHero;
