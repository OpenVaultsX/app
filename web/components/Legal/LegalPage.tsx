import React from 'react';
import { getTranslations } from 'next-intl/server';

import IssuesText from '@/components/IssuesText/IssuesText';
import { Link } from '@/i18n/routing';
import { TERMS_UPDATED, TERMS_VERSION } from '@/lib/config/terms';

import styles from './LegalPage.module.scss';

type Section = { title: string; body: string[]; list?: string[] };

/** /terms or /risks: numbered sections from messages.json under the date and version the wallet signs. */
const LegalPage = async ({ page }: { page: 'terms' | 'risks' }) => {
  const t = await getTranslations('Legal');
  const sections = t.raw(`${page}.sections`) as Section[];
  const other = page === 'terms' ? { href: '/risks', label: t('seeRisks') } : { href: '/terms', label: t('seeTerms') };

  return (
    <article className={styles.page}>
      <header className={styles.header}>
        <h1>{t(`${page}.title`)}</h1>
        <p className={styles.meta}>{t('updated', { date: TERMS_UPDATED, version: TERMS_VERSION })}</p>
        <p className={styles.lead}>{t(`${page}.lead`)}</p>
      </header>
      {sections.map((section) => (
        <section
          key={section.title}
          className={styles.section}
        >
          <h2>{section.title}</h2>
          {section.body.map((paragraph) => (
            <p key={paragraph}>
              <IssuesText text={paragraph} />
            </p>
          ))}
          {section.list ? (
            <ul>
              {section.list.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          ) : null}
        </section>
      ))}
      <p className={styles.other}>
        <Link href={other.href}>{other.label}</Link>
      </p>
    </article>
  );
};

export default LegalPage;
