'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import ShareCard from '@/components/ShareCard/ShareCard';
import { Link } from '@/i18n/routing';
import { newVaultCard, type CardOptions } from '@/lib/share/card';
import Button, { buttonClass } from '@/ui/Button/Button';

import type { StudioProps } from './Studio';
import { useShareDialog } from './useShareDialog';
import styles from './Studio.module.scss';

const METRICS: readonly CardOptions['metric'][] = ['month', 'since'];

/**
 * The Share button of the studio and its dialog: the vault's share card (ShareCard) with the figure it leads with,
 * max drawdown and the leader's stake to turn off, and the way to the showcase whose name and headline it shows.
 */
const ShareDialog: React.FC<StudioProps> = ({ vault, details, stat }) => {
  const t = useTranslations('Studio');
  const vm = useShareDialog(vault, stat);
  const toggle = (key: 'drawdown' | 'stake', label: string) => (
    <label>
      <input
        type="checkbox"
        checked={vm.options[key]}
        onChange={(event) => vm.setShown(key, event.target.checked)}
      />
      {label}
    </label>
  );

  return (
    <>
      <Button
        size="small"
        onClick={vm.show}
      >
        {t('share')}
      </Button>
      <dialog
        ref={vm.dialog}
        className={clsx(styles.dialog, styles.shareDialog)}
        aria-label={t('card.title')}
        onClose={vm.closed}
        onClick={(event) => {
          if (event.target === vm.dialog.current) vm.close();
        }}
      >
        <div className={styles.shareBody}>
          <div className={styles.shareHead}>
            <h3>{t('card.title')}</h3>
            <Button
              size="small"
              theme="secondary"
              onClick={vm.close}
            >
              {t('close')}
            </Button>
          </div>
          {vm.open ? (
            <ShareCard
              vault={stat ?? newVaultCard(vault, details, null, null)}
              options={vm.options}
            >
              <div className={styles.ctl}>
                {vm.measured ? (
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
                          aria-pressed={vm.options.metric === metric}
                          className={clsx(vm.options.metric === metric && styles.on)}
                          onClick={() => vm.setMetric(metric)}
                        >
                          {t(`card.${metric}`)}
                        </button>
                      ))}
                    </span>
                  </div>
                ) : null}
                {vm.measured ? toggle('drawdown', t('card.showDrawdown')) : null}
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
              onClick={vm.copyShowcase}
            >
              {vm.copied ? t('copied') : t('links.showcase')}
            </Button>
          </div>
        </div>
      </dialog>
    </>
  );
};

export default ShareDialog;
