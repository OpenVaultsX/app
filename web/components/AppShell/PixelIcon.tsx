import React from 'react';
import clsx from 'clsx';

import styles from './AppShell.module.scss';

/** 7×7 pixel glyphs of the navigation: dim cells stay visible, lit cells take the text colour (the accent when the
 *  item is the current page). */
const GLYPHS = {
  discover: ['.#####.', '#.....#', '#.###.#', '#.#.#.#', '#.###.#', '#.....#', '.#####.'],
  portfolio: ['.......', '######.', '#....##', '#...#.#', '#....##', '######.', '.......'],
  create: ['...#...', '...#...', '...#...', '#######', '...#...', '...#...', '...#...'],
  vaults: ['......#', '....#.#', '....#.#', '..#.#.#', '..#.#.#', '#.#.#.#', '#.#.#.#'],
  docs: ['#####..', '#...##.', '#....#.', '#.###.#', '#.....#', '#.###.#', '#######'],
  how: ['###....', '#.#....', '###.#..', '..#.#..', '..#####', '....#.#', '....###'],
  about: ['..###..', '.#...#.', '.....#.', '....#..', '...#...', '.......', '...#...'],
  // Two people side by side: a referral (one brought the other).
  referrals: ['.#...#.', '###.###', '.#...#.', '.......', '.#...#.', '###.###', '#.#.#.#'],
  // A branch: the main line with a fork that joins it again (the repository link).
  github: ['#...#..', '#...#..', '#...#..', '#..#...', '##.....', '#......', '#......'],
} as const;

export type PixelGlyph = keyof typeof GLYPHS;

const PixelIcon: React.FC<{ name: PixelGlyph; className?: string }> = ({ name, className }) => (
  <svg
    className={clsx(styles.pix, className)}
    viewBox="0 0 20.2 20.2"
    aria-hidden="true"
  >
    {GLYPHS[name].flatMap((row, y) =>
      [...row].map((cell, x) => (
        <rect
          key={`${x}-${y}`}
          x={x * 3}
          y={y * 3}
          width="2.2"
          height="2.2"
          rx="0.4"
          className={cell === '#' ? styles.lit : undefined}
        />
      )),
    )}
  </svg>
);

export default PixelIcon;
