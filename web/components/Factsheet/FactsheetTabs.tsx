'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import TabBar from '@/ui/TabBar/TabBar';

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
      <TabBar
        value={tab}
        options={TABS.map((key) => ({ value: key, label: t(`tabs.${key}`) }))}
        onChange={onTab}
      />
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
