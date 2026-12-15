'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import FollowersPanel from '@/components/FollowersPanel/FollowersPanel';
import VaultPerformance from '@/components/VaultPerformance/VaultPerformance';
import VaultBoard from '@/components/VaultBoard/VaultBoard';
import HeroFigures from '@/components/VaultHero/HeroFigures';
import VaultHero, { heroStyles } from '@/components/VaultHero/VaultHero';
import WrapperPanel from '@/components/WrapperPanel/WrapperPanel';
import { hyperliquidAppUrl } from '@/lib/config/network';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useHyperliquidVault } from '@/lib/hooks/useHyperliquidVault';
import { returnOver } from '@/lib/performance/metrics';
import { formatFraction, shortAddress } from '@/lib/utils/format';
import HyperliquidMark from '@/ui/HyperliquidMark/HyperliquidMark';

import view from '@/components/VaultView/VaultView.module.scss';
import styles from './HyperliquidVaultView.module.scss';

/** HLP: deposits stay locked for 4 days; leaders' vaults: 1 day (Hyperliquid's rules, not ours). */
const lockDaysOf = (relationship: string) => (relationship === 'parent' ? 4 : 1);

/** A native Hyperliquid vault, shown like ours, with the two ways to get into it. */
const HyperliquidVaultView: React.FC<{ vault: Address }> = ({ vault }) => {
  const t = useTranslations('HyperliquidVault');
  const tv = useTranslations('VaultView');
  const tf = useTranslations('HeroFigures');
  const { data, isLoading, error } = useHyperliquidVault(vault);
  const account = useCoreAccount(vault, true);

  if (isLoading) return <p className={view.note}>{tv('loading')}</p>;
  if (error || !data) return <p className={view.note}>{t('notFound')}</p>;

  const protocol = data.relationship.type === 'parent';
  const lockDays = lockDaysOf(data.relationship.type);
  const points = data.history;
  const tvl = points.at(-1)?.nav ?? 0;
  const month = returnOver(points, 30 * 86_400);

  return (
    <div className={view.view}>
      <VaultHero
        address={vault}
        monthReturn={month}
        name={data.name}
        action={{ href: `${hyperliquidAppUrl}/vaults/${vault}`, label: t('openOnHyperliquid'), external: true }}
        tags={
          <>
            <span className={heroStyles.pill}>
              <HyperliquidMark />
              {t('onHyperliquid')}
            </span>
            <span className={heroStyles.pill}>{protocol ? t('protocol') : t('leaderVault')}</span>
            {data.isClosed ? <span className={`${heroStyles.pill} ${heroStyles.danger}`}>{t('closed')}</span> : null}
          </>
        }
        meta={
          <span>
            {t('leader')}{' '}
            <a
              href={`${hyperliquidAppUrl}/explorer/address/${data.leader}`}
              target="_blank"
              rel="noreferrer"
            >
              {shortAddress(data.leader)}
            </a>
          </span>
        }
        figures={
          <HeroFigures
            fees={{ performance: data.leaderCommission }}
            value={tvl}
            valueNote={
              <>
                <span>
                  {tf('leaderShort')} <strong>{formatFraction(data.leaderFraction)}</strong>
                </span>
                <span>{tf('lockShort', { days: lockDays })}</span>
              </>
            }
            points={points}
            account={account.data}
            holders={data.followers.length}
          />
        }
      />

      <div className={view.columns}>
        <div className={view.main}>
          <VaultPerformance
            points={points}
            isLoading={false}
          />
          <VaultBoard
            vault={vault}
            live
            extra={[
              {
                value: 'depositors',
                label: tv('depositors'),
                count: data.followers.length,
                content: <FollowersPanel followers={data.followers} />,
              },
              {
                value: 'about',
                label: t('about'),
                content: (
                  <div className={styles.about}>
                    <p>{data.description || t('noDescription')}</p>
                    <p className={styles.muted}>{t('aboutRules', { days: lockDays })}</p>
                  </div>
                ),
              },
            ]}
          />
        </div>
        <aside className={view.side}>
          <WrapperPanel
            target={vault}
            lockDays={lockDays}
          />
        </aside>
      </div>
    </div>
  );
};

export default HyperliquidVaultView;
