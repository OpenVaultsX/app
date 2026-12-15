'use client';

import React, { ReactNode, useEffect, useId, useRef, useState } from 'react';

import styles from './InfoTip.module.scss';

/** A "?" that opens a short explanation on click or keyboard; closes on Escape or a click outside. */
const InfoTip: React.FC<{ label: string; children: ReactNode }> = ({ label, children }) => {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !root.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  return (
    <span
      ref={root}
      className={styles.root}
    >
      <button
        type="button"
        className={styles.trigger}
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
      >
        ?
      </button>
      {open ? (
        <span
          id={id}
          role="tooltip"
          className={styles.bubble}
        >
          {children}
        </span>
      ) : null}
    </span>
  );
};

export default InfoTip;
