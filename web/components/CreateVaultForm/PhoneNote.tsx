'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { useAccount, useConnectors } from 'wagmi';

import { useHydrated } from '@/lib/hooks/useHydrated';
import { isMobileBrowser, metaMaskAppLink } from '@/lib/utils/mobileWallet';

import styles from './CreateVaultForm.module.scss';

/** A phone's own browser has no wallet, and the wallet's app opens the page anew, without what was typed here: said
 *  before the form is filled in, not at its end. */
const PhoneNote: React.FC = () => {
  const t = useTranslations();
  const hydrated = useHydrated();
  const { isConnected } = useAccount();
  const wallets = useConnectors();
  if (!hydrated || isConnected || wallets.length > 0 || !isMobileBrowser(navigator)) return null;
  return (
    <p className={styles.phone}>
      {t('CreateVault.phone')} <a href={metaMaskAppLink(window.location.href)}>{t('Wallet.openInMetaMask')}</a>
    </p>
  );
};

export default PhoneNote;
