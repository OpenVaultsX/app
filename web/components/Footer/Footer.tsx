import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import IssuesText from '@/components/IssuesText/IssuesText';
import { Link } from '@/i18n/routing';
import { LEGAL_CONTACT } from '@/lib/config/terms';
import shared from '@/styles/shared.module.scss';

import styles from './Footer.module.scss';

/** The legal links and the contact address, under every page. */
const Footer: React.FC = () => {
  const t = useTranslations('Footer');
  return (
    <footer className={styles.footer}>
      <div className={clsx(shared.container, styles.inner)}>
        <nav
          className={styles.links}
          aria-label={t('legal')}
        >
          <Link href="/terms">{t('terms')}</Link>
          <Link href="/risks">{t('risks')}</Link>
          <a href={`mailto:${LEGAL_CONTACT}`}>{LEGAL_CONTACT}</a>
        </nav>
        <p className={styles.note}>
          <IssuesText text={t.raw('note') as string} />
        </p>
      </div>
    </footer>
  );
};

export default Footer;
