import React, { ComponentProps, ReactNode, forwardRef } from 'react';
import clsx from 'clsx';

import styles from './Input.module.scss';

type InputProps = ComponentProps<'input'> & {
  label?: ReactNode;
  hint?: ReactNode;
  error?: string;
  suffix?: ReactNode;
};

const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, hint, error, suffix, id, className, ...rest },
  ref,
) {
  return (
    <label
      className={clsx(styles.field, className)}
      htmlFor={id}
    >
      {label ? <span className={styles.label}>{label}</span> : null}
      <span className={clsx(styles.control, error && styles.invalid)}>
        <input
          ref={ref}
          id={id}
          className={styles.input}
          aria-invalid={Boolean(error)}
          {...rest}
        />
        {suffix ? <span className={styles.suffix}>{suffix}</span> : null}
      </span>
      {error ? (
        <span className={styles.error}>{error}</span>
      ) : hint ? (
        <span className={styles.hint}>{hint}</span>
      ) : null}
    </label>
  );
});

export default Input;
