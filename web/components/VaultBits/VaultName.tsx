'use client';

import React from 'react';
import clsx from 'clsx';

import InkDot from '@/components/VaultArt/InkDot';
import { Link } from '@/i18n/routing';
import type { VaultStats } from '@/lib/vaults/stats';

import { LeaderMark } from './VaultBits';
import styles from './VaultBits.module.scss';

type Props = {
  /** The vault: its address seeds the ink and its month tints it; the leader's mark reads `leader` and `profile`. */
  vault: Pick<VaultStats, 'address' | 'name' | 'month'> & Partial<Pick<VaultStats, 'leader' | 'profile'>>;
  href: string;
  /** The whole cell is the link (a plain row). Otherwise only the name is, and its click stays off the row's own
   *  handler (a row that opens the vault itself). */
  cellLink?: boolean;
  /** The vault's ink (default), the leader's mark, or nothing for a vault the list has no record of. */
  mark?: 'vault' | 'leader' | 'none';
  /** On the name's line, after it: a tag. */
  beside?: React.ReactNode;
  /** Under the name: the leader, a mode tag. */
  sub?: React.ReactNode;
  className?: string;
};

/**
 * The vault cell of a list: the ink, the name in medium, and beside or under it what the list adds (the leader, the
 * mode tag). The Discover table, the trades, Portfolio, the leader's other vaults, Compare and the test cases draw it.
 */
const VaultName: React.FC<Props> = ({ vault, href, cellLink, mark = 'vault', beside, sub, className }) => {
  const ink =
    mark === 'none' ? null : mark === 'leader' && vault.leader ? (
      <LeaderMark vault={{ leader: vault.leader, profile: vault.profile }} />
    ) : (
      <InkDot
        seed={vault.address}
        monthReturn={vault.month}
      />
    );
  const text = (
    <span className={styles.vnText}>
      <span className={styles.vnLine}>
        {cellLink ? (
          <b>{vault.name}</b>
        ) : (
          <Link
            href={href}
            onClick={(event) => event.stopPropagation()}
          >
            <b>{vault.name}</b>
          </Link>
        )}
        {beside}
      </span>
      {sub ? <span className={styles.vnSub}>{sub}</span> : null}
    </span>
  );
  return cellLink ? (
    <Link
      href={href}
      className={clsx(styles.vn, className)}
    >
      {ink}
      {text}
    </Link>
  ) : (
    <div className={clsx(styles.vn, className)}>
      {ink}
      {text}
    </div>
  );
};

export default VaultName;
