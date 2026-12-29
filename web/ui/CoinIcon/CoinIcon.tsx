'use client';

import React, { useState } from 'react';
import clsx from 'clsx';

import { coinIconUrl, isBlackIcon, tickerOf } from '@/lib/hyperliquid/coinIcon';

import styles from './CoinIcon.module.scss';

/**
 * A market's picture from Hyperliquid, next to its name; the ticker's first letter when there is none. `names` are the
 * ones it may be kept under, tried in order (lib/hyperliquid/coinIcon.ts).
 */
const CoinIcon: React.FC<{ names: readonly string[]; className?: string }> = ({ names, className }) => {
  const [missing, setMissing] = useState(0);
  const name = names[missing];

  if (!name) {
    return (
      <span
        className={clsx(styles.icon, styles.letter, className)}
        aria-hidden="true"
      >
        {tickerOf(names[0] ?? '').charAt(0)}
      </span>
    );
  }
  return (
    <img
      key={name}
      className={clsx(styles.icon, isBlackIcon(name) && styles.black, className)}
      src={coinIconUrl(name)}
      alt=""
      width={20}
      height={20}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setMissing((count) => count + 1)}
    />
  );
};

export default CoinIcon;
