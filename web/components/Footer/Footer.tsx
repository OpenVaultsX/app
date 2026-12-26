'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { isAppShellPath } from '@/components/AppShell/appPaths';
import IssuesText from '@/components/IssuesText/IssuesText';
import { Link, usePathname } from '@/i18n/routing';
import { LEGAL_CONTACT } from '@/lib/config/terms';
import shared from '@/styles/shared.module.scss';

import styles from './Footer.module.scss';

/** The legal links and the contact address, under every page but the landing page and the app (they have their own). */
const Footer: React.FC = () => {
  const t = useTranslations('Footer');
  const pathname = usePathname();
  // The app shell carries the legal links in its sidebar.
  if (pathname === '/' || isAppShellPath(pathname)) return null;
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
