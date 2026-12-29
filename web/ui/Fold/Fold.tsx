import React from 'react';
import clsx from 'clsx';

import styles from './Fold.module.scss';

type Props = {
  title: React.ReactNode;
  /** Where it stands, in a few words: read without opening it. */
  status?: React.ReactNode;
  /** The status asks for something. */
  warn?: boolean;
  open: boolean;
  onOpen: (open: boolean) => void;
  id?: string;
  children: React.ReactNode;
};

/** A card that folds: its title and where it stands stay in view, the rest opens under them. */
const Fold: React.FC<Props> = ({ title, status, warn, open, onOpen, id, children }) => (
  <details
    id={id}
    className={styles.fold}
    open={open}
    // The browser opens and closes it (a click, a key, a search on the page); a change made by `open` says nothing new.
    onToggle={(event) => {
      if (event.currentTarget.open !== open) onOpen(event.currentTarget.open);
    }}
  >
    <summary className={styles.summary}>
      <h2 className={styles.title}>{title}</h2>
      <span className={clsx(styles.status, warn && styles.warn)}>{status}</span>
      <span
        className={styles.chevron}
        aria-hidden="true"
      />
    </summary>
    <div className={styles.body}>{children}</div>
  </details>
);

export default Fold;
