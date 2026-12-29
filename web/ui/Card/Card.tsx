import React, { ComponentProps, ReactNode } from 'react';
import clsx from 'clsx';

import styles from './Card.module.scss';

/**
 * `plain`: the glass panel of the app's pages, with a title row. `bare`: no frame, for a card that frames itself in
 * some states only. `block`: a bordered surface, the create form's closed question (`data-closed` tints its border
 * under the pointer). `look`: a surface with a leader's accent as a rule along its top. `ink`: a vault's art under
 * its name and terms, darkened towards the bottom so the text reads.
 */
export type CardVariant = 'plain' | 'bare' | 'block' | 'look' | 'ink';

type CardProps = Omit<ComponentProps<'section'>, 'title' | 'ref'> & {
  variant?: CardVariant;
  as?: 'section' | 'div';
  title?: ReactNode;
  actions?: ReactNode;
  /** `ink`: what is painted under the content (a canvas filling the card). */
  art?: ReactNode;
  /** `look`: the accent of the top rule (lib/types/profile ACCENTS); the theme's accent when none. */
  accent?: string;
};

const Card: React.FC<CardProps> = ({
  variant = 'plain',
  as: Tag = 'section',
  title,
  actions,
  art,
  accent,
  className,
  children,
  ...rest
}) => {
  const showHeader = title || actions;
  return (
    <Tag
      className={clsx(styles.card, styles[variant], className)}
      data-accent={accent}
      {...rest}
    >
      {showHeader ? (
        <header className={styles.header}>
          {title ? <h2 className={styles.title}>{title}</h2> : <span />}
          {actions}
        </header>
      ) : null}
      {variant === 'ink' ? (
        <>
          {art}
          <div className={styles.inkInner}>{children}</div>
        </>
      ) : (
        children
      )}
    </Tag>
  );
};

export default Card;
