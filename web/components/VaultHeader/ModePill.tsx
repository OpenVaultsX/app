'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import { useMarkets } from '@/lib/hooks/useMarkets';
import { isHip3Asset } from '@/lib/types/market';
import { TradingMode } from '@/lib/types/vault';
import type { VaultContract } from '@/lib/vaults/contract';
import { formatBps } from '@/lib/utils/format';

import styles from './ModePill.module.scss';

/**
 * The trading-mode pill on the vault's showcase. It opens what the mode means for this vault: in strict mode the markets
 * the leader may trade, the price band and the largest order; with an API key, what that key can do.
 */
const ModePill: React.FC<{ details: VaultContract }> = ({ details }) => {
  const t = useTranslations('VaultOverview');
  const markets = useMarkets();
  const strict = details.state.mode === TradingMode.Strict;
  const names = details.markets.map((asset) => markets.data?.find((m) => m.asset === asset)?.coin ?? `#${asset}`);
  const hip3 = details.markets.some(isHip3Asset);

  return (
    <details className={styles.mode}>
      <summary className={styles.pill}>
        {strict ? t('modePill.strict', { count: names.length }) : t('agent')}
        <span
          aria-hidden
          className={styles.chevron}
        >
          ▾
        </span>
      </summary>
      <div className={styles.popover}>
        <p className={styles.lead}>{strict ? t('strictExplain') : t('agentExplain')}</p>
        {strict ? (
          <>
            <p className={styles.label}>{t('modePill.markets')}</p>
            <ul className={styles.markets}>
              {names.map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
            {hip3 ? <p className={styles.lead}>{t('modePill.hip3')}</p> : null}
            <dl className={styles.limits}>
              <div>
                <dt>{t('priceBand')}</dt>
                <dd>{t('modePill.band', { band: formatBps(details.priceBandBps) })}</dd>
              </div>
              <div>
                <dt>{t('maxOrder')}</dt>
                <dd>{t('modePill.maxOrder', { share: formatBps(details.maxOrderNotionalBps) })}</dd>
              </div>
            </dl>
          </>
        ) : null}
      </div>
    </details>
  );
};

export default ModePill;
