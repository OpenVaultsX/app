import React from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';

import AppShell from '@/components/AppShell/AppShell';
import DocsArticle from '@/components/Docs/DocsArticle';
import DocsNav from '@/components/Docs/DocsNav';
import styles from '@/components/Docs/Docs.module.scss';
import { Link } from '@/i18n/routing';
import { allPages, findPage, headingsOf, readPage, readSummary } from '@/lib/docs/book';

type Params = { params: Promise<{ locale: string; slug?: string[] }> };

// Every page is known at build time from SUMMARY.md; anything else is a 404.
export const dynamicParams = false;

export function generateStaticParams() {
  return allPages().map((page) => ({ slug: page.slug }));
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug = [] } = await params;
  const found = findPage(slug);
  return { title: found ? `${found.page.title} — OpenVaults docs` : 'OpenVaults docs' };
}

export default async function DocsPage({ params }: Params) {
  const { locale, slug = [] } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('Docs');
  const tn = await getTranslations('App');
  const found = findPage(slug);
  if (!found) notFound();
  const { page, prev, next } = found;
  const markdown = readPage(page.file);
  const headings = headingsOf(markdown);
  const href = (p: { slug: string[] }) => `/docs/${p.slug.join('/')}`.replace(/\/$/, '');

  return (
    <AppShell
      title={tn('nav.docs')}
      prerendered
    >
      <div className={styles.layout}>
        <DocsNav
          sections={readSummary()}
          current={page.slug.join('/')}
          labels={{ nav: t('nav'), menu: t('menu') }}
        />
        <article className={styles.article}>
          <DocsArticle
            markdown={markdown}
            file={page.file}
          />
          <nav className={styles.pager}>
            {prev ? (
              <Link
                href={href(prev)}
                className={styles.prev}
              >
                <span>{t('previous')}</span>
                {prev.title}
              </Link>
            ) : (
              <span />
            )}
            {next ? (
              <Link
                href={href(next)}
                className={styles.next}
              >
                <span>{t('next')}</span>
                {next.title}
              </Link>
            ) : null}
          </nav>
        </article>
        {headings.length > 1 ? (
          <aside className={styles.onPage}>
            <p>{t('onThisPage')}</p>
            <ul>
              {headings.map((h) => (
                <li
                  key={h.id}
                  className={h.depth === 3 ? styles.sub : undefined}
                >
                  <a href={`#${h.id}`}>{h.text}</a>
                </li>
              ))}
            </ul>
          </aside>
        ) : (
          <span />
        )}
      </div>
    </AppShell>
  );
}
