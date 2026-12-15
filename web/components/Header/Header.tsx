'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { useAccount } from 'wagmi';

import BrandMark from '@/components/BrandMark/BrandMark';
import ConnectButton from '@/components/ConnectButton/ConnectButton';
import FaucetButton from '@/components/FaucetButton/FaucetButton';
import FundWallet from '@/components/FundWallet/FundWallet';
import ThemeSwitcher from '@/components/ThemeSwitcher/ThemeSwitcher';
import { Link, usePathname } from '@/i18n/routing';
import { docsUrl, isLocal, isTestnet } from '@/lib/config/network';
import { useTheme } from '@/lib/theme';

import shared from '@/styles/shared.module.scss';

import styles from './Header.module.scss';

const ICONS = {
  vaults: 'M4 5h16v14H4zM4 10h16M9 14h2',
  create: 'M12 5v14M5 12h14',
  how: 'M5 6h6v5H5zM13 13h6v5h-6zM8 11v4.5h5M16 13V8.5h-5',
  docs: 'M7 4h7l4 4v12H7zM14 4v4h4M10 12h5M10 16h5',
} as const;

const Icon: React.FC<{ d: string }> = ({ d }) => (
  <svg
    viewBox="0 0 24 24"
    aria-hidden="true"
  >
    <path d={d} />
  </svg>
);

const Header: React.FC = () => {
  const t = useTranslations('Header');
  const { icon } = useTheme();
  const pathname = usePathname();
  const { isConnected } = useAccount();
  const links = [
    { href: '/app', label: t('vaults'), icon: ICONS.vaults },
    { href: '/how-it-works', label: t('howItWorks'), icon: ICONS.how },
    { href: '/docs', label: t('docs'), icon: ICONS.docs },
  ] as const;
  // The vault list also covers the vault pages it leads to.
  const isActive = (href: string) =>
    pathname === href ||
    pathname.startsWith(`${href}/`) ||
    (href === '/app' && (pathname.startsWith('/vault/') || pathname.startsWith('/hyperliquid/')));
  // The landing page stands on its own, without the app's bar.
  const landing = pathname === '/';
  const network = isLocal ? t('local') : isTestnet ? t('testnet') : t('mainnet');

  if (landing) return null;

  return (
    <>
      <header className={styles.header}>
        <div className={clsx(pathname.endsWith('/trade') ? styles.wide : shared.container, styles.inner)}>
          <Link
            href="/"
            className={styles.logo}
          >
            <BrandMark
              id={icon}
              className={styles.mark}
            />
            <span>
              Open<i>vaults</i>
            </span>
          </Link>
          <nav
            className={styles.nav}
            aria-label={t('vaults')}
          >
            {links.map((link) =>
              link.href === '/docs' && docsUrl ? (
                <a
                  key={link.href}
                  href={docsUrl}
                  target="_blank"
                  rel="noreferrer"
                  className={styles.link}
                >
                  {link.label}
                </a>
              ) : (
                <Link
                  key={link.href}
                  href={link.href}
                  className={clsx(styles.link, isActive(link.href) && styles.active)}
                >
                  {link.label}
                </Link>
              ),
            )}
          </nav>
          <div className={styles.right}>
            <span
              className={clsx(styles.network, (isLocal || isTestnet) && styles.networkTest)}
              title={t('network')}
            >
              <i aria-hidden="true" />
              <span>{network}</span>
            </span>
            <FaucetButton />
            {/* The devnet's faucet sits right beside it; elsewhere this is how money gets onto HyperEVM. */}
            {isConnected && !isLocal ? <FundWallet variant="header" /> : null}
            {/* An action, not a section: a button beside the wallet rather than a menu item. */}
            <Link
              href="/create"
              className={clsx(styles.createButton, isActive('/create') && styles.createOn)}
              title={t('create')}
            >
              <Icon d={ICONS.create} />
              <span>{t('create')}</span>
            </Link>
            <ThemeSwitcher />
            <ConnectButton />
          </div>
        </div>
      </header>

      {/* Phones: the sections move to a bar at the bottom, within thumb reach. */}
      <nav
        className={styles.tabbar}
        aria-label={t('vaults')}
      >
        {links.map((link) => (
          <Link
            key={link.href}
            href={link.href}
            className={clsx(styles.tab, isActive(link.href) && styles.active)}
          >
            <Icon d={link.icon} />
            <span>{link.label}</span>
          </Link>
        ))}
      </nav>
    </>
  );
};

export default Header;
