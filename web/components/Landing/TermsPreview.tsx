'use client';

import React, { useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import type { PlatformFees } from '@/lib/hooks/usePlatformFees';
import { DRAWDOWN_MIN_PCT } from '@/lib/types/vault';
import { formatUsdValue } from '@/lib/utils/format';
import RangeField from '@/ui/Range/RangeField';

import { depositExample } from './depositExample';
import { LIMITS } from './facts';
import styles from './Landing.module.scss';

const DEPOSIT = 10_000;
/** The drawdown limit's range: at least 3%, and 100% turns the stop off (VaultFactory._validate). */
const DRAWDOWN = { min: DRAWDOWN_MIN_PCT, max: 100 };
/** The example's return range: illustrative, not a contract limit. */
const RETURN = { min: -30, max: 60 };

const money = (value: number) => (value < 0 ? `−${formatUsdValue(-value)}` : formatUsdValue(value));
const pct = (value: number, digits = 2) => `${value.toFixed(digits).replace(/\.?0+$/, '')}%`;
const signedPct = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value)}%`;

/**
 * Section 05's panel: the settings a leader picks at creation as sliders, what depositors would read, and a worked
 * $10,000 deposit under them. The platform's own fees are read from the factory; the rest is an example.
 */
const TermsPreview: React.FC<{ fees: PlatformFees | null }> = ({ fees }) => {
  const t = useTranslations('Landing');
  const [perf, setPerf] = useState(15);
  const [entry, setEntry] = useState(0.1);
  const [close, setClose] = useState(0.2);
  const [skin, setSkin] = useState(18);
  const [lock, setLock] = useState(1);
  const [drawdown, setDrawdown] = useState(12);
  const [ret, setRet] = useState(20);

  const platformEntryPct = (fees?.platformEntryFeePpm ?? 0) / 10_000;
  const platformSharePct = (fees?.platformFeeShareBps ?? 0) / 100;
  const result = depositExample({
    deposit: DEPOSIT,
    platformEntryPct,
    entryPct: entry,
    performancePct: perf,
    platformSharePct,
    closePct: close,
    returnPct: ret,
  });
  const lockText = lock === 0 ? t('params.none') : t('params.days', { count: lock });
  const stopText = drawdown >= DRAWDOWN.max ? t('params.off') : t('params.stopAt', { pct: `−${drawdown}%` });

  return (
    <div className={styles.panel}>
      <div className={styles.panelHead}>
        <h3>{t('params.panel')}</h3>
        <span className={styles.meta}>{t('params.meta')}</span>
        <span className={clsx(styles.liveTag, styles.right)}>{t('example')}</span>
      </div>
      <div className={styles.preview}>
        <div className={styles.controls}>
          <RangeField
            label={t('params.slider.perf')}
            value={perf}
            onChange={setPerf}
            min={0}
            max={LIMITS.performancePct}
            step={1}
          />
          <RangeField
            label={t('params.slider.entry')}
            value={entry}
            onChange={setEntry}
            min={0}
            max={LIMITS.entryPct}
            step={0.05}
          />
          <RangeField
            label={t('params.slider.close')}
            value={close}
            onChange={setClose}
            min={0}
            max={LIMITS.closePct}
            step={0.05}
          />
          <RangeField
            label={t('params.slider.skin')}
            value={skin}
            onChange={setSkin}
            min={0}
            max={LIMITS.leaderSharePct}
            step={1}
          />
          <RangeField
            label={t('params.slider.lock')}
            value={lock}
            onChange={setLock}
            min={0}
            max={LIMITS.lockupDays}
            step={1}
            unit={t('params.daysUnit')}
          />
          <RangeField
            label={t('params.slider.drawdown')}
            value={drawdown}
            onChange={setDrawdown}
            min={DRAWDOWN.min}
            max={DRAWDOWN.max}
            step={1}
          />
          <RangeField
            label={t('params.slider.ret')}
            value={ret}
            onChange={setRet}
            min={RETURN.min}
            max={RETURN.max}
            step={1}
          />
        </div>
        <div
          className={styles.outcome}
          aria-live="polite"
        >
          <h4>{t('params.read')}</h4>
          <p className={styles.readLine}>
            {t('params.line', {
              perf: pct(perf),
              entry: pct(entry),
              close: pct(close),
              lock: lockText,
              stop: stopText,
              skin: pct(skin),
            })}
          </p>
          <h4>{t('params.work', { amount: formatUsdValue(DEPOSIT) })}</h4>
          <dl className={styles.worked}>
            <dt>
              {fees
                ? t('params.rows.platformFee', { pct: pct(platformEntryPct) })
                : t('params.rows.platformFeeLoading')}
            </dt>
            <dd>{money(-result.platformFee)}</dd>
            <dt>{t('params.rows.entryFee')}</dt>
            <dd>{money(-result.entryFee)}</dd>
            <dt>{t('params.rows.atEntry')}</dt>
            <dd>{money(result.atEntry)}</dd>
            <dt>{t('params.rows.grown', { ret: signedPct(ret) })}</dt>
            <dd>{money(result.grown)}</dd>
            <dt>{t('params.rows.perfFee')}</dt>
            <dd>{money(-result.performanceFee)}</dd>
            <dt className={styles.workedNote}>{t('params.rows.perfSplit', { platform: pct(platformSharePct) })}</dt>
            <dd className={styles.workedNote}>
              {money(result.toLeader)} / {money(result.toPlatform)}
            </dd>
            <dt>{t('params.rows.closeFee')}</dt>
            <dd>{money(-result.closeFee)}</dd>
            <dt className={styles.total}>{t('params.rows.receive')}</dt>
            <dd className={clsx(styles.total, result.received >= DEPOSIT ? styles.up : styles.down)}>
              {money(result.received)}
            </dd>
          </dl>
          <p className={styles.assume}>
            {result.performanceFee === 0 ? `${t('params.noFee')} ` : null}
            {t('params.assume')}
          </p>
        </div>
      </div>
    </div>
  );
};

export default TermsPreview;
