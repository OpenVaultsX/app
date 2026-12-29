import React from 'react';
import clsx from 'clsx';

import styles from './EmptyState.module.scss';

type Props = {
  /** The one line that says what is not there ("No open positions"); the body under it says why or what to do. */
  title?: React.ReactNode;
  /** On a page rather than inside a panel: its own bordered card. */
  card?: boolean;
  className?: string;
  children?: React.ReactNode;
};

/** What a list or a chart shows when it has nothing to show yet: a short title and a line under it, centred. */
const EmptyState: React.FC<Props> = ({ title, card, className, children }) => (
  <div className={clsx(styles.empty, card && styles.card, className)}>
    {title !== undefined && title !== null ? <h3>{title}</h3> : null}
    {children}
  </div>
);

export default EmptyState;
