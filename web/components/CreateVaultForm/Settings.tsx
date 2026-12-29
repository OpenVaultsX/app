'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { firstMissing, stopPct, type BlockKey, type Missing } from '@/lib/create/draft';
import type { Limits } from '@/lib/create/formMath';
import { pointTo } from '@/lib/create/pointTo';
import type { MarketRowStats } from '@/lib/hooks/useMarketData';
import { EXAMPLE, inDollars, leaderYear, type Year } from '@/lib/math/forecast';
import type { Market } from '@/lib/types/market';
import { EXPOSURE_NONE_X, TradingMode, type CreateDraft } from '@/lib/types/vault';
import { formatWholeUsd } from '@/lib/utils/format';
import Button from '@/ui/Button/Button';

import Calculator from './Calculator';
import Customization from './Customization';
import { FeeBlock, ReferralBlock, SeedBlock } from './MoneyBlocks';
import NameHero from './NameHero';
import { KeyBlock, KindBlock, MarketsBlock, RiskBlock, StopBlock } from './TradingBlocks';
import type { MarketLists } from './useCreateDraft';
import { percent, signedPercent, usdcAmount, type DraftText } from './useDraftText';
import styles from './CreateVaultForm.module.scss';

/** What every part of the settings works with. */
export type Part = {
  draft: CreateDraft;
  set: (patch: Partial<CreateDraft>) => void;
  limit: Limits;
  text: DraftText;
};

/** Which block it is and whether a phone shows it opened. */
export type BlockState = { at: BlockKey; open: boolean; onOpen: (open: boolean) => void };

/** The dialog of the leader's own market list and what it lists. */
export type Picking = {
  open: boolean;
  setOpen: (open: boolean) => void;
  markets: readonly Market[];
  stats: ReadonlyMap<string, MarketRowStats>;
  allowedSpots: ReadonlyMap<number, number>;
  allowedHip3: ReadonlySet<number>;
};

/** What creating costs besides the deposit, in dollars once the price is known: "about $3.50" and "$3.50". */
export type Cost = { text: string; short: string };

/** Where the leader is sent: a block, or a field that is missing. A new object each time, so twice in a row works. */
export type Spot = { to: BlockKey | Missing };

const BLOCK_OF: Partial<Record<Missing, BlockKey>> = { symbol: 'name' };

type Props = Part & {
  seed: Address | undefined;
  lists: MarketLists;
  picking: Picking;
  /** The platform's part of the leader's fee, 0 to 1. */
  platformShare: number;
  balance: bigint | undefined;
  /** The referral code as typed is also kept for this browser (the link's code is let go of when it is cleared). */
  onCode: (code: string) => void;
  cost: Cost;
  /** The same in HYPE, which is what is sent. */
  hype: string;
  spot: Spot | null;
  onSpot: (spot: Spot) => void;
  /** The leader has seen the review and came back to change something. */
  returning: boolean;
  onReview: () => void;
};

/**
 * The first screen: every setting on one page, each with a value that works, so only the name is asked for. The main
 * button always says what comes next: the thing still missing, which it leads to, or the review.
 */
const Settings: React.FC<Props> = (props) => {
  const { draft, set, limit, text, seed, spot, onSpot, returning, onReview, cost, hype } = props;
  const t = useTranslations('CreateVault');
  // The calculator is no setting to pass by: a phone shows it open.
  const [open, setOpen] = useState<Partial<Record<BlockKey | Missing, boolean>>>({ income: true });
  const [example, setExample] = useState(EXAMPLE);
  const year: Year = { ...example, platformShare: props.platformShare };
  const part: Part = { draft, set, limit, text };
  const block = (at: BlockKey): { state: BlockState } => ({
    state: { at, open: open[at] ?? false, onOpen: (next) => setOpen((now) => ({ ...now, [at]: next })) },
  });

  // Opened first and pointed at once that shows: a folded part has nothing to put the cursor in.
  const pointed = useRef<Spot | null>(null);
  useEffect(() => {
    if (!spot || pointed.current === spot) return;
    if (!open[spot.to]) return setOpen((now) => ({ ...now, [spot.to]: true }));
    pointed.current = spot;
    pointTo(spot.to);
  }, [spot, open]);

  const strict = draft.mode === TradingMode.Strict;
  const missing = firstMissing(draft, limit);
  const main = missing ? (
    <Button
      theme="secondary"
      className={styles.todo}
      onClick={() => onSpot({ to: missing === 'symbol' ? missing : (BLOCK_OF[missing] ?? missing) })}
    >
      {t(`next.${missing}`, { min: usdcAmount(limit.seed) })}
    </Button>
  ) : (
    <Button
      className={styles.main}
      onClick={onReview}
    >
      {t(returning ? 'next.back' : 'next.review')}
    </Button>
  );

  const name = draft.name.trim() || t('short.unnamed');
  const b = (chunks: React.ReactNode) => <b>{chunks}</b>;
  const stop = stopPct(draft.maxDrawdownPct);

  return (
    <>
      <div className={styles.columns}>
        <div className={styles.settings}>
          <NameHero
            {...part}
            seed={seed}
          />
          <p className={styles.lead}>{t('lead')}</p>
          <KindBlock {...part} />
          {strict ? (
            <>
              <MarketsBlock
                {...part}
                {...block('markets')}
                lists={props.lists}
                picking={props.picking}
              />
              <RiskBlock
                {...part}
                {...block('risk')}
              />
            </>
          ) : (
            <>
              <KeyBlock
                {...part}
                {...block('key')}
              />
              <StopBlock
                {...part}
                {...block('stop')}
              />
            </>
          )}
          <Customization
            {...part}
            {...block('terms')}
            year={year}
            onYear={() => onSpot({ to: 'income' })}
          />
          <FeeBlock
            {...part}
            {...block('fee')}
            platformShare={props.platformShare}
          />
          <SeedBlock
            {...part}
            {...block('seed')}
            balance={props.balance}
          />
          <ReferralBlock
            {...part}
            {...block('referral')}
            onCode={props.onCode}
          />
          <Calculator
            {...block('income')}
            draft={draft}
            year={year}
            onYear={(next) => setExample((now) => ({ ...now, ...next }))}
          />
        </div>

        <aside className={styles.side}>
          <h2>{t('short.title')}</h2>
          <p className={styles.short}>
            {strict
              ? draft.maxExposureX < EXPOSURE_NONE_X
                ? t.rich('short.strict', { b, name, count: draft.markets.length, x: draft.maxExposureX })
                : t.rich('short.strictNoCap', { b, name, count: draft.markets.length })
              : t.rich('short.agent', { b, name })}{' '}
            {draft.performanceFeePct
              ? t.rich('short.fee', { b, seed: usdcAmount(draft.seedUsdc), fee: percent(draft.performanceFeePct) })
              : t.rich('short.noFee', { b, seed: usdcAmount(draft.seedUsdc) })}{' '}
            {draft.lockupHours
              ? t.rich('short.leaveLater', { b, time: text.time(draft.lockupHours) })
              : t.rich('short.leave', { b })}
            {stop ? <> {t.rich('short.stop', { b, stop: percent(stop) })}</> : null}
          </p>
          <dl className={styles.money}>
            <div>
              <dt>
                {t('cost.deposit')}
                <small>{t('cost.depositNote')}</small>
              </dt>
              <dd>{text.rows.seed}</dd>
            </div>
            <div>
              <dt>
                {t('cost.creating')}
                <small>{t('cost.creatingNote', { hype })}</small>
              </dt>
              <dd>{cost.text}</dd>
            </div>
            <div className={styles.beside}>
              <dt>
                {t('income.sum')}
                <small>
                  {t('income.if', { rate: signedPercent(year.resultPct), money: formatWholeUsd(year.others) })}{' '}
                  <button
                    type="button"
                    onClick={() => onSpot({ to: 'income' })}
                  >
                    {t('income.open')}
                  </button>
                </small>
              </dt>
              <dd>{formatWholeUsd(inDollars(leaderYear(draft, year)).income, true)}</dd>
            </div>
          </dl>
          <div className={styles.wideOnly}>{main}</div>
          <p className={styles.after}>{t('next.note')}</p>
        </aside>
      </div>

      <div className={styles.bar}>
        <p>
          {text.rows.seed}
          <small>{t('next.bar', { cost: cost.short })}</small>
        </p>
        {main}
      </div>
    </>
  );
};

export default Settings;
