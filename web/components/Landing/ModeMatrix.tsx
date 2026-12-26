'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { EXPOSURE_MIN_X, EXPOSURE_NONE_X } from '@/lib/types/vault';

import { MAX_OPEN, MAX_PRICE_BAND_PCT } from './facts';
import styles from './Landing.module.scss';

type Cell = 'allowed' | 'rejected' | 'notEnforced' | 'impossible' | 'noList';

/** What each mode does with a leader's attempt: the contract's checks in a public vault, none in an API vault. */
const ROWS: { key: string; strict: Cell; agent: Cell }[] = [
  { key: 'listed', strict: 'allowed', agent: 'noList' },
  { key: 'unlisted', strict: 'rejected', agent: 'noList' },
  { key: 'open', strict: 'rejected', agent: 'notEnforced' },
  { key: 'band', strict: 'rejected', agent: 'notEnforced' },
  { key: 'exposure', strict: 'rejected', agent: 'notEnforced' },
  { key: 'order', strict: 'rejected', agent: 'notEnforced' },
  { key: 'spot', strict: 'rejected', agent: 'notEnforced' },
  { key: 'withdraw', strict: 'impossible', agent: 'impossible' },
];

const CELL_CLASS: Record<Cell, string> = {
  allowed: styles.cellOk,
  rejected: styles.cellNo,
  impossible: styles.cellNo,
  notEnforced: styles.cellTrust,
  noList: styles.cellTrust,
};

/** Section 02's panel: the can / cannot matrix of the two modes. */
const ModeMatrix: React.FC = () => {
  const t = useTranslations('Landing');
  const values = {
    max: MAX_OPEN,
    band: MAX_PRICE_BAND_PCT,
    min: EXPOSURE_MIN_X,
    none: EXPOSURE_NONE_X,
  };
  const cell = (value: Cell) => (
    <td className={CELL_CLASS[value]}>
      <i aria-hidden="true" />
      {t(`markets.cell.${value}`)}
    </td>
  );

  return (
    <div className={styles.panel}>
      <div className={clsx(styles.panelBody, styles.scroll)}>
        <table className={styles.matrix}>
          <thead>
            <tr>
              <th scope="col">{t('markets.tries')}</th>
              <th scope="col">{t('mode.strictLong')}</th>
              <th scope="col">{t('mode.agentLong')}</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map((row) => (
              <tr key={row.key}>
                <th scope="row">{t(`markets.rows.${row.key}`, values)}</th>
                {cell(row.strict)}
                {cell(row.agent)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className={styles.panelFoot}>{t('markets.note')}</div>
    </div>
  );
};

export default ModeMatrix;
