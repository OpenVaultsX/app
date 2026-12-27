'use client';

import React, { Suspense, useMemo } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import type { Address } from 'viem';
import { useAccount } from 'wagmi';

import { productFonts } from '@/app/fonts';
import BrandMark from '@/components/BrandMark/BrandMark';
import ConnectButton from '@/components/ConnectButton/ConnectButton';
import FaucetButton from '@/components/FaucetButton/FaucetButton';
import Sparkline from '@/components/Sparkline/Sparkline';
import { isStudioTab, STUDIO_TABS, studioHref } from '@/components/Studio/tabs';
import InkDot from '@/components/VaultArt/InkDot';
import { Link } from '@/i18n/routing';
import { useHydrated } from '@/lib/hooks/useHydrated';
import { useSavedVaults } from '@/lib/hooks/useStored';
import { useNow } from '@/lib/hooks/useNow';
import { useVault } from '@/lib/hooks/useVault';
import { useVaultReadiness } from '@/lib/hooks/useVaultReadiness';
import { useVaultStats } from '@/lib/hooks/useVaultStats';
import { useTheme } from '@/lib/theme';
import { sameAddress } from '@/lib/utils/address';
import { formatCompactUsd, formatSignedFraction, formatSignedUsd, formatUsdValue } from '@/lib/utils/format';
import { hasMonth, ledBy, pickVaults } from '@/lib/vaults/discover';
import { portfolioSeries, type VaultStats } from '@/lib/vaults/stats';

import { usePagePath, vaultHref } from './appPaths';
import PixelIcon, { type PixelGlyph } from './PixelIcon';
import styles from './AppShell.module.scss';

type Props = {
  /** The page's name in the top bar, the section above it (a vault page sits under Discover; without `href` it is
   *  plain text) and an optional step between them (the vault of a studio page). */
  title: React.ReactNode;
  parent?: { label: string; href?: string };
  middle?: React.ReactNode;
  children: React.ReactNode;
};

/**
 * The app's frame: a quiet live sidebar (your money, the vaults you lead and saved, the platform's pulse, the theme),
 * one wallet control at the top right, and the page on a lifted surface. Phones get bottom tabs instead of the
 * sidebar. Sets the app's colour tokens (the landing page's Graphite palette) and its faces.
 */
const AppShell: React.FC<Props> = ({ title, parent, middle, children }) => {
  const t = useTranslations('App');
  const pathname = usePagePath();
  const hydrated = useHydrated();
  const account = useAccount();
  const address = hydrated ? account.address : undefined;
  const { stats } = useVaultStats();
  // Phones: "Your vaults" opens the studio of the first vault the wallet leads, else the create flow.
  const firstLed = ledBy(stats, address)[0];
  const tabs: { href: string; key: string; label: string; icon: PixelGlyph }[] = [
    { href: '/app', key: '/app', label: t('nav.discover'), icon: 'discover' },
    { href: '/portfolio', key: '/portfolio', label: t('nav.portfolio'), icon: 'portfolio' },
    {
      href: firstLed ? studioHref(firstLed.address) : '/create',
      key: '/create',
      label: t('yourVaults'),
      icon: 'vaults',
    },
    { href: '/test-cases', key: '/test-cases', label: t('nav.testCases'), icon: 'tests' },
  ];
  const studio = /^\/vault\/[^/]+\/studio/.test(pathname);
  const isOn = (href: string) =>
    href === '/app'
      ? pathname === '/app' ||
        (pathname.startsWith('/vault/') && !studio) ||
        pathname.startsWith('/hyperliquid/') ||
        pathname === '/compare'
      : href === '/create'
        ? pathname === '/create' || studio
        : pathname === href;

  return (
    <div className={clsx(styles.shell, productFonts)}>
      <Sidebar
        isOn={isOn}
        hydrated={hydrated}
      />
      <div className={styles.main}>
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
          {/* The devnet's test USDC (nothing elsewhere). */}
          <FaucetButton />
          <ConnectButton />
        </header>
        <div className={styles.surface}>
          {/* The page renders in the browser only: its figures come from the wallet, the chain and the clock, none of
              which the server has (see useHydrated). */}
          <div className={styles.content}>{hydrated ? children : null}</div>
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
            className={clsx(isOn(tab.key) && styles.on)}
            aria-current={isOn(tab.key) ? 'page' : undefined}
          >
            <PixelIcon name={tab.icon} />
            {tab.label}
          </Link>
        ))}
      </nav>
    </div>
  );
};

const NO_STATS: VaultStats[] = [];

const Sidebar: React.FC<{ isOn: (href: string) => boolean; hydrated: boolean }> = ({ isOn, hydrated }) => {
  const t = useTranslations('App');
  const { icon } = useTheme();
  const account = useAccount();
  const address = hydrated ? account.address : undefined;
  const pathname = usePagePath();
  const live = useVaultStats();
  // Until hydrated, what the server rendered: no vaults and no figures (the query cache may already hold them).
  const stats = hydrated ? live.stats : NO_STATS;
  const pulse = hydrated ? live.pulse : { ...live.pulse, loaded: false };
  const [saved] = useSavedVaults();
  const now = useNow(60_000);

  const led = ledBy(stats, address);
  const savedRows = pickVaults(stats, saved);
  const holdings = useMemo(() => stats.filter((v) => (v.mine ?? 0) > 0), [stats]);
  const series = useMemo(
    () =>
      portfolioSeries(
        holdings.map((v) => ({ usd: v.mine ?? 0, history: v.history })),
        now,
      ),
    [holdings, now],
  );
  const total = holdings.reduce((sum, v) => sum + (v.mine ?? 0), 0);
  const dayAgo = series.length >= 2 ? series[series.length - 2] : total;
  const change = total - dayAgo;
  const onVault = (v: VaultStats) => pathname.toLowerCase() === vaultHref(v).toLowerCase();
  // On a studio page: which of the wallet's vaults and which section (the sidebar opens that vault's sections).
  const studioVault = /^\/vault\/(0x[0-9a-fA-F]{40})\/studio/.exec(pathname)?.[1].toLowerCase() ?? null;

  const item = (href: string, label: string, glyph: PixelGlyph) => (
    <Link
      href={href}
      className={clsx(styles.ni, isOn(href) && styles.on)}
      aria-current={isOn(href) ? 'page' : undefined}
      title={label}
    >
      <PixelIcon name={glyph} />
      <span className={styles.lt}>{label}</span>
    </Link>
  );

  return (
    <aside
      className={styles.side}
      aria-label={t('nav.label')}
    >
      <Link
        href="/"
        className={styles.logo}
        title={t('home')}
      >
        <BrandMark
          id={icon}
          className={styles.mark}
        />
        <span className={styles.lt}>
          Open<i>vaults</i>
        </span>
      </Link>
      {item('/app', t('nav.discover'), 'discover')}
      {item('/portfolio', t('nav.portfolio'), 'portfolio')}
      {address && holdings.length ? (
        <Link
          href="/portfolio"
          className={clsx(styles.spf, pathname === '/portfolio' && styles.on)}
        >
          <span className={styles.spfHead}>
            {t('money')}
            <em className={change > 0 ? styles.up : change < 0 ? styles.dn : undefined}>
              {formatSignedUsd(change)} {t('today')}
            </em>
          </span>
          <b>{formatUsdValue(total)}</b>
          <Sparkline
            values={series}
            className={styles.spfSpark}
          />
        </Link>
      ) : null}

      <div className={styles.nsec}>
        {t('yourVaults')}
        {led.length ? <span>{led.length}</span> : null}
      </div>
      {!address ? (
        <p className={styles.sgate}>{t('yourVaultsGate')}</p>
      ) : (
        <>
          {led.map((v) => {
            const current = studioVault === v.address.toLowerCase();
            return (
              <React.Fragment key={v.address}>
                <VaultRow
                  vault={v}
                  on={current}
                  href={studioHref(v.address)}
                />
                {v.mode !== 'hyperliquid' && !v.stopped ? <SetupNote vault={v.address} /> : null}
                {current ? (
                  <Suspense fallback={null}>
                    <StudioSections vault={v.address} />
                  </Suspense>
                ) : null}
              </React.Fragment>
            );
          })}
          {item('/create', led.length ? t('nav.newVault') : t('nav.create'), 'create')}
        </>
      )}

      <div className={styles.nsec}>
        {t('saved')}
        {savedRows.length ? <span>{savedRows.length}</span> : null}
        {savedRows.length >= 2 ? (
          <Link
            href={`/compare?v=${savedRows
              .slice(0, 3)
              .map((v) => v.address.toLowerCase())
              .join(',')}`}
            className={styles.nsecLink}
          >
            {t('compareSaved')}
          </Link>
        ) : null}
      </div>
      {savedRows.length ? (
        savedRows.map((v) => (
          <VaultRow
            key={v.address}
            vault={v}
            on={onVault(v)}
          />
        ))
      ) : (
        <p className={styles.snote}>{t('savedEmpty')}</p>
      )}

      <div
        className={styles.pulse}
        aria-label={t('pulse.label')}
      >
        <div className={styles.pulseHead}>
          <i aria-hidden="true" />
          <span>{t('pulse.label')}</span>
        </div>
        <dl>
          <dt>{t('pulse.tvl')}</dt>
          <dd>{pulse.loaded ? formatCompactUsd(pulse.tvl) : '—'}</dd>
          <dt>{t('pulse.depositsHour')}</dt>
          <dd>{pulse.loaded ? formatCompactUsd(pulse.depositsHour) : '—'}</dd>
          <dt>{t('pulse.live')}</dt>
          <dd>{pulse.loaded ? pulse.live : '—'}</dd>
        </dl>
      </div>

      <div className={styles.sfoot}>
        {item('/test-cases', t('nav.testCases'), 'tests')}
        {item('/', t('nav.about'), 'about')}
        {item('/docs', t('nav.docs'), 'docs')}
        <p className={styles.legal}>
          <Link href="/terms">{t('terms')}</Link>
          <Link href="/risks">{t('risks')}</Link>
        </p>
      </div>
    </aside>
  );
};

/**
 * Under a vault the wallet leads, while its setup is not finished (setupSteps, read from the chain and Hyperliquid):
 * the next step, linking to the studio where the full list and its button are. Nothing once setup is done.
 */
const SetupNote: React.FC<{ vault: Address }> = ({ vault }) => {
  const ts = useTranslations('Setup');
  const { details, user } = useVault(vault);
  const readiness = useVaultReadiness(vault, details);
  if (!details || readiness.ready || readiness.loading || details.state.emergency) return null;
  if (!sameAddress(user, details.state.leader) || !readiness.next) return null;
  return (
    <Link
      href={studioHref(vault)}
      className={styles.ssetup}
    >
      <span className={styles.lt}>{ts('sidebar', { step: ts(`steps.${readiness.next.key}`) })}</span>
    </Link>
  );
};

/** The sections of the studio vault open in the sidebar; the current one from the page's `?tab=`. */
const StudioSections: React.FC<{ vault: string }> = ({ vault }) => {
  const t = useTranslations('App');
  const raw = useSearchParams().get('tab');
  const current = isStudioTab(raw) ? raw : 'overview';
  return (
    <div className={styles.ssub}>
      {STUDIO_TABS.map((tab) => (
        <Link
          key={tab}
          href={studioHref(vault, tab)}
          className={clsx(styles.ni, current === tab && styles.on)}
          aria-current={current === tab ? 'page' : undefined}
        >
          <span className={styles.lt}>{t(`studio.${tab}`)}</span>
        </Link>
      ))}
    </div>
  );
};

/** A vault in the sidebar: its ink, name, today's net flow and its 30-day return. */
const VaultRow: React.FC<{ vault: VaultStats; on: boolean; href?: string }> = ({ vault, on, href }) => {
  const t = useTranslations('App');
  const month = vault.stopped
    ? t('row.stopped')
    : hasMonth(vault)
      ? formatSignedFraction(vault.month, 1)
      : t('row.new');
  const tone = vault.stopped
    ? styles.dn
    : hasMonth(vault)
      ? (vault.month ?? 0) >= 0
        ? styles.up
        : styles.dn
      : undefined;
  const flow = vault.stopped
    ? t('row.closed')
    : vault.flowDay === null
      ? vault.mode === 'hyperliquid'
        ? t('row.hyperliquid')
        : '—'
      : t('row.flow', { amount: formatSignedUsd(vault.flowDay, true) });
  return (
    <Link
      href={href ?? vaultHref(vault)}
      className={clsx(styles.srow, on && styles.on)}
      aria-current={on ? 'page' : undefined}
      title={vault.name}
    >
      <InkDot
        seed={vault.address}
        monthReturn={vault.month}
      />
      <span className={styles.sn}>
        <b>{vault.name}</b>
        <em>{flow}</em>
      </span>
      <span className={clsx(styles.sr, tone)}>{month}</span>
    </Link>
  );
};

export default AppShell;
