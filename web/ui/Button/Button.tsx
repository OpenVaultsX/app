import React, { ComponentProps } from 'react';
import clsx from 'clsx';

import Spinner from '@/ui/Spinner/Spinner';

import styles from './Button.module.scss';

type Look = {
  theme?: 'primary' | 'secondary' | 'danger' | 'buy' | 'sell';
  size?: 'small' | 'medium';
  fullwidth?: boolean;
  className?: string;
};

type ButtonProps = ComponentProps<'button'> &
  Look & {
    loading?: boolean;
  };

/** The button look for a link (`<a>` or next `<Link>`) that acts as a button. */
export const buttonClass = ({ theme = 'primary', size = 'medium', fullwidth, className }: Look = {}) =>
  clsx(styles.button, styles[theme], styles[size], fullwidth && styles.fullwidth, className);

const Button: React.FC<ButtonProps> = ({
  theme,
  size,
  className,
  type = 'button',
  children,
  fullwidth,
  loading,
  disabled,
  ...rest
}) => {
  return (
    <button
      type={type}
      className={buttonClass({ theme, size, fullwidth, className })}
      disabled={disabled || loading}
      aria-busy={loading}
      {...rest}
    >
      {loading ? <Spinner /> : null}
      {children}
    </button>
  );
};

export default Button;
