'use client';

import React, { Suspense } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import BrandMark from '@/components/BrandMark/BrandMark';
import Sparkline from '@/components/Sparkline/Sparkline';
import { STUDIO_TABS, studioHref } from '@/components/Studio/tabs';
import InkDot from '@/components/VaultArt/InkDot';
import { Link } from '@/i18n/routing';
import { buildCommit, contractsRepoUrl } from '@/lib/config/network';
import { formatSignedFraction, formatSignedUsd, formatUsdValue } from '@/lib/utils/format';
import { hasMonth } from '@/lib/vaults/discover';
import type { VaultStats } from '@/lib/vaults/stats';

import { vaultHref } from './appPaths';
import PixelIcon, { type PixelGlyph } from './PixelIcon';
import { useSetupNote, useSidebar, useStudioSections } from './useSidebar';
import styles from './AppShell.module.scss';

const Sidebar: React.FC<{ isOn: (href: string) => boolean; hydrated: boolean }> = ({ isOn, hydrated }) => {
  const t = useTranslations('App');
  const vm = useSidebar({ hydrated });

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
  const placeholderRow = (
    <span
      className={styles.srowSk}
      aria-hidden="true"
    />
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
          id={vm.icon}
          className={styles.mark}
        />
        <span className={styles.lt}>
          Open<i>vaults</i>
        </span>
      </Link>
      {item('/app', t('nav.discover'), 'discover')}
      {item('/portfolio', t('nav.portfolio'), 'portfolio')}
      {item('/referrals', t('nav.referrals'), 'referrals')}
      {vm.showMoney ? (
        <Link
          href="/portfolio"
          className={clsx(styles.spf, vm.pathname === '/portfolio' && styles.on)}
        >
          <span className={styles.spfHead}>
            {t('money')}
            <em className={vm.change > 0 ? styles.up : vm.change < 0 ? styles.dn : undefined}>
              {formatSignedUsd(vm.change)} {t('today')}
            </em>
          </span>
          <b>{formatUsdValue(vm.total)}</b>
          <Sparkline
            values={vm.series}
            className={styles.spfSpark}
          />
        </Link>
      ) : null}

      <div className={styles.nsec}>
        {t('yourVaults')}
        {vm.chainReady && vm.led.length ? <span>{vm.led.length}</span> : null}
      </div>
      {!vm.address ? (
        <p className={styles.sgate}>{t('yourVaultsGate')}</p>
      ) : !vm.chainReady ? (
        placeholderRow
      ) : (
        <>
          {vm.led.map((v) => {
            const current = vm.studioVault === v.address.toLowerCase();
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
          {item('/create', vm.led.length ? t('nav.newVault') : t('nav.create'), 'create')}
        </>
      )}

      <div className={styles.nsec}>
        {t('saved')}
        {vm.chainReady && vm.savedRows.length ? <span>{vm.savedRows.length}</span> : null}
        {vm.chainReady && vm.savedRows.length >= 2 ? (
          <Link
            href={vm.compareHref}
            className={styles.nsecLink}
          >
            {t('compareSaved')}
          </Link>
        ) : null}
      </div>
      {!vm.chainReady && vm.savedCount ? (
        placeholderRow
      ) : vm.savedRows.length ? (
        vm.savedRows.map((v) => (
          <VaultRow
            key={v.address}
            vault={v}
            on={vm.onVault(v)}
          />
        ))
      ) : (
        <p className={styles.snote}>{t('savedEmpty')}</p>
      )}

      <div className={styles.sfoot}>
        {item('/', t('nav.about'), 'about')}
        {item('/how-it-works', t('nav.howItWorks'), 'how')}
        {item('/docs', t('nav.docs'), 'docs')}
        {contractsRepoUrl ? (
          <a
            href={buildCommit ? `${contractsRepoUrl}/tree/${buildCommit}` : contractsRepoUrl}
            className={styles.ni}
            target="_blank"
            rel="noreferrer"
            title={buildCommit ? t('nav.githubBuild', { commit: buildCommit }) : t('nav.github')}
          >
            <PixelIcon name="github" />
            <span className={styles.lt}>
              {t('nav.github')}
              {buildCommit ? <span className={styles.commit}>{buildCommit.slice(0, 7)}</span> : null}
            </span>
          </a>
        ) : null}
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
  const next = useSetupNote(vault);
  if (!next) return null;
  return (
    <Link
      href={studioHref(vault)}
      className={styles.ssetup}
    >
      <span className={styles.lt}>{ts('sidebar', { step: ts(`steps.${next.key}`) })}</span>
    </Link>
  );
};

/** The sections of the studio vault open in the sidebar; the current one from the page's `?tab=`. */
const StudioSections: React.FC<{ vault: string }> = ({ vault }) => {
  const t = useTranslations('App');
  const current = useStudioSections();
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

/** A vault in the sidebar: its ink, name, today's return (the line's change over the last 24 hours) and its 30-day
 *  return. */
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
  const today = vault.stopped
    ? t('row.closed')
    : vault.day === null || vault.day === undefined
      ? '—'
      : t('row.today', { pct: formatSignedFraction(vault.day, 2) });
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
        <em>{today}</em>
      </span>
      <span className={clsx(styles.sr, tone)}>{month}</span>
    </Link>
  );
};

export default Sidebar;
