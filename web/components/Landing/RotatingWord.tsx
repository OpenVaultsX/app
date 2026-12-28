'use client';

import React, { useEffect, useState } from 'react';
import clsx from 'clsx';

import { prefersReducedMotion } from '@/lib/utils/motion';

import styles from './Landing.module.scss';

/** The first word holds FIRST_HOLD_MS, then every hold is GROWTH times longer, up to MAX_HOLD_MS: quick turns when
 *  the page opens, slowing down after. */
const FIRST_HOLD_MS = 1200;
const GROWTH = 1.3;
const MAX_HOLD_MS = 8000;

/**
 * The hero's emphasised word, cross-fading into the next word of `words` and back. All words sit in the same place
 * (a one-cell grid as wide as the longest), so nothing moves: the letters of the leaving word fade out one after
 * another while those of the arriving word fade in. The first word stays in the page for screen readers; the letters
 * are decorative. Still under reduced motion.
 */
const RotatingWord: React.FC<{ words: readonly string[] }> = ({ words }) => {
  const [shown, setShown] = useState(0);

  useEffect(() => {
    if (words.length < 2 || prefersReducedMotion()) return;
    let hold = FIRST_HOLD_MS;
    let timer = 0;
    const turn = () => {
      setShown((now) => (now + 1) % words.length);
      hold = Math.min(MAX_HOLD_MS, hold * GROWTH);
      timer = window.setTimeout(turn, hold);
    };
    timer = window.setTimeout(turn, hold);
    return () => window.clearTimeout(timer);
  }, [words.length]);

  return (
    <em className={styles.dots}>
      <span className={styles.sr}>{words[0]}</span>
      {words.map((word, w) => (
        <span
          key={word}
          className={clsx(styles.word, w === shown && styles.wordOn)}
          aria-hidden="true"
        >
          {[...word].map((letter, i) => (
            <span
              key={i}
              className={styles.slot}
              style={{ '--i': i } as React.CSSProperties}
            >
              <span
                className={styles.letter}
                data-letter={letter}
              >
                {letter}
              </span>
            </span>
          ))}
        </span>
      ))}
    </em>
  );
};

export default RotatingWord;
