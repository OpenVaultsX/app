'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { useAccount } from 'wagmi';

import { isAppShellPath } from '@/components/AppShell/appPaths';
import BrandMark from '@/components/BrandMark/BrandMark';
import ConnectButton from '@/components/ConnectButton/ConnectButton';
import FaucetButton from '@/components/FaucetButton/FaucetButton';
import FundWallet from '@/components/FundWallet/FundWallet';
import { Link, usePathname } from '@/i18n/routing';
import { contractsRepoUrl, docsUrl, isLocal, isTestnet } from '@/lib/config/network';
import { useTheme } from '@/lib/theme';

import shared from '@/styles/shared.module.scss';

import styles from './Header.module.scss';

const ICONS = {
  vaults: 'M4 5h16v14H4zM4 10h16M9 14h2',
  create: 'M12 5v14M5 12h14',
  how: 'M5 6h6v5H5zM13 13h6v5h-6zM8 11v4.5h5M16 13V8.5h-5',
  docs: 'M7 4h7l4 4v12H7zM14 4v4h4M10 12h5M10 16h5',
} as const;

/** GitHub's mark (a filled glyph, unlike the stroked icons above). */
const GITHUB_MARK =
  'M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56v-2c-3.2.7-3.87-1.37-3.87-1.37-.52-1.33-1.28-1.68-1.28-1.68-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.03 1.76 2.69 1.25 3.35.96.1-.74.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.25.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.04 0 0 .96-.31 3.15 1.18a10.9 10.9 0 0 1 5.74 0c2.19-1.49 3.15-1.18 3.15-1.18.62 1.58.23 2.75.11 3.04.74.8 1.18 1.83 1.18 3.08 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5z';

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
  // The landing page stands on its own, without the app's bar; so does a vault's showcase (it has its own).
  const landing = pathname === '/';
  const showcase = /^\/vault\/[^/]+\/welcome\/?$/.test(pathname);
  const network = isLocal ? t('local') : isTestnet ? t('testnet') : t('mainnet');

  // The app's pages have their own frame (AppShell).
  if (landing || showcase || isAppShellPath(pathname)) return null;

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
            {contractsRepoUrl ? (
              <a
                href={contractsRepoUrl}
                target="_blank"
                rel="noreferrer"
                className={styles.github}
                aria-label={t('github')}
                title={t('github')}
              >
                <svg
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <path d={GITHUB_MARK} />
                </svg>
              </a>
            ) : null}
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
