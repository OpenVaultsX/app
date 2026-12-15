'use client';

import React, { type ReactNode } from 'react';
import { useTranslations } from 'next-intl';

import VaultArt from '@/components/VaultArt/VaultArt';
import { Link } from '@/i18n/routing';
import { formatPct } from '@/lib/utils/format';

import styles from './VaultHero.module.scss';

type Props = {
  address: string;
  monthReturn: number | null;
  name: string;
  symbol?: string;
  /** Pills above the name (mode, source, status). */
  tags: ReactNode;
  /** Leader, account and similar links under the name. */
  meta: ReactNode;
  /** Top-right button; none when there is nothing for this visitor to do there. */
  action?: { href: string; label: string; external?: boolean };
  /** More owner controls shown before the action (e.g. Settings). */
  extra?: ReactNode;
  /** Replaces 'Last 30 days' (e.g. when the vault is empty). */
  monthCaption?: string;
  /** Frosted figure tiles next to the 30-day return. */
  figures: ReactNode;
};

/** Top of every vault page, ours or Hyperliquid's: the card's generative art with the vault's key numbers on it. */
const VaultHero: React.FC<Props> = ({
  address,
  monthReturn,
  monthCaption,
  name,
  symbol,
  tags,
  meta,
  action,
  extra,
  figures,
}) => {
  const t = useTranslations('VaultOverview');

  return (
    <header className={styles.hero}>
      <div
        className={styles.art}
        aria-hidden="true"
      >
        <VaultArt
          address={address}
          monthReturn={monthReturn}
        />
      </div>
      <div
        className={styles.veil}
        aria-hidden="true"
      />
      <div className={styles.content}>
        <div className={styles.top}>
          <Link
            href="/app"
            className={styles.pill}
          >
            ← {t('allVaults')}
          </Link>
          <span className={styles.actions}>
            {extra}
            {!action ? null : action.external ? (
              <a
                href={action.href}
                target="_blank"
                rel="noreferrer"
                className={styles.action}
              >
                {action.label}
              </a>
            ) : (
              <Link
                href={action.href}
                className={styles.action}
              >
                {action.label}
              </Link>
            )}
          </span>
        </div>

        <div className={styles.identity}>
          <div className={styles.who}>
            <div
              className={styles.orb}
              aria-hidden="true"
            >
              <VaultArt
                address={address}
                monthReturn={monthReturn}
              />
            </div>
            <div className={styles.titles}>
              <div className={styles.tags}>{tags}</div>
              <h1 className={styles.name}>
                {name}
                {symbol ? <span className={styles.symbol}>{symbol}</span> : null}
              </h1>
              <div className={styles.meta}>{meta}</div>
            </div>
          </div>
          <div className={styles.headline}>
            <span className={styles.caption}>{monthCaption ?? t('month')}</span>
            <strong className={monthReturn === null ? undefined : monthReturn >= 0 ? styles.up : styles.down}>
              {monthReturn === null ? '—' : formatPct(monthReturn * 100)}
            </strong>
          </div>
        </div>

        {figures}
      </div>
    </header>
  );
};

export const heroStyles = styles;
export default VaultHero;
