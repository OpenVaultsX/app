'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import { useMarkets } from '@/lib/hooks/useMarkets';
import type { VaultDetails } from '@/lib/hooks/useVault';
import { TradingMode } from '@/lib/types/vault';
import { formatBps } from '@/lib/utils/format';

import heroStyles from '@/components/VaultHero/VaultHero.module.scss';
import styles from './ModePill.module.scss';

/**
 * The trading-mode pill on the vault's hero. It opens what the mode means for this vault: in strict mode the markets
 * the leader may trade, the price band and the largest order; with an API key, what that key can do.
 */
const ModePill: React.FC<{ details: VaultDetails }> = ({ details }) => {
  const t = useTranslations('VaultOverview');
  const markets = useMarkets();
  const strict = details.state.mode === TradingMode.Strict;
  const names = details.markets.map(
    (asset) => markets.data?.find((market) => market.asset === asset)?.coin ?? `#${asset}`,
  );

  return (
    <details className={styles.mode}>
      <summary className={heroStyles.pill}>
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
            {details.markets.some((asset) => asset >= 100_000) ? (
              <p className={styles.lead}>{t('modePill.hip3')}</p>
            ) : null}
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
