'use client';

import React from 'react';
import clsx from 'clsx';

import type { BlockKey } from '@/lib/create/draft';
import { spotId } from '@/lib/create/pointTo';
import Card from '@/ui/Card/Card';

import styles from './Block.module.scss';

type Props = {
  at: BlockKey;
  title: string;
  /** On a phone the block is a row until it is opened: what it is and what it is set to. Without them it stays open. */
  row?: string;
  value?: string;
  /** The value is missing. */
  asks?: boolean;
  /** On a wide screen it folds too, as a card: what the card says under its title until it is opened. */
  closed?: React.ReactNode;
  open?: boolean;
  onOpen?: (open: boolean) => void;
  children: React.ReactNode;
};

/** One question of the create form. A wide screen shows it open under its title, or as a card to open (ui/Card
 *  `block`); a phone shows a row to open. */
const Block: React.FC<Props> = ({ at, title, row, value, asks, closed, open = false, onOpen, children }) => (
  <Card
    as="section"
    variant={closed ? 'block' : 'bare'}
    id={spotId(at)}
    className={clsx(styles.block, row && styles.rows, closed && styles.card, open && styles.open)}
    data-closed={closed && !open ? '' : undefined}
  >
    <h2>
      <span className={styles.title}>{title}</span>
      {row ? (
        <button
          type="button"
          className={styles.row}
          aria-expanded={open}
          onClick={() => onOpen?.(!open)}
        >
          <span>{row}</span>
          <span className={clsx(styles.value, asks && styles.asks)}>{value}</span>
          {closed ? <span className={styles.closed}>{closed}</span> : null}
          <span
            className={styles.chevron}
            aria-hidden="true"
          />
        </button>
      ) : null}
    </h2>
    <div className={styles.body}>{children}</div>
  </Card>
);

export default Block;
