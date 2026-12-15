import React from 'react';
import clsx from 'clsx';

import { Link } from '@/i18n/routing';
import type { BookSection } from '@/lib/docs/book';

import styles from './Docs.module.scss';

/** The book's table of contents, from SUMMARY.md. On phones it folds into a menu above the page. */
const DocsNav: React.FC<{ sections: BookSection[]; current: string; labels: { nav: string; menu: string } }> = ({
  sections,
  current,
  labels,
}) => {
  const list = (
    <div className={styles.sections}>
      {sections.map((section, i) => (
        <div key={section.title ?? i}>
          {section.title ? <p className={styles.sectionTitle}>{section.title}</p> : null}
          <ul>
            {section.pages.map((page) => {
              const slug = page.slug.join('/');
              return (
                <li
                  key={page.file}
                  style={{ paddingLeft: page.depth * 12 }}
                >
                  <Link
                    href={`/docs/${slug}`.replace(/\/$/, '')}
                    className={clsx(styles.navLink, slug === current && styles.current)}
                    aria-current={slug === current ? 'page' : undefined}
                  >
                    {page.title}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );

  return (
    <nav
      className={styles.nav}
      aria-label={labels.nav}
    >
      <div className={styles.navWide}>{list}</div>
      <details className={styles.navNarrow}>
        <summary>{labels.menu}</summary>
        {list}
      </details>
    </nav>
  );
};

export default DocsNav;
