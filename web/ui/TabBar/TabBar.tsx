import React from 'react';
import clsx from 'clsx';

import styles from './TabBar.module.scss';

type Option<T extends string> = { value: T; label: React.ReactNode };

type Props<T extends string> = {
  value: T;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
  /** What the strip switches, for assistive technology. */
  label?: string;
  /** `dense` inside the terminal's panels and pickers. */
  size?: 'regular' | 'dense';
  /** The tabs share the width (two sides of a ticket, book / trades). */
  fill?: boolean;
  className?: string;
};

/** The underline tab strip that switches between sections of a page or a panel (the vault page's tabs, the terminal's
 *  account, the ticket's sides). For a setting with a few exclusive values, `ui/Tabs` (segmented) is the control. */
function TabBar<T extends string>({ value, options, onChange, label, size = 'regular', fill, className }: Props<T>) {
  return (
    <div
      className={clsx(styles.bar, styles[size], fill && styles.fill, className)}
      role="tablist"
      aria-label={label}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          aria-selected={option.value === value}
          className={clsx(styles.tab, option.value === value && styles.on)}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export default TabBar;
