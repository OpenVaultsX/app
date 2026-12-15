import React, { ComponentProps, ReactNode } from 'react';
import clsx from 'clsx';

import styles from './Card.module.scss';

type CardProps = Omit<ComponentProps<'section'>, 'title'> & {
  title?: ReactNode;
  actions?: ReactNode;
};

const Card: React.FC<CardProps> = ({ title, actions, className, children, ...rest }) => {
  const showHeader = title || actions;
  return (
    <section
      className={clsx(styles.card, className)}
      {...rest}
    >
      {showHeader ? (
        <header className={styles.header}>
          {title ? <h2 className={styles.title}>{title}</h2> : <span />}
          {actions}
        </header>
      ) : null}
      {children}
    </section>
  );
};

export default Card;
