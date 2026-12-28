import React from 'react';
import clsx from 'clsx';

import { repoFileUrl } from '@/lib/config/network';
import { SOURCES, type SourceRef } from '@/lib/contracts/generated/sources';

import styles from './SourceLink.module.scss';

/** Bare names that several contracts share resolve to the one a reader most likely means. */
const OWNERS = ['OpenVault', 'VaultFactory', 'FeeRouter'];

type Props = {
  /** A contract, function, struct field or test name, bare or qualified ("VaultAccount.withdraw"). */
  symbol: string;
  /** The exact place, when the caller already knows it (generated reference). */
  at?: SourceRef;
  /** What to show; defaults to the bare name. */
  children?: React.ReactNode;
  className?: string;
};

/**
 * A name from the contracts, set as code. Hover or focus shows the file, line and signature; with a public repository
 * configured (NEXT_PUBLIC_CONTRACTS_REPO) it opens that line.
 */
const SourceLink: React.FC<Props> = ({ symbol, at, children, className }) => {
  const ref = at ?? SOURCES[symbol] ?? OWNERS.map((owner) => SOURCES[`${owner}.${symbol}`]).find(Boolean);
  const label = children ?? symbol.split('.').pop();
  if (!ref) return <code className={clsx(styles.code, className)}>{label}</code>;

  const body = (
    <>
      {label}
      <span
        className={styles.tip}
        role="tooltip"
      >
        <span className={styles.where}>
          {ref.file}:{ref.line}
        </span>
        <span className={styles.sig}>{ref.sig}</span>
      </span>
    </>
  );

  // Source paths are relative to contracts/ (scripts/sync-sources.mjs).
  const href = repoFileUrl(`contracts/${ref.file}`, ref.line);
  return href ? (
    <a
      className={clsx(styles.code, styles.link, className)}
      href={href}
      target="_blank"
      rel="noreferrer"
    >
      {body}
    </a>
  ) : (
    <span
      className={clsx(styles.code, styles.link, className)}
      tabIndex={0}
    >
      {body}
    </span>
  );
};

export default SourceLink;
