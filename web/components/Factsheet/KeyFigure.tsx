import React from 'react';

import styles from './Factsheet.module.scss';

type Props = {
  label: string;
  value: React.ReactNode;
  /** A line under the value. */
  sub?: React.ReactNode;
  /** Class for the value (up / down colour). */
  tone?: string;
  /** A meter under the figure. */
  children?: React.ReactNode;
};

/** One figure of a factsheet's key strip (inside its `<dl>`): label, value, an optional line and meter under it. */
const KeyFigure: React.FC<Props> = ({ label, value, sub, tone, children }) => (
  <div>
    <dt>{label}</dt>
    <dd className={tone}>{value}</dd>
    {sub ? <dd className={styles.ks}>{sub}</dd> : null}
    {children}
  </div>
);

export default KeyFigure;
