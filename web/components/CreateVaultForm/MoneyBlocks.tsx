'use client';

import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatUnits } from 'viem';

import { formatUsdValue, USDC_DECIMALS } from '@/lib/utils/format';
import Range from '@/ui/Range/Range';

import Block from './Block';
import { changedTerms, feeSplit, readAmount, TERM_KEYS, termOptions, usualTerm } from './draft';
import { spotId } from './pointTo';
import type { BlockState, Part } from './Settings';
import { percent, usdcAmount } from './useDraftText';
import styles from './Block.module.scss';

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
  const parts = ['depositor', 'leader', 'platform'] as const;
  // Whole dollars unless there are cents.
  const usd = (value: number) => formatUsdValue(value).replace(/\.00$/, '');

  return (
    <Block
      {...state}
      title={t('fee.title')}
      row={t('fee.row')}
      value={text.rows.fee}
    >
      <p className={styles.fee}>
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
        onChange={(performanceFeePct) => set({ performanceFeePct })}
      />
      <div className={styles.split}>
        <span>{t('fee.of')}</span>
        <div aria-hidden="true">
          {parts.map((part) => (
            <i
              key={part}
              data-part={part}
              style={{ flexGrow: split[part] }}
            />
          ))}
        </div>
        <ul>
          {parts.map((part) => (
            <li
              key={part}
              data-part={part}
            >
              {t(`fee.${part}`)} <b>{usd(split[part])}</b>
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

/** The terms most vaults leave alone. */
export const TermsBlock: React.FC<Part & { state: BlockState }> = ({ draft, set, limit, text, state }) => {
  const t = useTranslations('CreateVault');
  const changed = changedTerms(draft, limit).length;

  return (
    <Block
      {...state}
      folds
      title={t('terms.title')}
      row={t('terms.title')}
      value={changed ? t('terms.changed', { count: changed }) : t('terms.usual')}
    >
      {TERM_KEYS.map((key) => (
        <div
          key={key}
          className={styles.term}
        >
          <label htmlFor={spotId(key)}>
            {t(`terms.${key}.title`)}
            <small>{t(`terms.${key}.note`)}</small>
          </label>
          <select
            id={spotId(key)}
            value={draft[key]}
            data-changed={draft[key] !== usualTerm(key, limit) || undefined}
            onChange={(event) => set({ [key]: Number(event.target.value) })}
          >
            {termOptions(key, draft[key], limit).map((value) => (
              <option
                key={value}
                value={value}
              >
                {value === 0 ? t('terms.none') : key === 'lockupHours' ? text.time(value) : percent(value)}
              </option>
            ))}
          </select>
        </div>
      ))}
    </Block>
  );
};
