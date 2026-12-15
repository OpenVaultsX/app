import React, { ReactNode } from 'react';
import clsx from 'clsx';

import styles from './Badge.module.scss';

type BadgeProps = {
  tone?: 'neutral' | 'accent' | 'info' | 'hyperliquid' | 'warning' | 'danger';
  children: ReactNode;
};

const Badge: React.FC<BadgeProps> = ({ tone = 'neutral', children }) => {
  return <span className={clsx(styles.badge, styles[tone])}>{children}</span>;
};

export default Badge;
