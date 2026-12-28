import React from 'react';
import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';

import AppShell from '@/components/AppShell/AppShell';
import { constantGroups } from '@/lib/constants/catalog';
import styles from '@/components/HowItWorks/HowItWorks.module.scss';

type Params = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'Constants' });
  return { title: t('metaTitle'), description: t('lead') };
}

/** Every hardcoded value in one place: contract constants (from their sources) and the site's own. */
export default async function ConstantsPage({ params }: Params) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('Constants');

  return (
    <AppShell
      title={t('title')}
      prerendered
    >
      <main className={styles.page}>
        <h1>{t('title')}</h1>
        <p className={styles.lead}>{t('lead')}</p>
        {constantGroups().map((group) => (
          <section
            key={group.key}
            className={styles.section}
          >
            <h2>{t(`group.${group.key}`)}</h2>
            <p className={styles.sectionLead}>{group.source}</p>
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>{t('name')}</th>
                    <th>{t('value')}</th>
                    <th>{t('meaning')}</th>
                  </tr>
                </thead>
                <tbody>
                  {group.rows.map((row) => (
                    <tr key={row.name}>
                      <td>
                        <code>{row.name}</code>
                      </td>
                      <td>{row.value}</td>
                      <td>{row.meaning}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ))}
      </main>
    </AppShell>
  );
}
