import React from 'react';
import clsx from 'clsx';

import styles from './NoticeBar.module.scss';

export type NoticeTone = 'accent' | 'warning';

type Props = {
  /** `accent` for a plain notice, `warning` when something is not answering. */
  tone?: NoticeTone;
  /** A link at the right end of the bar. */
  action?: { label: string; href: string };
  /** Set on `<a>`: the app's Link for a route inside the app. */
  linkAs?: React.ElementType;
  children: React.ReactNode;
  className?: string;
};

/**
 * One thin filled line under the app's top bar, the way Hyperliquid tells you whose sub-account you trade on: one
 * sentence, dark text on the accent (or warning) fill, a link at the end when there is somewhere to go. The shell
 * stacks at most three: the sync status first, the maintenance notice while vault creation is paused, then the
 * page's own notice.
 */
const NoticeBar: React.FC<Props> = ({ tone = 'accent', action, linkAs: LinkAs = 'a', children, className }) => (
  <div
    className={clsx(styles.bar, tone === 'warning' && styles.warning, className)}
    role="status"
  >
    <span className={styles.text}>{children}</span>
    {action ? (
      <LinkAs
        href={action.href}
        className={styles.action}
      >
        {action.label}
      </LinkAs>
    ) : null}
  </div>
);

export default NoticeBar;
