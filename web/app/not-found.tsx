import React from 'react';

import styles from './not-found.module.scss';

/**
 * Requests that miss every page (stray assets such as /sw.js, mistyped paths) never reach app/[locale]/layout.tsx,
 * which owns <html> and <body>; the root layout passes children through, so this page renders them itself.
 */
export default function RootNotFound() {
  return (
    <html lang="en">
      <body>
        <main className={styles.page}>
          <h1 className={styles.title}>404</h1>
          <p className={styles.text}>This page does not exist.</p>
          <a
            className={styles.link}
            href={`${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}/en`}
          >
            Go to vaults
          </a>
        </main>
      </body>
    </html>
  );
}
