import React from 'react';
import clsx from 'clsx';
import { getTranslations } from 'next-intl/server';

import CheckIcon from '@/ui/CheckIcon/CheckIcon';
import SourceLink from '@/ui/SourceLink/SourceLink';

import Reveal from './Reveal';
import styles from './ModeCompare.module.scss';

const ROWS = ['speed', 'checks', 'markets', 'leverage', 'drain', 'suits'] as const;

/** A link between two boxes of a lane: a line that grows down, a spark running along it, and its label. */
const Wire: React.FC<{ label: string; step: number; code?: boolean }> = ({ label, step, code }) => (
  <div
    className={styles.wire}
    style={{ '--step': step } as React.CSSProperties}
  >
    <span
      className={styles.track}
      aria-hidden="true"
    >
      <i />
    </span>
    <span className={clsx(styles.wireLabel, code && styles.code)}>
      {code ? <SourceLink symbol={label.split('(')[0]}>{label}</SourceLink> : label}
    </span>
  </div>
);

/** An API vault next to a public vault: the path an order takes in each, then one attack, then the trade-offs. */
const ModeCompare: React.FC = async () => {
  const t = await getTranslations('HowItWorks');

  return (
    <Reveal className={styles.compare}>
      <div className={styles.lanes}>
        <div className={clsx(styles.lane, styles.api)}>
          <header>
            <h3>{t('modes.api.name')}</h3>
            <span className={styles.tag}>{t('modes.api.tag')}</span>
          </header>
          <div
            className={clsx(styles.box, styles.actor)}
            style={{ '--step': 0 } as React.CSSProperties}
          >
            {t('modes.api.leader')}
          </div>
          <Wire
            label={t('modes.api.sign')}
            step={1}
          />
          <div
            className={styles.box}
            style={{ '--step': 2 } as React.CSSProperties}
          >
            <strong>{t('modes.api.key')}</strong>
            <span>{t('modes.api.keyNote')}</span>
          </div>
          <Wire
            label={t('modes.api.direct')}
            step={3}
          />
          <div
            className={clsx(styles.box, styles.core)}
            style={{ '--step': 4 } as React.CSSProperties}
          >
            <strong>{t('modes.api.core')}</strong>
            <span>{t('modes.api.coreNote')}</span>
          </div>
          <p
            className={styles.bypass}
            style={{ '--step': 5 } as React.CSSProperties}
          >
            {t('modes.api.bypass')}
          </p>
        </div>

        <div className={clsx(styles.lane, styles.strict)}>
          <header>
            <h3>{t('modes.strict.name')}</h3>
            <span className={styles.tag}>{t('modes.strict.tag')}</span>
          </header>
          <div
            className={clsx(styles.box, styles.actor)}
            style={{ '--step': 0 } as React.CSSProperties}
          >
            {t('modes.strict.leader')}
          </div>
          <Wire
            label={t('modes.strict.call')}
            step={1}
            code
          />
          <div
            className={clsx(styles.box, styles.gate)}
            style={{ '--step': 2 } as React.CSSProperties}
          >
            <strong>{t('modes.strict.vault')}</strong>
            <ul>
              <li style={{ '--tick': 0 } as React.CSSProperties}>{t('modes.strict.check1')}</li>
              <li style={{ '--tick': 1 } as React.CSSProperties}>{t('modes.strict.check2')}</li>
              <li style={{ '--tick': 2 } as React.CSSProperties}>{t('modes.strict.check3')}</li>
            </ul>
          </div>
          <Wire
            label={t('modes.strict.writer')}
            step={3}
          />
          <div
            className={clsx(styles.box, styles.core)}
            style={{ '--step': 4 } as React.CSSProperties}
          >
            <strong>{t('modes.strict.core')}</strong>
            <span>{t('modes.strict.coreNote')}</span>
          </div>
        </div>
      </div>

      <div className={styles.attack}>
        <div className={styles.attackText}>
          <h3>{t('modes.attack.title')}</h3>
          <p>{t('modes.attack.body')}</p>
        </div>
        <div className={styles.outcomes}>
          <div className={clsx(styles.outcome, styles.bad)}>
            <span
              className={styles.mark}
              aria-hidden="true"
            >
              ✕
            </span>
            <div>
              <strong>{t('modes.api.name')}</strong>
              <p>{t('modes.attack.api')}</p>
            </div>
          </div>
          <div className={clsx(styles.outcome, styles.good)}>
            <span
              className={styles.mark}
              aria-hidden="true"
            >
              <CheckIcon size={8} />
            </span>
            <div>
              <strong>{t('modes.strict.name')}</strong>
              <p>{t('modes.attack.strict')}</p>
            </div>
          </div>
        </div>
      </div>

      <table className={styles.table}>
        <thead>
          <tr>
            <th />
            <th>{t('modes.api.name')}</th>
            <th>{t('modes.strict.name')}</th>
          </tr>
        </thead>
        <tbody>
          {ROWS.map((row) => (
            <tr key={row}>
              <th scope="row">{t(`modes.row.${row}`)}</th>
              <td>{t(`modes.apiCell.${row}`)}</td>
              <td>{t(`modes.strictCell.${row}`)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Reveal>
  );
};

export default ModeCompare;
