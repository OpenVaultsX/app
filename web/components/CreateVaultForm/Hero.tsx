'use client';

import React from 'react';
import clsx from 'clsx';

import Card from '@/ui/Card/Card';
import Tag from '@/ui/Tag/Tag';

import InkPanel from './InkPanel';
import styles from './Hero.module.scss';

type Props = {
  /** The address the vault will have; its ink. */
  seed: string | undefined;
  /** How much of the ink is there, 0 to 1; all of it by default. */
  grown?: number;
  size?: 'small' | 'tall';
  /** The vault's terms in a word or two each. */
  chips: string[];
  /** The name: a field on the settings, plain text after them. */
  children: React.ReactNode;
};

/** The vault as it will look: its ink (ui/Card `ink`), its name on it and its terms under the name. */
const Hero: React.FC<Props> = ({ seed, grown, size, chips, children }) => (
  <Card
    variant="ink"
    as="div"
    className={clsx(size && styles[size])}
    art={
      <InkPanel
        seed={seed}
        grown={grown}
      />
    }
  >
    {children}
    <ul className={styles.chips}>
      {chips.map((chip) => (
        <li key={chip}>
          <Tag
            variant="term"
            onInk
          >
            {chip}
          </Tag>
        </li>
      ))}
    </ul>
  </Card>
);

export default Hero;
