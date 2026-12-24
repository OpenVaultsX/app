'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { Link } from '@/i18n/routing';
import { formatCompactUsd, formatPct, NUMBER_LOCALE } from '@/lib/utils/format';
import type { ListedVault } from '@/lib/vaults/listing';

import styles from './PlatformStats.module.scss';

/** Hue for a vault's segment: green to red by its 30-day return, like its card. */
const tone = (month: number | null) => {
  if (month === null) return 'hsl(220 10% 55%)';
  const clamped = Math.max(-0.2, Math.min(0.2, month));
  const hue = clamped >= 0 ? 150 : 0;
  const light = 58 - Math.abs(clamped) * 60;
  return `hsl(${hue} 70% ${light}%)`;
};

/** Where the platform's money is: one bar split by vault, the key figures, and Hyperliquid's own vaults beside. */
const PlatformStats: React.FC<{ ours: ListedVault[]; hyperliquid: ListedVault[] | null }> = ({ ours, hyperliquid }) => {
  const t = useTranslations('PlatformStats');
  const total = ours.reduce((sum, vault) => sum + vault.tvl, 0);
  const sorted = [...ours].sort((a, b) => b.tvl - a.tvl);
  const weighted = total > 0 ? ours.reduce((sum, vault) => sum + (vault.month ?? 0) * vault.tvl, 0) / total : null;
  const agent = ours.filter((vault) => vault.tags.includes('agent')).length;
  const hlTotal = hyperliquid?.reduce((sum, vault) => sum + vault.tvl, 0) ?? null;

  return (
    <div className={styles.stats}>
      <div className={styles.figures}>
        <div>
          <span>{t('tvl')}</span>
          <strong>{formatCompactUsd(total)}</strong>
        </div>
        <div>
          <span>{t('vaults')}</span>
          <strong>{ours.length}</strong>
          <em>{t('modes', { agent, strict: ours.length - agent })}</em>
        </div>
        <div>
          <span>{t('month')}</span>
          <strong className={weighted === null ? undefined : weighted >= 0 ? styles.up : styles.down}>
            {weighted === null ? '—' : formatPct(weighted * 100)}
          </strong>
          <em>{t('weighted')}</em>
        </div>
        <div>
          <span>{t('hyperliquid')}</span>
          <strong>{hyperliquid ? hyperliquid.length.toLocaleString(NUMBER_LOCALE) : '—'}</strong>
          <em>{hlTotal !== null ? t('hlTvl', { amount: formatCompactUsd(hlTotal) }) : null}</em>
        </div>
      </div>

      {total > 0 ? (
        <>
          <div
            className={styles.bar}
            role="img"
            aria-label={t('barLabel')}
          >
            {sorted.map((vault) => (
              <span
                key={vault.address}
                style={{ flexGrow: vault.tvl, background: tone(vault.month) }}
                title={`${vault.name}: ${formatCompactUsd(vault.tvl)}`}
              />
            ))}
          </div>
          <ul className={styles.legend}>
            {sorted.slice(0, 5).map((vault) => (
              <li key={vault.address}>
                <span
                  className={styles.dot}
                  style={{ background: tone(vault.month) }}
                />
                <Link
                  href={`/vault/${vault.address}`}
                  className={styles.name}
                >
                  {vault.name}
                </Link>
                <span className={styles.num}>{formatCompactUsd(vault.tvl)}</span>
                <span
                  className={clsx(styles.num, vault.month !== null && (vault.month >= 0 ? styles.up : styles.down))}
                >
                  {vault.month === null ? '—' : formatPct(vault.month * 100)}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
};

export default PlatformStats;
