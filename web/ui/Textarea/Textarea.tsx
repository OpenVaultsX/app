import React, { ComponentProps, ReactNode, forwardRef } from 'react';
import clsx from 'clsx';

import inputStyles from '@/ui/Input/Input.module.scss';

import styles from './Textarea.module.scss';

type TextareaProps = ComponentProps<'textarea'> & {
  label?: ReactNode;
  hint?: ReactNode;
  error?: string;
};

/** Input's multi-line twin: same label, border, hint and error. */
const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { label, hint, error, id, className, ...rest },
  ref,
) {
  return (
    <label
      className={clsx(inputStyles.field, className)}
      htmlFor={id}
    >
      {label ? <span className={inputStyles.label}>{label}</span> : null}
      <span className={clsx(inputStyles.control, styles.control, error && inputStyles.invalid)}>
        <textarea
          ref={ref}
          id={id}
          className={styles.textarea}
          aria-invalid={Boolean(error)}
          {...rest}
        />
      </span>
      {error ? (
        <span className={inputStyles.error}>{error}</span>
      ) : hint ? (
        <span className={inputStyles.hint}>{hint}</span>
      ) : null}
    </label>
  );
});

export default Textarea;
