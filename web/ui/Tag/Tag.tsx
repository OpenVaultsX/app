import React from 'react';
import clsx from 'clsx';

import styles from './Tag.module.scss';

export type TagTone = 'neutral' | 'accent' | 'up' | 'warn' | 'down' | 'info' | 'danger';

type Props = {
  /** `tag` (the default): small caps on a tinted chip, in a tone. `term`: a vault's term in a word or two, a hairline
   *  chip in the text's own face; `on` when the term is set, `onInk` when it stands on the vault's art. */
  variant?: 'tag' | 'term';
  /** `neutral` for a plain label (Public), `accent` for a live state, `up` / `warn` / `down` for a graded one (risk,
   *  deposits off), `info` for "yours", `danger` solid for the worst grade. */
  tone?: TagTone;
  on?: boolean;
  onInk?: boolean;
  title?: string;
  className?: string;
  children?: React.ReactNode;
};

/** The one small tag of the app: mode, status, risk, side; and, as `term`, a vault's terms. */
const Tag: React.FC<Props> = ({ variant = 'tag', tone = 'neutral', on, onInk, title, className, children }) => (
  <span
    className={clsx(
      variant === 'term' ? [styles.term, on && styles.on, onInk && styles.onInk] : [styles.tag, styles[tone]],
      className,
    )}
    title={title}
  >
    {children}
  </span>
);

export default Tag;
