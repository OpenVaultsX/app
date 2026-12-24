'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import { formatDuration, NUMBER_LOCALE } from '@/lib/utils/format';

import styles from './VaultPreview.module.scss';

type Props = {
  name: string;
  performanceFeePct: number;
  entryFeePct: number;
  closeFeePct: number;
  /** Share of the performance fee that goes to the platform (0..1). */
  platformShare: number;
  /** Markets a strict vault may trade, by label; null in API-key mode (any market). */
  markets: string[] | null;
  priceBandPct: number;
  lockupHours: number;
};

const n = (value: number) => (Number.isFinite(value) ? value : 0);
const dollars = (value: number) => `$${Number(value.toFixed(2)).toLocaleString(NUMBER_LOCALE)}`;

/**
 * What depositors agree to, as they will read it: where each $100 of their profit goes (the performance fee split
 * between the leader and the platform), then the few rules that matter to them. No market scenarios: the split is
 * the same whatever the vault makes.
 */
const VaultPreview: React.FC<Props> = (props) => {
  const t = useTranslations('CreateVault.sheet');
  const fee = n(props.performanceFeePct);
  const leader = fee * (1 - props.platformShare);
  const platform = fee * props.platformShare;
  const stays = 100 - fee;
  const entry = n(props.entryFeePct);
  const close = n(props.closeFeePct);

  return (
    <div className={styles.sheet}>
      <div className={styles.head}>
        <strong>{props.name || t('unnamed')}</strong>
        <span>{t('note')}</span>
      </div>

      <div className={styles.split}>
        <span className={styles.caption}>{t('perHundred')}</span>
        <div
          className={styles.bar}
          aria-hidden
        >
          <span
            className={styles.stays}
            style={{ width: `${stays}%` }}
          />
          <span
            className={styles.you}
            style={{ width: `${leader}%` }}
          />
          <span
            className={styles.platform}
            style={{ width: `${platform}%` }}
          />
        </div>
        <dl className={styles.legend}>
          <div>
            <dt>
              <i className={styles.stays} />
              {t('stays')}
            </dt>
            <dd>{dollars(stays)}</dd>
          </div>
          <div>
            <dt>
              <i className={styles.you} />
              {t('you')}
            </dt>
            <dd className={styles.accent}>{dollars(leader)}</dd>
          </div>
          <div>
            <dt>
              <i className={styles.platform} />
              {t('platform')}
            </dt>
            <dd className={styles.muted}>{dollars(platform)}</dd>
          </div>
        </dl>
        <p className={styles.caption}>
          {t('paidWhen')}{' '}
          {entry === 0 && close === 0 ? t('noOtherFees') : t('otherFees', { entry: `${entry}%`, close: `${close}%` })}
        </p>
      </div>

      <dl className={styles.rows}>
        <div>
          <dt>{t('markets')}</dt>
          <dd>{props.markets === null ? t('anyMarket') : props.markets.length ? props.markets.join(', ') : '—'}</dd>
        </div>
        {props.markets !== null ? (
          <div>
            <dt>{t('eachOrder')}</dt>
            <dd>{t('withinBand', { band: `${n(props.priceBandPct)}%` })}</dd>
          </div>
        ) : null}
        <div>
          <dt>{t('withdraw')}</dt>
          <dd>
            {n(props.lockupHours) > 0
              ? t('afterLockup', { duration: formatDuration(n(props.lockupHours) * 3600) })
              : t('anyTime')}
          </dd>
        </div>
      </dl>
    </div>
  );
};

export default VaultPreview;
