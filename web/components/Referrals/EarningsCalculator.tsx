'use client';

import React, { useState } from 'react';
import { useTranslations } from 'next-intl';

import { useMarketStats } from '@/lib/hooks/useMarketData';
import {
  EXAMPLE_CASE,
  FEE_KINDS,
  MONTH_SECONDS,
  referralEarnings,
  type FeeKind,
  type ReferralCase,
  type ReferralTerms,
} from '@/lib/referrals/earnings';
import {
  formatBps,
  formatCoinAmount,
  formatDuration,
  formatPpm,
  formatUsdValue,
  formatWholeUsd,
} from '@/lib/utils/format';
import RangeField from '@/ui/Range/RangeField';
import Tag from '@/ui/Tag/Tag';

import EarningsChart from './EarningsChart';
import styles from './Referrals.module.scss';

/** What each fee kind reaches the referrer as. */
const PAID_IN: Record<FeeKind, 'shares' | 'hype' | 'usdc'> = {
  performance: 'shares',
  trading: 'shares',
  creation: 'hype',
  entry: 'usdc',
};

type Props = {
  /** The platform's terms as read now; null while reading (the calculator waits: nothing here is a guess). */
  terms: ReferralTerms | null;
};

/**
 * What a code would bring its owner over one binding, for an example of their choice (lib/referrals/earnings): the
 * sum first, then the inputs on sliders (ui/Range), a row per fee kind with its working, and the months in dots.
 * Every rate is the contracts' own, read live and listed under the table. The depositors are counted from the
 * audience (followers × the percent who deposit); there is no count of them to edit apart from those two.
 */
const EarningsCalculator: React.FC<Props> = ({ terms }) => {
  const t = useTranslations('Referrals');
  const [example, setExample] = useState<Omit<ReferralCase, 'hypeUsd'>>(EXAMPLE_CASE);
  const [hypeSet, setHypeSet] = useState<number | null>(null);
  // The HYPE price as the create form reads it (its mark price on Hyperliquid), to the ten cents, until one is set.
  const hypeLive = useMarketStats('HYPE', 'perp');
  const hypeUsd = hypeSet ?? (hypeLive ? Math.round(hypeLive.markPx * 10) / 10 : null);
  const set = (part: Partial<typeof example>) => setExample((now) => ({ ...now, ...part }));

  if (!terms) return <p className={styles.note}>{t('calc.reading')}</p>;

  const earnings = referralEarnings(terms, { ...example, hypeUsd });
  const { steps } = earnings;
  const duration = formatDuration(terms.durationSeconds);
  // The sum reads "a year" when the binding is one (365 days, the mainnet term); otherwise it names the binding.
  const yearly = terms.durationSeconds === 12 * MONTH_SECONDS;
  const hype = (amount: number) => formatCoinAmount(amount, 4);
  const how: Record<FeeKind, string> = {
    performance:
      steps.profit > 0
        ? t('calc.performanceHow', {
            share: formatBps(terms.perfShareBps),
            platform: formatBps(terms.platformFeeShareBps),
            fee: `${example.performanceFeePct}%`,
            profit: formatWholeUsd(steps.profit),
          })
        : t('calc.performanceLoss'),
    trading: t('calc.tradingHow', {
      share: formatBps(terms.tradeShareBps),
      rate: formatBps(terms.platformTradeFeeBps),
      part: `${example.leaderSharePct}%`,
      volume: formatWholeUsd(example.monthlyVolumeUsd),
      duration,
    }),
    creation:
      hypeUsd === null
        ? t('calc.creationHowNoPrice', { share: formatBps(terms.creationShareBps), fee: hype(terms.creationFeeHype) })
        : t('calc.creationHow', {
            share: formatBps(terms.creationShareBps),
            fee: hype(terms.creationFeeHype),
            price: formatUsdValue(hypeUsd),
          }),
    entry: steps.holiday
      ? t('calc.entryHoliday', {
          holiday: formatDuration(terms.discountSeconds),
          deposit: formatWholeUsd(example.depositUsd),
          part: formatUsdValue(steps.laterDepositPart),
        })
      : t('calc.entryHow', {
          share: formatBps(terms.entryShareBps),
          rate: formatPpm(terms.platformEntryFeePpm),
          money: formatWholeUsd(earnings.depositors * example.depositUsd),
        }),
  };
  // The parameters as a table: one line for the four shares when they are the same, as they are set now.
  const shares = [terms.creationShareBps, terms.entryShareBps, terms.perfShareBps, terms.tradeShareBps];
  const params: [string, string][] = [
    ...(new Set(shares).size === 1
      ? [[t('calc.params.share'), formatBps(shares[0])] as [string, string]]
      : ([
          [t('calc.params.shareCreation'), formatBps(terms.creationShareBps)],
          [t('calc.params.shareEntry'), formatBps(terms.entryShareBps)],
          [t('calc.params.sharePerf'), formatBps(terms.perfShareBps)],
          [t('calc.params.shareTrade'), formatBps(terms.tradeShareBps)],
        ] as [string, string][])),
    [t('calc.params.binding'), duration],
    [t('calc.params.holiday'), formatDuration(terms.discountSeconds)],
    [t('calc.params.entryFee'), formatPpm(terms.platformEntryFeePpm)],
    [t('calc.params.platformShare'), formatBps(terms.platformFeeShareBps)],
    [t('calc.params.tradeFee'), formatBps(terms.platformTradeFeeBps)],
    [t('calc.params.creationFee'), t('calc.inHype', { amount: hype(terms.creationFeeHype) })],
  ];
  const amount = (kind: FeeKind) =>
    kind === 'creation' && hypeUsd === null
      ? t('calc.inHype', { amount: hype(earnings.creationHype) })
      : formatUsdValue(earnings.byKind[kind]);

  return (
    <div className={styles.calculator}>
      <div className={styles.headline}>
        <p
          className={styles.figure}
          aria-live="polite"
        >
          {formatWholeUsd(earnings.total)}
          <span>{yearly ? t('calc.perYear') : t('calc.total', { duration })}</span>
        </p>
        <p>
          {t('calc.split', {
            depositors: formatWholeUsd(earnings.byKind.performance + earnings.byKind.entry),
            leaders: formatWholeUsd(earnings.byKind.trading + earnings.byKind.creation),
          })}{' '}
          {t('calc.totalNote')}
        </p>
      </div>

      <div className={styles.inputs}>
        <fieldset>
          <legend>{t('calc.example', { followers: formatCoinAmount(example.followers || 0, 0) })}</legend>
          <RangeField
            label={t('calc.followers')}
            value={example.followers}
            onChange={(followers) => set({ followers })}
            min={0}
            max={5_000_000}
            step={1_000}
            unit=""
          />
          <RangeField
            label={t('calc.rate')}
            value={example.depositRatePct}
            onChange={(depositRatePct) => set({ depositRatePct })}
            min={0}
            max={5}
            step={0.1}
          />
        </fieldset>
        <fieldset>
          <legend>{t('calc.depositors', { count: formatCoinAmount(earnings.depositors, 0) })}</legend>
          <RangeField
            label={t('calc.deposit')}
            value={example.depositUsd}
            onChange={(depositUsd) => set({ depositUsd })}
            min={0}
            max={100_000}
            step={500}
            unit=""
            format={formatWholeUsd}
          />
          <RangeField
            label={t('calc.return')}
            value={example.returnPct}
            onChange={(returnPct) => set({ returnPct })}
            min={-50}
            max={100}
            step={1}
          />
          <RangeField
            label={t('calc.fee')}
            value={example.performanceFeePct}
            onChange={(performanceFeePct) => set({ performanceFeePct })}
            min={0}
            max={50}
            step={1}
          />
        </fieldset>
        <fieldset>
          <legend>{t('calc.leaders')}</legend>
          <RangeField
            label={t('calc.leaderCount')}
            value={example.leaders}
            onChange={(leaders) => set({ leaders })}
            min={0}
            max={200}
            step={1}
            unit=""
          />
          <RangeField
            label={t('calc.volume')}
            value={example.monthlyVolumeUsd}
            onChange={(monthlyVolumeUsd) => set({ monthlyVolumeUsd })}
            min={0}
            max={100_000_000}
            step={500_000}
            unit=""
            format={formatWholeUsd}
          />
          <RangeField
            label={t('calc.leaderShare')}
            value={example.leaderSharePct}
            onChange={(leaderSharePct) => set({ leaderSharePct })}
            min={0}
            max={100}
            step={1}
          />
          {hypeUsd === null ? (
            <p className={styles.note}>{t('calc.hypeReading')}</p>
          ) : (
            <RangeField
              label={t('calc.hype')}
              value={hypeUsd}
              onChange={setHypeSet}
              min={0}
              max={300}
              step={0.5}
              unit=""
              format={formatUsdValue}
            />
          )}
        </fieldset>
      </div>

      <div className={styles.result}>
        <table className={styles.breakdown}>
          <thead>
            <tr>
              <th>{t('calc.colFee')}</th>
              <th className={styles.n}>{t('calc.colOver', { duration })}</th>
            </tr>
          </thead>
          <tbody>
            {FEE_KINDS.map((kind) => (
              <tr key={kind}>
                <td data-part={kind}>
                  <span className={styles.kind}>
                    {t(`calc.kind.${kind}`)}
                    <Tag variant="term">{t(`calc.paid.${PAID_IN[kind]}`)}</Tag>
                  </span>
                  <small>{how[kind]}</small>
                </td>
                <td className={styles.num}>{amount(kind)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <EarningsChart
          earnings={earnings}
          startText={t('calc.chartStart')}
          endText={t('calc.chartEnd', { duration })}
        />
      </div>

      <dl className={styles.params}>
        {params.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p className={styles.note}>{t('calc.how')}</p>
    </div>
  );
};

export default EarningsCalculator;
