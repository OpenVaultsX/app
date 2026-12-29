'use client';

import React, { useId } from 'react';
import { useTranslations } from 'next-intl';

import { ACCENTS, METRICS } from '@/lib/types/profile';

import styles from './LookPickers.module.scss';

type Props = { value: number; onChange: (value: number) => void };

/** The showcase's accent colour: one of the contract's six, by index. */
export const AccentPicker: React.FC<Props> = ({ value, onChange }) => {
  const t = useTranslations('ShowcaseEditor');
  const name = useId();
  return (
    <fieldset className={styles.group}>
      <legend>{t('accent')}</legend>
      <div className={styles.swatches}>
        {ACCENTS.map((accent, index) => (
          <label
            key={accent}
            className={styles.swatch}
            data-accent={accent}
            title={t(`accentName.${accent}`)}
          >
            <input
              type="radio"
              name={name}
              checked={value === index}
              aria-label={t(`accentName.${accent}`)}
              onChange={() => onChange(index)}
            />
            <span aria-hidden="true" />
          </label>
        ))}
      </div>
    </fieldset>
  );
};

/** The figures the showcase shows large, as the contract's bit mask. */
export const FigurePicker: React.FC<Props> = ({ value, onChange }) => {
  const t = useTranslations('ShowcaseEditor');
  return (
    <fieldset className={styles.group}>
      <legend>{t('featured')}</legend>
      <div className={styles.figures}>
        {METRICS.map((key, bit) => (
          <label
            key={key}
            className={styles.figure}
          >
            <input
              type="checkbox"
              checked={((value >> bit) & 1) === 1}
              onChange={(event) => onChange(event.target.checked ? value | (1 << bit) : value & ~(1 << bit))}
            />
            {t(`metric.${key}`)}
          </label>
        ))}
      </div>
    </fieldset>
  );
};
