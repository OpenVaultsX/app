'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import {
  changedTerms,
  lockupStop,
  lockupStops,
  MORE_TERM_KEYS,
  TERM_KEYS,
  TERMS,
  termMarks,
  usualTerm,
  type TermKey,
} from '@/lib/create/draft';
import { ranges } from '@/lib/create/formMath';
import { spotId } from '@/lib/create/pointTo';
import { inDollars, leaderYear, roomForOthers, type Year } from '@/lib/math/forecast';
import type { CreateDraft } from '@/lib/types/vault';
import { DATE_LOCALE, formatUsdValue, formatWholeUsd } from '@/lib/utils/format';
import Tag from '@/ui/Tag/Tag';

import Block from './Block';
import block from './Block.module.scss';
import type { BlockState, Part } from './Settings';
import Tune from './Tune';
import { percent, signedPercent } from './useDraftText';
import YearChart from './YearChart';
import styles from './Customization.module.scss';

const HOUR = 3_600_000;

type Props = Part & {
  state: BlockState;
  /** What the calculator is set to: the terms are weighed for the same year. */
  year: Year;
  /** Leads to the calculator. */
  onYear: () => void;
};

/** The terms most vaults leave alone, each on a slider that says what it means at its value and what it does to the
 *  leader's income. */
const Customization: React.FC<Props> = ({ draft, set, limit, text, state, year, onYear }) => {
  const t = useTranslations('CreateVault');
  const now = leaderYear(draft, year);
  const income = (terms: Partial<CreateDraft>) => inDollars(leaderYear({ ...draft, ...terms }, year)).income;
  const changed = changedTerms(draft, limit);

  const room = roomForOthers(draft.seedUsdc, draft.minLeaderSharePct);
  const value = (key: TermKey, at: number) =>
    at === 0 ? t('terms.none') : key === 'lockupHours' ? text.time(at) : percent(at);
  const of1000 = (pct: number) => formatUsdValue(10 * pct);

  const notes: Record<TermKey, string> = {
    minLeaderSharePct: draft.minLeaderSharePct
      ? t('terms.minLeaderSharePct.on', { room: formatWholeUsd(room), share: percent(draft.minLeaderSharePct) })
      : t('terms.minLeaderSharePct.off'),
    liquidityBufferPct: draft.liquidityBufferPct
      ? t('terms.liquidityBufferPct.on', {
          cash: formatWholeUsd(((draft.seedUsdc + now.others) * draft.liquidityBufferPct) / 100),
          all: formatWholeUsd(draft.seedUsdc + now.others),
        })
      : t('terms.liquidityBufferPct.off'),
    lockupHours: draft.lockupHours
      ? t('terms.lockupHours.on', {
          date: new Date(Date.now() + draft.lockupHours * HOUR).toLocaleString(DATE_LOCALE, {
            weekday: 'short',
            day: 'numeric',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
          }),
        })
      : t('terms.lockupHours.off'),
    entryFeePct: draft.entryFeePct
      ? t('terms.entryFeePct.on', { fee: of1000(draft.entryFeePct) })
      : t('terms.entryFeePct.off'),
    closeFeePct: draft.closeFeePct
      ? t('terms.closeFeePct.on', { fee: of1000(draft.closeFeePct) })
      : t('terms.closeFeePct.off'),
  };

  /** Where each term's slider stands and what it sets. The lock-up moves through its stops (an hour to a week), the
   *  others along their own values. */
  const stops = lockupStops(limit);
  const scale = (key: TermKey) => {
    const mark = (at: number) => ({
      text: key === 'lockupHours' ? (at ? text.time(at) : '0') : percent(at),
      value: key === 'lockupHours' ? lockupStop(stops, at) : at,
    });
    const marks = termMarks(key, limit).map(mark);
    return key === 'lockupHours'
      ? {
          min: 0,
          max: stops.length - 1,
          step: TERMS[key].step,
          value: lockupStop(stops, draft[key]),
          marks,
          onChange: (at: number) => set({ [key]: stops[at] }),
        }
      : {
          ...ranges(limit)[key],
          step: TERMS[key].step,
          value: draft[key],
          marks,
          onChange: (next: number) => set({ [key]: next }),
        };
  };

  /** What one term takes from the leader's year or adds to it, next to its usual value. */
  const effect = (key: TermKey) => {
    const change = income({}) - income({ [key]: usualTerm(key, limit) });
    return change ? (
      <small className={clsx(styles.effect, change > 0 ? styles.more : styles.less)}>
        {t('income.value', { amount: formatWholeUsd(change, true) })}
      </small>
    ) : null;
  };

  /** The income at every value of a term, lit up to the one it is set to or, for a glimpse, throughout. */
  const chart = (key: TermKey, glimpse = false) => {
    const { min, max } = ranges(limit)[key];
    return (
      <YearChart
        low
        along={(place) => ({ terms: { ...draft, [key]: min + place * (max - min) }, year })}
        chosen={glimpse ? 1 : max > min ? (draft[key] - min) / (max - min) : 0}
      />
    );
  };
  /** It stands on the sliders of the two terms that move the income much. */
  const picture = (key: TermKey) =>
    key === 'minLeaderSharePct' || key === 'liquidityBufferPct'
      ? { over: t('income.caption', { amount: formatWholeUsd(income({}), true) }), children: chart(key) }
      : null;

  return (
    <Block
      {...state}
      title={t('terms.title')}
      row={t('terms.title')}
      value={changed.length ? t('terms.changed', { count: changed.length }) : t('terms.usual')}
      closed={
        <>
          <span className={styles.about}>{t('terms.about')}</span>
          <span className={styles.glimpse}>
            {t('terms.glimpse')}
            {chart('minLeaderSharePct', true)}
          </span>
          <span className={styles.tags}>
            {TERM_KEYS.map((key) => (
              <Tag
                key={key}
                variant="term"
                on={changed.includes(key)}
              >
                {text.terms[key]}
              </Tag>
            ))}
          </span>
        </>
      }
    >
      <p className={styles.about}>
        {t.rich('terms.counted', {
          rate: signedPercent(year.resultPct),
          money: formatWholeUsd(year.others),
          link: (chunks) => (
            <button
              type="button"
              className={styles.link}
              onClick={onYear}
            >
              {chunks}
            </button>
          ),
        })}
      </p>
      <div className={styles.terms}>
        {TERM_KEYS.map((key) => (
          <Tune
            key={key}
            id={spotId(key)}
            label={t(`terms.${key}.title`)}
            text={value(key, draft[key])}
            {...scale(key)}
            effect={effect(key)}
            note={notes[key]}
            {...picture(key)}
          />
        ))}
      </div>
      <details
        className={block.fine}
        open={MORE_TERM_KEYS.some((key) => changed.includes(key)) || undefined}
      >
        <summary>
          {t('terms.more')}
          <span
            className={block.chevron}
            aria-hidden="true"
          />
        </summary>
        <div className={styles.terms}>
          {MORE_TERM_KEYS.map((key) => (
            <Tune
              key={key}
              id={spotId(key)}
              label={t(`terms.${key}.title`)}
              text={value(key, draft[key])}
              {...scale(key)}
              effect={effect(key)}
              note={notes[key]}
            />
          ))}
        </div>
      </details>
    </Block>
  );
};

export default Customization;
