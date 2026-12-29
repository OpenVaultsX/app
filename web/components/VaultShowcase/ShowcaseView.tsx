'use client';

import React, { useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import VaultArt from '@/components/VaultArt/VaultArt';
import ModePill from '@/components/VaultHeader/ModePill';
import { Link } from '@/i18n/routing';
import { hyperliquidAppUrl } from '@/lib/config/network';
import type { VaultDetails } from '@/lib/hooks/useVault';
import { profileRegistryAddress } from '@/lib/hooks/useVaultProfile';
import { METRICS, accentOf, avatarSrc, metricsOf, type MetricKey, type ProfileFormValues } from '@/lib/types/profile';
import {
  formatBps,
  formatPpm,
  formatCompactUsd,
  formatDuration,
  formatFraction,
  formatSignedFraction,
  formatSignedUsd,
  shortAddress,
} from '@/lib/utils/format';
import type { ShowcaseNumbers } from '@/lib/vaults/showcase';
import { buttonClass } from '@/ui/Button/Button';
import ExternalIcon from '@/ui/ExternalIcon/ExternalIcon';

import styles from './VaultShowcase.module.scss';

type Props = {
  vault: Address;
  details: VaultDetails;
  /** The leader's text: from VaultProfileRegistry, or the editor's draft. */
  profile: ProfileFormValues;
  numbers: ShowcaseNumbers;
  /** Chain time of the last change; absent for a draft. */
  updatedAt?: bigint;
  depositsClosed: boolean;
  /** Inside the editor: the same page, framed, with a note that it is not saved. */
  preview?: boolean;
};

const LINKS = ['x', 'telegram', 'discord', 'website'] as const;

/** "x.com/ann" from "https://x.com/ann/": the address a link really opens, next to its label. */
const shownUrl = (url: string) => url.replace(/^https:\/\//, '').replace(/\/$/, '');

const tone = (value: number | null) =>
  value === null || value === 0 ? undefined : value > 0 ? styles.up : styles.down;

/** Whole days as "7 days", anything else as the site's compact duration. */
const lockupText = (seconds: number, days: (count: number) => string) =>
  seconds % 86_400 === 0 ? days(seconds / 86_400) : formatDuration(seconds);

/**
 * A vault's showcase: the leader's words on the left, the vault's own figures on the right. The text comes from
 * VaultProfileRegistry; every figure comes from the vault contract and HyperCore, computed as on the vault page.
 */
const ShowcaseView: React.FC<Props> = ({ vault, details, profile, numbers, updatedAt, depositsClosed, preview }) => {
  const t = useTranslations('Showcase');
  // An address that failed to load shows the vault's art instead, until the address changes.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const { state } = details;
  const featured = metricsOf(profile.metrics);
  const others = METRICS.filter((key) => !featured.includes(key));
  const src = avatarSrc(profile.avatar);
  const avatar = src && src !== failedSrc ? src : null;
  const explorer = (address: Address) => `${hyperliquidAppUrl}/explorer/address/${address}`;
  const paragraphs = profile.pitch
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const links = LINKS.filter((key) => profile[key]);

  const figure = (key: MetricKey): { value: string; tone?: string; note?: string } => {
    const n = numbers;
    switch (key) {
      case 'return30d':
        return {
          value: formatSignedFraction(n.return30d, 1),
          tone: tone(n.return30d),
          note:
            n.historyDays !== null && n.historyDays < 30
              ? t('note.young', { days: Math.max(1, Math.round(n.historyDays)) })
              : undefined,
        };
      case 'pnl':
        return { value: n.pnl === null ? '—' : formatSignedUsd(n.pnl, true), tone: tone(n.pnl) };
      case 'value':
        return { value: n.value === null ? '—' : formatCompactUsd(n.value) };
      case 'depositors':
        return { value: n.depositors === null ? '—' : String(n.depositors) };
      case 'leaderStake':
        return {
          value: formatFraction(n.leaderStake),
          note: n.minLeaderShare > 0 ? t('note.minShare', { share: formatFraction(n.minLeaderShare) }) : undefined,
        };
      case 'drawdown':
        return { value: n.drawdown === null ? '—' : `−${formatFraction(n.drawdown)}` };
      case 'fees':
        return {
          value: t('value.performance', { fee: formatBps(details.performanceFeeBps) }),
          note: t(details.platformEntryFeePpm > 0 ? 'note.feesPlatform' : 'note.fees', {
            entry: formatBps(details.entryFeeBps),
            close: formatBps(details.closeFeeBps),
            platform: formatPpm(details.platformEntryFeePpm),
          }),
        };
      case 'lockup':
        return {
          value:
            details.lockupSeconds > 0
              ? lockupText(details.lockupSeconds, (count) => t('value.days', { count }))
              : t('value.noLockup'),
        };
    }
  };

  return (
    <article
      className={clsx(styles.page, preview && styles.preview)}
      data-accent={accentOf(profile.accent)}
    >
      <div className={styles.pitchColumn}>
        <div className={styles.who}>
          <span
            className={styles.avatar}
            aria-hidden={avatar ? undefined : true}
          >
            {avatar ? (
              // The leader's host (or the IPFS gateway) serves it: no referrer goes with the request.
              <img
                src={avatar}
                alt={t('avatarAlt', { name: profile.name })}
                referrerPolicy="no-referrer"
                loading="lazy"
                onError={() => setFailedSrc(avatar)}
              />
            ) : (
              <VaultArt
                address={vault}
                monthReturn={numbers.return30d}
              />
            )}
          </span>
          <div className={styles.whoText}>
            <span className={styles.kicker}>
              {details.name} <span className={styles.symbol}>{details.symbol}</span>
            </span>
            <h1 className={styles.name}>{profile.name || t('namePlaceholder')}</h1>
          </div>
        </div>

        {profile.headline ? <p className={styles.headline}>{profile.headline}</p> : null}

        <div className={styles.tags}>
          <ModePill details={details} />
          {state.emergency ? <span className={clsx(styles.tag, styles.danger)}>{t('stopped')}</span> : null}
        </div>

        {paragraphs.length ? (
          <div className={styles.pitch}>
            {paragraphs.map((paragraph, i) => (
              <p key={i}>{paragraph}</p>
            ))}
          </div>
        ) : null}

        {links.length ? (
          <ul className={styles.links}>
            {links.map((key) => (
              <li key={key}>
                <a
                  href={profile[key]}
                  target="_blank"
                  rel="noopener noreferrer nofollow ugc"
                >
                  <span className={styles.linkLabel}>{t(`link.${key}`)}</span>
                  <span className={styles.linkUrl}>{shownUrl(profile[key])}</span>
                  <ExternalIcon />
                </a>
              </li>
            ))}
          </ul>
        ) : null}

        <div className={styles.cta}>
          {state.emergency || depositsClosed ? (
            <p className={styles.closed}>{state.emergency ? t('closedStopped') : t('closedFull')}</p>
          ) : (
            <Link
              href={`/vault/${vault}#deposit`}
              className={buttonClass({ className: styles.deposit })}
            >
              {t('deposit')}
            </Link>
          )}
          <Link
            href={`/vault/${vault}`}
            className={buttonClass({ theme: 'secondary' })}
          >
            {t('vaultPage')}
          </Link>
        </div>
      </div>

      <section
        className={styles.figures}
        aria-labelledby={`figures-${vault}`}
      >
        <header className={styles.figuresHead}>
          <h2 id={`figures-${vault}`}>{t('figures.title')}</h2>
          <p>{t('figures.note')}</p>
        </header>
        {featured.length ? (
          <dl className={styles.featured}>
            {featured.map((key) => {
              const f = figure(key);
              return (
                <div
                  key={key}
                  className={styles.tile}
                >
                  <dt>{t(`metric.${key}.label`)}</dt>
                  <dd className={clsx(styles.big, f.tone)}>{f.value}</dd>
                  {f.note ? <dd className={styles.tileNote}>{f.note}</dd> : null}
                  <dd className={styles.source}>{t(`metric.${key}.source`)}</dd>
                </div>
              );
            })}
          </dl>
        ) : null}
        {others.length ? (
          <>
            <h3 className={styles.othersTitle}>{featured.length ? t('figures.others') : t('figures.all')}</h3>
            <dl className={styles.others}>
              {others.map((key) => {
                const f = figure(key);
                return (
                  <div
                    key={key}
                    className={styles.row}
                    title={t(`metric.${key}.source`)}
                  >
                    <dt>{t(`metric.${key}.label`)}</dt>
                    <dd className={f.tone}>
                      {f.value}
                      {f.note ? <span className={styles.rowNote}>{f.note}</span> : null}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </>
        ) : null}
        <p className={styles.history}>
          {numbers.historyDays === null
            ? t('figures.historyUnknown')
            : t('figures.history', { days: Math.max(0, Math.floor(numbers.historyDays)) })}
        </p>
      </section>

      <footer className={styles.byline}>
        {preview ? (
          <p>{t('byline.draft')}</p>
        ) : (
          <p>
            {t('byline.leader')}{' '}
            <a
              href={explorer(state.leader)}
              target="_blank"
              rel="noreferrer"
            >
              {shortAddress(state.leader)}
            </a>
            {'. '}
            {t('byline.stored')}{' '}
            {profileRegistryAddress ? (
              <a
                href={explorer(profileRegistryAddress)}
                target="_blank"
                rel="noreferrer"
              >
                VaultProfileRegistry {shortAddress(profileRegistryAddress)}
              </a>
            ) : (
              'VaultProfileRegistry'
            )}
            {updatedAt
              ? `, ${t('byline.changed', { date: new Date(Number(updatedAt) * 1000).toISOString().slice(0, 10) })}`
              : null}
            {'. '}
            {t('byline.unchecked')}
          </p>
        )}
      </footer>
    </article>
  );
};

export default ShowcaseView;
