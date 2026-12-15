import React from 'react';
import clsx from 'clsx';

import { haptic, useIndicator } from './useIndicator';
import styles from './Tabs.module.scss';

type TabsProps<T extends string> = {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  label: string;
  /** `segmented` switches a setting; `underline` switches between sections of a page. */
  variant?: 'segmented' | 'underline';
};

function Tabs<T extends string>({ value, options, onChange, label, variant = 'segmented' }: TabsProps<T>) {
  const { container, style } = useIndicator<HTMLDivElement>(value);

  return (
    <div
      ref={container}
      className={clsx(styles.tabs, styles[variant])}
      role="tablist"
      aria-label={label}
    >
      <span
        className={styles.indicator}
        style={style}
        aria-hidden="true"
      />
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          aria-selected={option.value === value}
          className={clsx(styles.tab, option.value === value && styles.active)}
          onClick={() => {
            if (option.value !== value) haptic();
            onChange(option.value);
          }}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export default Tabs;
