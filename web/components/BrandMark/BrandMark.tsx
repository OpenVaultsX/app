import React from 'react';
import clsx from 'clsx';

import { FULL_COLOUR_ICONS, TILE_ICONS, iconUrl } from '@/lib/config/brandIcons';

import styles from './BrandMark.module.scss';

/** A logo mark in the palette's accent: the PNG's alpha is the mask (its brightness for tile marks), the colour comes from the theme. A full-colour mark is shown as drawn. Decorative. */
const BrandMark: React.FC<{ id: string; className?: string }> = ({ id, className }) => (
  <span
    className={clsx(
      styles.mark,
      TILE_ICONS.includes(id) && styles.tile,
      FULL_COLOUR_ICONS.includes(id) && styles.full,
      className,
    )}
    style={{ '--mark': `url(${iconUrl(id)})` } as React.CSSProperties}
    aria-hidden="true"
  />
);

export default BrandMark;
