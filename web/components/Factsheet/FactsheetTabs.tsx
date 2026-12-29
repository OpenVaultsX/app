'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import styles from './Factsheet.module.scss';
import Activity from './tabs/Activity';
import Depositors from './tabs/Depositors';
import Leader from './tabs/Leader';
import Positions from './tabs/Positions';
import { TABS, type Props } from './tabs/props';
import Terms from './tabs/Terms';

const FactsheetTabs: React.FC<Props> = (props) => {
  const t = useTranslations('Factsheet');
  const { tab, onTab } = props;
  return (
    <>
      <div
        className={styles.tabs}
        role="tablist"
      >
        {TABS.map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={clsx(tab === key && styles.on)}
            onClick={() => onTab(key)}
          >
            {t(`tabs.${key}`)}
          </button>
        ))}
      </div>
      <div
        className={styles.tpane}
        role="tabpanel"
      >
        {tab === 'positions' ? <Positions {...props} /> : null}
        {tab === 'activity' ? <Activity {...props} /> : null}
        {tab === 'depositors' ? <Depositors {...props} /> : null}
        {tab === 'terms' ? <Terms {...props} /> : null}
        {tab === 'leader' ? <Leader {...props} /> : null}
      </div>
    </>
  );
};

export default FactsheetTabs;

export type { FactsheetTab } from './tabs/props';
