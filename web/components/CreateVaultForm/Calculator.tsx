'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { inDollars, leaderYear, OTHERS, othersAt, RESULT, resultAt, type Year } from '@/lib/math/forecast';
import { formatAxisUsd } from '@/lib/utils/chartAxis';
import { formatWholeUsd } from '@/lib/utils/format';

import Block from './Block';
import type { BlockState, Part } from './Settings';
import Tune from './Tune';
import { percent, signedPercent } from './useDraftText';
import YearChart from './YearChart';
import styles from './Calculator.module.scss';

type Props = Pick<Part, 'draft'> & {
  state: BlockState;
  year: Year;
  onYear: (year: Partial<Year>) => void;
};

/**
 * What the vault could bring its leader in a year with the settings above, for a return and an amount of depositors'
 * money of their choice: step by step, so that it is plain what each part is taken from.
 */
const Calculator: React.FC<Props> = ({ draft, state, year, onYear }) => {
  const t = useTranslations('CreateVault');
  const now = leaderYear(draft, year);
  const usd = inDollars(now);
  const loss = now.profit < 0;
  const seed = formatWholeUsd(draft.seedUsdc);
  const income = formatWholeUsd(usd.income, true);
  // Of the depositors' own money; with none of it yet, what a dollar of it would make.
  const theirs = now.others ? now.profit / now.others : now.rate;
  const kept = loss ? theirs : theirs * (1 - draft.performanceFeePct / 100);
  const bring = OTHERS.indexOf(year.others);

  return (
    <Block
      {...state}
      title={t('income.title')}
      row={t('income.row')}
      value={t('income.value', { amount: income })}
    >
      <div className={styles.calculator}>
        <div className={styles.inputs}>
          <Tune
            label={t('income.result')}
            text={signedPercent(year.resultPct)}
            {...RESULT}
            step={1}
            value={year.resultPct}
            tone={year.resultPct < 0 ? 'down' : undefined}
            marks={[RESULT.min, 0, 20, 40, RESULT.max].map((pct) => ({ value: pct, text: signedPercent(pct) }))}
            onChange={(resultPct) => onYear({ resultPct })}
            note={
              draft.liquidityBufferPct && year.resultPct
                ? t('income.cash', { cash: percent(draft.liquidityBufferPct), rate: signedPercent(100 * now.rate) })
                : undefined
            }
          >
            <YearChart
              along={(place) => ({ terms: draft, year: { ...year, resultPct: resultAt(place) } })}
              chosen={(year.resultPct - RESULT.min) / (RESULT.max - RESULT.min)}
            />
          </Tune>
          <Tune
            label={t('income.others')}
            text={formatWholeUsd(year.others)}
            min={0}
            max={OTHERS.length - 1}
            step={1}
            value={bring}
            marks={[0, 10_000, 100_000, 1_000_000].map((money) => ({
              value: OTHERS.indexOf(money),
              text: formatAxisUsd(money),
            }))}
            onChange={(place) => onYear({ others: OTHERS[place] })}
            note={year.others > now.others ? t('income.capped', { room: formatWholeUsd(now.others) }) : undefined}
          >
            <YearChart
              along={(place) => ({ terms: draft, year: { ...year, others: othersAt(place) } })}
              chosen={bring / (OTHERS.length - 1)}
            />
          </Tune>
        </div>

        <div className={styles.result}>
          <dl className={styles.steps}>
            <dt>
              {t(loss ? 'income.loss' : 'income.profit', {
                rate: percent(Math.abs(100 * theirs)),
                money: formatWholeUsd(now.others),
              })}
            </dt>
            <dd>{formatWholeUsd(usd.profit, loss)}</dd>
            <dt data-part="fee">
              {loss ? t('income.noFee') : t('income.fee', { fee: percent(draft.performanceFeePct) })}
            </dt>
            <dd>{formatWholeUsd(usd.fee, true)}</dd>
            <dt>{t('income.platform', { share: percent(100 * year.platformShare) })}</dt>
            <dd>{formatWholeUsd(-usd.platform, true)}</dd>
            <dt data-part={usd.own < 0 ? 'loss' : 'own'}>
              {t(usd.own < 0 ? 'income.ownLoss' : 'income.own', { seed, rate: percent(Math.abs(100 * now.rate)) })}
            </dt>
            <dd>{formatWholeUsd(usd.own, true)}</dd>
            {draft.entryFeePct > 0 ? (
              <>
                <dt data-part="own">{t('income.entry')}</dt>
                <dd>{formatWholeUsd(usd.entry, true)}</dd>
              </>
            ) : null}
          </dl>
          <div className={styles.sum}>
            <h3>{t('income.sum')}</h3>
            <p
              className={clsx(styles.figure, usd.income < 0 && styles.down)}
              aria-live="polite"
            >
              {income}
            </p>
            {draft.seedUsdc > 0 ? (
              <p>{t('income.onOwn', { rate: signedPercent((100 * usd.income) / draft.seedUsdc), seed })}</p>
            ) : null}
            {now.others > 0 ? (
              <p>
                {t(loss ? 'income.theyLose' : 'income.theyKeep', {
                  money: formatWholeUsd(Math.abs(usd.kept)),
                  rate: signedPercent(100 * kept),
                })}
              </p>
            ) : null}
          </div>
        </div>
        <p className={styles.how}>{t('income.how')}</p>
      </div>
    </Block>
  );
};

export default Calculator;
