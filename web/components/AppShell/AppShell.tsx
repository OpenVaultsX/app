'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { productFonts } from '@/app/fonts';
import ConnectButton from '@/components/ConnectButton/ConnectButton';
import MaintenanceBar from '@/components/MaintenanceBar/MaintenanceBar';
import NoticeBar from '@/components/NoticeBar/NoticeBar';
import { SyncBar, SyncStatusProvider } from '@/components/SyncStatus/SyncStatus';
import InkDot from '@/components/VaultArt/InkDot';
import { Link } from '@/i18n/routing';

import PixelIcon, { type PixelGlyph } from './PixelIcon';
import Sidebar from './Sidebar';
import { useAppShell } from './useAppShell';
import styles from './AppShell.module.scss';

/** A page's own line in the notice bar under the top bar (the terminal: whose terminal it is). */
type ShellNotice = { text: string; action?: { label: string; href: string } };

type Props = {
  /** The page's name in the top bar, the section above it (a vault page sits under Discover; without `href` it is
   *  plain text) and an optional step between them (the vault of a studio page). */
  title: React.ReactNode;
  parent?: { label: string; href?: string };
  middle?: React.ReactNode;
  /** The page is server-rendered text (docs, legal): show it at once instead of waiting for hydration. */
  prerendered?: boolean;
  /** The page fills the surface edge to edge (the terminal), without the content column's width and padding. */
  wide?: boolean;
  /** The page's notice, shown as the last bar under the sync status and the maintenance notice. */
  notice?: ShellNotice | null;
  children: React.ReactNode;
};

/**
 * The app's frame: a quiet live sidebar (your money, the vaults you lead and saved, the docs), one wallet control at
 * the top right, and the page on a lifted surface. Phones get bottom tabs instead of the
 * sidebar. Sets the app's colour tokens (the landing page's Graphite palette) and its faces.
 */
const AppShell: React.FC<Props> = (props) => (
  <SyncStatusProvider>
    <Shell {...props} />
  </SyncStatusProvider>
);

const Shell: React.FC<Props> = ({ title, parent, middle, prerendered = false, wide = false, notice, children }) => {
  const t = useTranslations('App');
  const vm = useAppShell({ hasNotice: Boolean(notice) });
  const tabs: { href: string; key: string; label: string; icon: PixelGlyph }[] = [
    { href: '/app', key: '/app', label: t('nav.discover'), icon: 'discover' },
    { href: '/portfolio', key: '/portfolio', label: t('nav.portfolio'), icon: 'portfolio' },
    { href: vm.yourVaultsHref, key: '/create', label: t('yourVaults'), icon: 'vaults' },
  ];

  return (
    <div className={clsx(styles.shell, productFonts)}>
      <Sidebar
        isOn={vm.isOn}
        hydrated={vm.hydrated}
      />
      <div
        className={styles.main}
        style={{ '--shell-notices': vm.noticesHeight } as React.CSSProperties}
      >
        <header className={styles.top}>
          <Link
            href="/"
            className={styles.mlogo}
            aria-label={t('home')}
          >
            <InkDot
              seed="openvaults"
              monthReturn={0.08}
            />
          </Link>
          <div className={styles.crumbs}>
            {parent ? (
              <>
                {parent.href ? (
                  <Link
                    href={parent.href}
                    className={styles.crumbParent}
                  >
                    {parent.label}
                  </Link>
                ) : (
                  <span className={styles.crumbParent}>{parent.label}</span>
                )}
                <i aria-hidden="true">/</i>
              </>
            ) : null}
            {middle ? (
              <>
                <span className={styles.crumbParent}>{middle}</span>
                <i aria-hidden="true">/</i>
              </>
            ) : null}
            <b>{title}</b>
          </div>
          <span className={styles.spacer} />
          <ConnectButton />
        </header>
        <SyncBar />
        <MaintenanceBar />
        {notice ? (
          <NoticeBar
            action={notice.action}
            linkAs={Link}
          >
            {notice.text}
          </NoticeBar>
        ) : null}
        <div className={styles.surface}>
          {/* The page renders in the browser only: its figures come from the wallet, the chain and the clock, none of
              which the server has (see useHydrated). */}
          <div className={clsx(styles.content, wide && styles.wide)}>
            {vm.hydrated || prerendered ? children : null}
          </div>
        </div>
      </div>
      <nav
        className={styles.bnav}
        aria-label={t('nav.label')}
      >
        {tabs.map((tab) => (
          <Link
            key={tab.key}
            href={tab.href}
            className={clsx(vm.isOn(tab.key) && styles.on)}
            aria-current={vm.isOn(tab.key) ? 'page' : undefined}
          >
            <PixelIcon name={tab.icon} />
            {tab.label}
          </Link>
        ))}
      </nav>
    </div>
  );
};

export default AppShell;
