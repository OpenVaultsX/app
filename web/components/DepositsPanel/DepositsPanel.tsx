'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { useAccount } from 'wagmi';

import ConnectButton from '@/components/ConnectButton/ConnectButton';
import FundWallet from '@/components/FundWallet/FundWallet';
import { Link } from '@/i18n/routing';
import { useHyperEvmBalances } from '@/lib/hooks/useHyperEvmBalances';
import { useListedVaults } from '@/lib/hooks/useListedVaults';
import { formatCompactUsd, formatPct } from '@/lib/utils/format';
import HyperliquidMark from '@/ui/HyperliquidMark/HyperliquidMark';

import styles from './DepositsPanel.module.scss';

/** A vault door with its dial, drawn in the theme's colours: the empty states' picture. */
const VaultDoor: React.FC = () => (
  <svg
    className={styles.picture}
    viewBox="0 0 120 96"
    aria-hidden="true"
  >
    <rect
      x="18"
      y="8"
      width="84"
      height="80"
      rx="10"
    />
    <rect
      x="28"
      y="18"
      width="64"
      height="60"
      rx="6"
      className={styles.inner}
    />
    <circle
      cx="60"
      cy="48"
      r="16"
    />
    <circle
      cx="60"
      cy="48"
      r="3"
      className={styles.hub}
    />
    <path d="M60 32v6M60 58v6M44 48h6M70 48h6" />
    <path
      d="M96 40v16"
      className={styles.handle}
    />
  </svg>
);

/**
 * The right-hand column of the app: the wallet's deposits, or, before there are any, a picture and the next step
 * (connect a wallet, add USDC, pick a vault).
 */
const DepositsPanel: React.FC = () => {
  const t = useTranslations('HomeHero');
  const { isConnected } = useAccount();
  const { usdc } = useHyperEvmBalances();
  const { mineList, myDeposits } = useListedVaults();
  const total = mineList.reduce((sum, vault) => sum + (vault.mine ?? 0), 0);

  return (
    <aside className={styles.panel}>
      <header>
        <h2>{t('mineTitle')}</h2>
        {mineList.length ? <strong>{formatCompactUsd(total)}</strong> : null}
      </header>

      {!isConnected ? (
        <div className={styles.empty}>
          <VaultDoor />
          <p className={styles.emptyTitle}>{t('connectTitle')}</p>
          <p>{t('connect')}</p>
          <ConnectButton />
        </div>
      ) : myDeposits.isLoading ? (
        <p className={styles.loading}>{t('loading')}</p>
      ) : mineList.length === 0 ? (
        <div className={styles.empty}>
          <VaultDoor />
          <p className={styles.emptyTitle}>{t('noneTitle')}</p>
          <p>{usdc === 0n ? t('noneNoUsdc') : t('none')}</p>
          {usdc === 0n ? <FundWallet /> : null}
        </div>
      ) : (
        <table className={styles.table}>
          <thead>
            <tr>
              <th>{t('colVault')}</th>
              <th>{t('colMonth')}</th>
              <th>{t('colValue')}</th>
            </tr>
          </thead>
          <tbody>
            {mineList.map((vault) => (
              <tr key={vault.address}>
                <td>
                  <Link
                    href={vault.source === 'openvaults' ? `/vault/${vault.address}` : `/hyperliquid/${vault.address}`}
                    className={styles.name}
                  >
                    {vault.source === 'hyperliquid' ? <HyperliquidMark className={styles.mark} /> : null}
                    {vault.name}
                  </Link>
                </td>
                <td className={vault.month === null ? undefined : vault.month >= 0 ? styles.up : styles.down}>
                  {vault.month === null ? '—' : formatPct(vault.month * 100)}
                </td>
                <td>{formatCompactUsd(vault.mine ?? 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </aside>
  );
};

export default DepositsPanel;
