'use client';

import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatUnits } from 'viem';

import ReferralCodeField from '@/components/Referrals/ReferralCodeField';
import { feeSplit, readAmount } from '@/lib/create/draft';
import { spotId } from '@/lib/create/pointTo';
import { formatUsdValue, USDC_DECIMALS } from '@/lib/utils/format';
import DotSplit from '@/ui/DotBar/DotSplit';
import Range from '@/ui/Range/Range';

import Block from './Block';
import type { BlockState, Part } from './Settings';
import { percent, usdcAmount } from './useDraftText';
import styles from './Block.module.scss';

const PARTS = ['depositor', 'leader', 'platform'] as const;
const PART_COLOUR = { depositor: '--app-faint', leader: '--color-accent', platform: '--color-info' };

/** The leader's fee on profit, and who gets what of a round profit. */
export const FeeBlock: React.FC<Part & { state: BlockState; platformShare: number }> = ({
  draft,
  set,
  limit,
  text,
  state,
  platformShare,
}) => {
  const t = useTranslations('CreateVault');
  const fee = draft.performanceFeePct;
  const split = feeSplit(fee, platformShare);

  return (
    <Block
      {...state}
      title={t('fee.title')}
      row={t('fee.row')}
      value={text.rows.fee}
    >
      <p className={styles.figure}>
        <b>{percent(fee)}</b> {t('fee.note')}
      </p>
      <Range
        id={spotId('fee-range')}
        label={t('fee.row')}
        text={`${percent(fee)} ${t('fee.note')}`}
        min={0}
        max={limit.performance}
        step={1}
        value={fee}
        marks={[0, 10, 20, 30, 40]
          .filter((mark) => mark < limit.performance)
          .concat(limit.performance)
          .map((mark) => ({ value: mark, text: percent(mark) }))}
        onChange={(performanceFeePct) => set({ performanceFeePct })}
      />
      <div className={styles.split}>
        <span>{t('fee.of')}</span>
        <DotSplit parts={PARTS.map((part) => ({ value: split[part], colour: PART_COLOUR[part] }))} />
        <ul>
          {PARTS.map((part) => (
            <li
              key={part}
              data-part={part}
            >
              {t(`fee.${part}`)} <b>{formatUsdValue(split[part])}</b>
            </li>
          ))}
        </ul>
      </div>
    </Block>
  );
};

const QUICK = [100, 1000, 5000];

/** The leader's own first deposit. */
export const SeedBlock: React.FC<Part & { state: BlockState; balance: bigint | undefined }> = ({
  draft,
  set,
  limit,
  text,
  state,
  balance,
}) => {
  const t = useTranslations('CreateVault');
  // What is being typed, as typed; otherwise the amount as the form writes it.
  const [typed, setTyped] = useState<string | null>(null);
  const inWallet = balance === undefined ? undefined : Number(formatUnits(balance, USDC_DECIMALS));
  const most = Math.floor(inWallet ?? 0);
  const short = draft.seedUsdc < limit.seed;
  const quick = QUICK.filter((amount) => amount >= limit.seed);

  return (
    <Block
      {...state}
      title={t('seed.title')}
      row={t('seed.row')}
      value={text.rows.seed}
      asks={short}
    >
      <div className={styles.seed}>
        <label className={styles.amount}>
          <input
            data-first
            inputMode="decimal"
            autoComplete="off"
            enterKeyHint="done"
            aria-label={t('seed.row')}
            value={typed ?? usdcAmount(draft.seedUsdc)}
            onChange={(event) => {
              setTyped(event.target.value.replace(/[^\d.,\s]/g, ''));
              set({ seedUsdc: readAmount(event.target.value) });
            }}
            onBlur={() => setTyped(null)}
            onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
          />
          USDC
        </label>
        <div className={styles.quick}>
          {quick.map((amount) => (
            <button
              key={amount}
              type="button"
              onClick={() => set({ seedUsdc: amount })}
            >
              {usdcAmount(amount)}
            </button>
          ))}
          {most >= limit.seed ? (
            <button
              type="button"
              onClick={() => set({ seedUsdc: most })}
            >
              {t('seed.max')}
            </button>
          ) : null}
        </div>
      </div>
      <p className={styles.note}>
        {short ? <span className={styles.warn}>{t('seed.min', { min: usdcAmount(limit.seed) })} </span> : null}
        {inWallet === undefined
          ? null
          : `${t('seed.wallet', { amount: usdcAmount(Math.floor(inWallet * 100) / 100) })}. `}
        {t('seed.note')}
      </p>
    </Block>
  );
};

/**
 * The code of whoever sent the leader here (ReferralCapture keeps it from the link; the leader may edit or clear it):
 * its owner is paid out of the platform's share of the vault's fees. The leader pays the same with or without one.
 */
export const ReferralBlock: React.FC<Part & { state: BlockState; onCode: (code: string) => void }> = ({
  draft,
  set,
  state,
  onCode,
}) => {
  const t = useTranslations('CreateVault');
  return (
    <Block
      {...state}
      title={t('referral.title')}
      row={t('referral.row')}
      value={draft.referralCode || t('referral.none')}
    >
      <ReferralCodeField
        id={spotId('referral-code')}
        value={draft.referralCode}
        onChange={(code) => {
          set({ referralCode: code });
          onCode(code);
        }}
        emptyHint={t('referral.hint')}
      />
      <p className={styles.note}>{t('referral.note')}</p>
    </Block>
  );
};
