import React from 'react';
import clsx from 'clsx';

import styles from './Tag.module.scss';

export type TagTone = 'neutral' | 'accent' | 'up' | 'warn' | 'down' | 'info' | 'danger';

type Props = {
  /** `neutral` for a plain label (Public), `accent` for a live state, `up` / `warn` / `down` for a graded one (risk,
   *  deposits off), `info` for "yours", `danger` solid for the worst grade. */
  tone?: TagTone;
  title?: string;
  className?: string;
  children?: React.ReactNode;
};

/** The one small tag of the app: mode, status, risk, side. Small caps in the mono face on a tinted chip. */
const Tag: React.FC<Props> = ({ tone = 'neutral', title, className, children }) => (
  <span
    className={clsx(styles.tag, styles[tone], className)}
    title={title}
  >
    {children}
  </span>
);

export default Tag;
