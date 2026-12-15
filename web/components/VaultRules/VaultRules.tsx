'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import { useMarkets } from '@/lib/hooks/useMarkets';
import type { VaultDetails } from '@/lib/hooks/useVault';
import { TradingMode } from '@/lib/types/vault';
import { formatBps } from '@/lib/utils/format';
import { drawdownStopOff } from '@/lib/vaults/math';

import styles from './VaultRules.module.scss';

/** The vault's fixed terms: fees, the leader's stake, the stop and, in strict mode, what orders may do. */
const VaultRules: React.FC<{ details: VaultDetails }> = ({ details }) => {
  const t = useTranslations('VaultOverview');
  const markets = useMarkets();
  const strict = details.state.mode === TradingMode.Strict;
  const marketNames = details.markets.map(
    (asset) => markets.data?.find((market) => market.asset === asset)?.coin ?? `#${asset}`,
  );

  return (
    <div className={styles.rulesBlock}>
      <p className={styles.explain}>{strict ? t('strictExplain') : t('agentExplain')}</p>
      <dl className={styles.rules}>
        <div>
          <dt>{t('performanceFee')}</dt>
          <dd>{formatBps(details.performanceFeeBps)}</dd>
        </div>
        <div>
          <dt>{t('entryFee')}</dt>
          <dd>{formatBps(details.entryFeeBps)}</dd>
        </div>
        <div>
          <dt>{t('closeFee')}</dt>
          <dd>{formatBps(details.closeFeeBps)}</dd>
        </div>
        <div>
          <dt>{t('minLeaderShare')}</dt>
          <dd>{formatBps(details.minLeaderShareBps)}</dd>
        </div>
        <div>
          <dt>{t('maxDrawdown')}</dt>
          <dd>{drawdownStopOff(details.maxDrawdownBps) ? t('drawdownOff') : formatBps(details.maxDrawdownBps)}</dd>
        </div>
        <div>
          <dt>{t('closeSlippage')}</dt>
          <dd>{formatBps(details.closeSlippageBps)}</dd>
        </div>
        {strict ? (
          <>
            <div>
              <dt>{t('priceBand')}</dt>
              <dd>±{formatBps(details.priceBandBps)}</dd>
            </div>
            <div>
              <dt>{t('maxOrder')}</dt>
              <dd>{formatBps(details.maxOrderNotionalBps)}</dd>
            </div>
          </>
        ) : null}
        {strict ? (
          <div>
            <dt>{t('markets')}</dt>
            <dd>{marketNames.length ? marketNames.join(', ') : '—'}</dd>
          </div>
        ) : null}
      </dl>
    </div>
  );
};

export default VaultRules;
