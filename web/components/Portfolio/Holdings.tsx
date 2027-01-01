'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { vaultHref } from '@/components/AppShell/appPaths';
import { leaderName, ModeTag } from '@/components/VaultBits/VaultBits';
import VaultName from '@/components/VaultBits/VaultName';
import { Link } from '@/i18n/routing';
import type { Holding } from '@/lib/hooks/useVaultStats';
import { formatDuration, formatFraction, formatSignedFraction, formatUsdValue } from '@/lib/utils/format';
import type { VaultStats } from '@/lib/vaults/stats';
import Button, { buttonClass } from '@/ui/Button/Button';
import DotBar from '@/ui/DotBar/DotBar';

import styles from './Portfolio.module.scss';
import type { Lock } from './usePortfolio';

/** The wallet's holdings: each with its share of the portfolio, its result and when it can be withdrawn. */
const Holdings: React.FC<{
  rows: Holding[];
  total: number;
  lockOf: (vault: VaultStats) => Lock | null;
  withdraw: (vault: Address) => void;
}> = ({ rows, total, lockOf, withdraw }) => {
  const t = useTranslations('Portfolio');
  return (
    <section className={styles.card}>
      <header>
        <h3>{t('holdings.title')}</h3>
      </header>
      <div className={styles.tw}>
        <table className={styles.tbl}>
          <thead>
            <tr>
              <th>{t('holdings.vault')}</th>
              <th className={styles.n}>{t('holdings.deposited')}</th>
              <th className={styles.n}>{t('holdings.value')}</th>
              <th>{t('holdings.allocation')}</th>
              <th className={styles.n}>{t('holdings.result')}</th>
              <th>{t('holdings.withdrawable')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map(({ vault, value, result }) => {
              const share = total ? value / total : 0;
              const lock = vault.mode === 'hyperliquid' ? null : lockOf(vault);
              return (
                <tr key={vault.address}>
                  <td>
                    <VaultName
                      vault={vault}
                      href={vaultHref(vault)}
                      cellLink
                      sub={
                        <>
                          {leaderName(vault)} <ModeTag vault={vault} />
                        </>
                      }
                    />
                  </td>
                  <td className={styles.n}>{result ? formatUsdValue(result.putIn - result.takenOut) : '—'}</td>
                  <td className={styles.n}>{formatUsdValue(value)}</td>
                  <td>
                    <div className={styles.dcell}>
                      <DotBar
                        value={value}
                        max={total || 1}
                        label={t('holdings.allocationLabel')}
                        text={t('holdings.allocationText', { pct: formatFraction(share, 0) })}
                      />
                      <span className={styles.num}>{formatFraction(share, 0)}</span>
                    </div>
                  </td>
                  <td className={clsx(styles.n, result && (result.earned >= 0 ? styles.up : styles.dn))}>
                    {result ? formatSignedFraction(result.result, 1) : '—'}
                  </td>
                  <td>
                    {vault.mode === 'hyperliquid' ? (
                      <span className={styles.note}>{t('holdings.onHl')}</span>
                    ) : (
                      <div className={styles.dcell}>
                        <DotBar
                          value={lock ? lock.served : 1}
                          max={1}
                          rows={2}
                          tone={lock ? 'warn' : 'up'}
                          label={t('holdings.lockLabel')}
                          text={lock ? t('holdings.lockText', { left: formatDuration(lock.left) }) : t('holdings.now')}
                        />
                        <span className={styles.num}>
                          {lock ? t('holdings.in', { left: formatDuration(lock.left) }) : t('holdings.now')}
                        </span>
                      </div>
                    )}
                  </td>
                  <td className={styles.rowActs}>
                    <Link
                      href={vaultHref(vault)}
                      className={buttonClass({ theme: 'secondary', size: 'small' })}
                    >
                      {t('holdings.open')}
                    </Link>
                    {vault.mode !== 'hyperliquid' ? (
                      <Button
                        size="small"
                        theme="secondary"
                        disabled={Boolean(lock)}
                        title={lock ? t('holdings.lockText', { left: formatDuration(lock.left) }) : undefined}
                        onClick={() => withdraw(vault.address)}
                      >
                        {t('holdings.withdraw')}
                      </Button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
};

export default Holdings;
