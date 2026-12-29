'use client';

import React, { useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import ShareCard from '@/components/ShareCard/ShareCard';
import { Link } from '@/i18n/routing';
import { DEFAULT_CARD, newVaultCard, type CardOptions } from '@/lib/share/card';
import { hasMonth } from '@/lib/vaults/discover';
import Button, { buttonClass } from '@/ui/Button/Button';

import type { StudioProps } from './Studio';
import styles from './Studio.module.scss';

const METRICS: readonly CardOptions['metric'][] = ['month', 'since'];

/**
 * The Share button of the studio and its dialog: the vault's share card (ShareCard) with the figure it leads with,
 * max drawdown and the leader's stake to turn off, and the way to the showcase whose name and headline it shows.
 */
const ShareDialog: React.FC<StudioProps> = ({ vault, details, stat }) => {
  const t = useTranslations('Studio');
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<CardOptions>(DEFAULT_CARD);
  const [copied, setCopied] = useState(false);
  // Under 30 days the card says "New": there is no figure to choose, and no drawdown to show.
  const measured = stat !== undefined && hasMonth(stat);
  const toggle = (key: 'drawdown' | 'stake', label: string) => (
    <label>
      <input
        type="checkbox"
        checked={options[key]}
        onChange={(event) => setOptions((now) => ({ ...now, [key]: event.target.checked }))}
      />
      {label}
    </label>
  );
  const copyShowcase = () => {
    const root = `${window.location.origin}${window.location.pathname.split('/vault/')[0]}`;
    void navigator.clipboard?.writeText(`${root}/vault/${vault}/welcome`).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <>
      <Button
        size="small"
        onClick={() => {
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        {t('share')}
      </Button>
      <dialog
        ref={dialog}
        className={clsx(styles.dialog, styles.shareDialog)}
        aria-label={t('card.title')}
        onClose={() => setOpen(false)}
        onClick={(event) => {
          if (event.target === dialog.current) dialog.current?.close();
        }}
      >
        <div className={styles.shareBody}>
          <div className={styles.shareHead}>
            <h3>{t('card.title')}</h3>
            <Button
              size="small"
              theme="secondary"
              onClick={() => dialog.current?.close()}
            >
              {t('close')}
            </Button>
          </div>
          {open ? (
            <ShareCard
              vault={stat ?? newVaultCard(vault, details, null, null)}
              options={options}
            >
              <div className={styles.ctl}>
                {measured ? (
                  <div className={styles.ctlRow}>
                    <span className={styles.lab}>{t('card.headline')}</span>
                    <span
                      className={styles.seg}
                      role="group"
                      aria-label={t('card.headline')}
                    >
                      {METRICS.map((metric) => (
                        <button
                          key={metric}
                          type="button"
                          aria-pressed={options.metric === metric}
                          className={clsx(options.metric === metric && styles.on)}
                          onClick={() => setOptions((now) => ({ ...now, metric }))}
                        >
                          {t(`card.${metric}`)}
                        </button>
                      ))}
                    </span>
                  </div>
                ) : null}
                {measured ? toggle('drawdown', t('card.showDrawdown')) : null}
                {toggle('stake', t('card.showStake'))}
              </div>
            </ShareCard>
          ) : null}
          <div className={styles.dialogActs}>
            <Link
              href={`/vault/${vault}/welcome#edit`}
              className={buttonClass({ theme: 'secondary', size: 'small' })}
            >
              {stat?.profile ? t('profile.edit') : t('profile.create')}
            </Link>
            <Button
              size="small"
              theme="secondary"
              onClick={copyShowcase}
            >
              {copied ? t('copied') : t('links.showcase')}
            </Button>
          </div>
        </div>
      </dialog>
    </>
  );
};

export default ShareDialog;
