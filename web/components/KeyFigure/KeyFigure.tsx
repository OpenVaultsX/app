import React from 'react';
import clsx from 'clsx';

import styles from './KeyFigure.module.scss';

type Props = {
  label: string;
  value: React.ReactNode;
  /** A line under the value. */
  sub?: React.ReactNode;
  /** Class for the value (up / down colour). */
  tone?: string;
  /** What the figure means or why it is missing, as a tooltip (the dotted label shows there is one). */
  hint?: string;
  /** A meter under the figure. */
  children?: React.ReactNode;
};

/** One figure of a key strip: label, value, an optional line and meter under it. */
const KeyFigure: React.FC<Props> = ({ label, value, sub, tone, hint, children }) => (
  <div title={hint}>
    <dt className={hint ? styles.hlp : undefined}>{label}</dt>
    <dd className={tone}>{value}</dd>
    {sub ? <dd className={styles.ks}>{sub}</dd> : null}
    {children}
  </div>
);

/** The strip of key figures under a page's header (the vault pages, Portfolio): a `<dl>` of KeyFigures in
 *  `columns`, a rule above and below. */
export const KeyStrip: React.FC<{ columns?: number; className?: string; children?: React.ReactNode }> = ({
  columns = 4,
  className,
  children,
}) => (
  <dl
    className={clsx(styles.strip, className)}
    style={{ '--cols': columns } as React.CSSProperties}
  >
    {children}
  </dl>
);

export default KeyFigure;
