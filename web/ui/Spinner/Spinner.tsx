import React from 'react';
import clsx from 'clsx';

import styles from './Spinner.module.scss';

/** The one turning ring on the site: something is in flight (a transaction, a step being waited on). */
const Spinner: React.FC<{ className?: string }> = ({ className }) => (
  <span
    className={clsx(styles.spinner, className)}
    aria-hidden="true"
  />
);

export default Spinner;
