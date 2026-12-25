'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { Link } from '@/i18n/routing';
import type { VaultDetails } from '@/lib/hooks/useVault';
import { TradingMode } from '@/lib/types/vault';
import { formatBps, formatCompactUsd, formatFraction } from '@/lib/utils/format';
import { exposureCap } from '@/lib/vaults/discover';
import type { VaultStats } from '@/lib/vaults/stats';

import styles from './Factsheet.module.scss';

/** Four facts the contract enforces, under the ticket, each with where to read more. */
const Protect: React.FC<{ details: VaultDetails; stat: VaultStats | undefined; onTerms: () => void }> = ({
  details,
  stat,
  onTerms,
}) => {
  const t = useTranslations('Factsheet');
  const strict = details.state.mode === TradingMode.Strict;
  const cap = stat ? exposureCap(stat) : null;
  const rows: { k: string; v: string; href: string; warn?: boolean }[] = [
    { k: t('protect.to'), v: t('protect.toValue'), href: '/docs/security/guarantees' },
    {
      k: t('protect.fee'),
      v: t('protect.feeValue', { fee: formatBps(details.performanceFeeBps) }),
      href: '/docs/how-it-works/fees',
    },
    {
      k: t('protect.stake'),
      v:
        stat?.leaderStake !== null && stat?.leaderStake !== undefined
          ? t('protect.stakeValue', {
              pct: formatFraction(stat.leaderStake, 0),
              usd: formatCompactUsd(stat.leaderStakeUsd ?? 0),
            })
          : '—',
      href: '/docs/security/guarantees',
    },
    strict
      ? {
          k: t('protect.limits'),
          v:
            cap === 'none'
              ? t('protect.limitsNoCap', { band: formatBps(details.priceBandBps) })
              : t('protect.limitsValue', {
                  band: formatBps(details.priceBandBps),
                  cap: typeof cap === 'number' ? cap : '—',
                }),
          href: '/docs/leaders/trading-modes',
        }
      : { k: t('protect.limits'), v: t('protect.limitsApi'), href: '/docs/leaders/trading-modes', warn: true },
  ];
  return (
    <section
      className={styles.protect}
      aria-label={t('protect.title')}
    >
      <h4>{t('protect.title')}</h4>
      <dl>
        {rows.map((row) => (
          <React.Fragment key={row.k}>
            <dt>
              <Link href={row.href}>{row.k}</Link>
            </dt>
            <dd className={clsx(row.warn && styles.warn)}>{row.v}</dd>
          </React.Fragment>
        ))}
      </dl>
      {!strict ? <p className={styles.trust}>{t('protect.trust')}</p> : null}
      <button
        type="button"
        className={styles.lnk}
        onClick={onTerms}
      >
        {t('protect.all')}
      </button>
    </section>
  );
};

export default Protect;
