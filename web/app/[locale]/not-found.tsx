import React from 'react';
import { useTranslations } from 'next-intl';

import { Link } from '@/i18n/routing';

import styles from './not-found.module.scss';

/** Unknown pages, inside the site’s layout. */
export default function NotFound() {
  const t = useTranslations('NotFound');
  return (
    <section className={styles.page}>
      <h1 className={styles.title}>404</h1>
      <p className={styles.text}>{t('text')}</p>
      <Link
        className={styles.link}
        href="/"
      >
        {t('home')}
      </Link>
    </section>
  );
}
