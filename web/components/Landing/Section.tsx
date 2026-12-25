import React, { type ReactNode } from 'react';

import styles from './Landing.module.scss';

type Props = {
  id: string;
  /** Two-digit section number. */
  index: string;
  kicker: string;
  /** Where the panel's data comes from (a live vault, an example). */
  source?: ReactNode;
  title: string;
  body: ReactNode;
  fine?: ReactNode;
  /** The panel on the right. */
  children: ReactNode;
};

/** A numbered landing section: a short statement on the left, the product's own panel on the right. */
const Section: React.FC<Props> = ({ id, index, kicker, source, title, body, fine, children }) => (
  <section
    className={styles.section}
    id={id}
    aria-labelledby={`${id}-title`}
  >
    <div className={styles.split}>
      <div className={styles.statement}>
        <div className={styles.kicker}>
          <span>
            <b>{index}</b>
            {kicker}
          </span>
          {source ? <small>{source}</small> : null}
        </div>
        <h2 id={`${id}-title`}>{title}</h2>
        <p>{body}</p>
        {fine ? <p className={styles.fine}>{fine}</p> : null}
      </div>
      {children}
    </div>
  </section>
);

export default Section;
