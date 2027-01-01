'use client';

import React, { useMemo, useRef } from 'react';
import { useTranslations } from 'next-intl';

import {
  drawdownPct,
  EMPTY_DRAFT,
  MAJORS,
  perpCount,
  RISK_KEYS,
  riskLimits,
  stopPct,
  TOP_MARKETS,
} from '@/lib/create/draft';
import { vaultConstants } from '@/lib/contracts/generated/constants';
import { planTransactions } from '@/lib/create/draftPlan';
import { exposureLevel, ranges } from '@/lib/create/formMath';
import { spotId } from '@/lib/create/pointTo';
import { coinIconNames } from '@/lib/hyperliquid/coinIcon';
import {
  DRAWDOWN_MIN_PCT,
  DRAWDOWN_PEAK_MAX_PCT,
  EXPOSURE_NONE_X,
  TradingMode,
  type CreateDraft,
  type MarketList,
} from '@/lib/types/vault';
import Choice, { Choices } from '@/ui/Choice/Choice';
import CoinIcon from '@/ui/CoinIcon/CoinIcon';
import DotBar from '@/ui/DotBar/DotBar';
import Input from '@/ui/Input/Input';
import Range from '@/ui/Range/Range';

import Block from './Block';
import MarketsDialog from './MarketsDialog';
import ModeCompare from './ModeCompare';
import type { BlockState, Part, Picking } from './Settings';
import Tune from './Tune';
import { planOf } from '@/lib/create/confirmations';
import type { MarketLists } from './useCreateDraft';
import { percent } from './useDraftText';
import styles from './Block.module.scss';

const inPercent = (value: number) => ({ value, text: percent(value) });
const riskTone = (x: number) => (exposureLevel(x) > 2 ? 'warn' : 'accent');

const ofKind = ({ maxDrawdownPct, ownKey, initialAgent }: CreateDraft) => ({ maxDrawdownPct, ownKey, initialAgent });

/** Public vault or API vault, asked as what the leader wants to do. */
export const KindBlock: React.FC<Part> = ({ draft, set }) => {
  const t = useTranslations('CreateVault');
  // What the other kind is set to: the two offer different emergency stops, and only an API vault has a key.
  const other = useRef(ofKind(EMPTY_DRAFT));
  const pick = (mode: TradingMode) => {
    if (mode === draft.mode) return;
    set({ mode, ...other.current });
    other.current = ofKind(draft);
  };

  return (
    <Block
      at="kind"
      title={t('kind.title')}
    >
      <Choices
        label={t('kind.title')}
        wide
      >
        <Choice
          name="kind"
          checked={draft.mode === TradingMode.Strict}
          onPick={() => pick(TradingMode.Strict)}
          title={t('kind.strict')}
          note={t('kind.strictNote')}
          last={t('kind.strictPace')}
        />
        <Choice
          name="kind"
          checked={draft.mode === TradingMode.Agent}
          onPick={() => pick(TradingMode.Agent)}
          title={t('kind.agent')}
          note={t('kind.agentNote')}
          last={t('kind.agentPace')}
        />
      </Choices>
      <ModeCompare
        current={draft.mode}
        onPick={pick}
      />
    </Block>
  );
};

/** A Public vault's markets: a ready-made list, or one ticked in a dialog. */
export const MarketsBlock: React.FC<Part & { state: BlockState; lists: MarketLists; picking: Picking }> = ({
  draft,
  set,
  text,
  state,
  lists,
  picking,
}) => {
  const t = useTranslations('CreateVault');
  const before = useRef<MarketList>('top');
  const take = (marketList: MarketList) =>
    set({ marketList, markets: (marketList === 'own' ? draft.ownMarkets : lists[marketList]) ?? [] });
  const { markets, allowedSpots } = picking;
  const icons = useMemo(() => coinIconNames(markets, allowedSpots), [markets, allowedSpots]);
  const shown = text.tickers.slice(0, 8);
  // A list longer than the creation holds is set up in more transactions: a quiet line, never a cap.
  const plan = planOf(draft);
  const split = plan?.batches.length ? planTransactions(plan) : 0;

  return (
    <Block
      {...state}
      title={t('markets.title')}
      row={t('markets.row')}
      value={text.rows.markets}
      asks={draft.markets.length === 0}
    >
      <Choices label={t('markets.title')}>
        <Choice
          name="markets"
          checked={draft.marketList === 'top'}
          onPick={() => take('top')}
          title={t('markets.top', { count: TOP_MARKETS })}
          note={t('markets.topNote')}
        />
        <Choice
          name="markets"
          checked={draft.marketList === 'majors'}
          onPick={() => take('majors')}
          title={t('markets.majors')}
          note={MAJORS.join(', ')}
        />
        <Choice
          name="markets"
          checked={draft.marketList === 'own'}
          onPick={() => {
            if (draft.marketList !== 'own') before.current = draft.marketList;
            take('own');
            picking.setOpen(true);
          }}
          title={t('markets.own')}
          note={
            draft.ownMarkets.length
              ? t('markets.ownEdit', { count: draft.ownMarkets.length })
              : t('markets.ownPick', { count: perpCount(picking.markets) })
          }
        />
      </Choices>
      <p className={styles.tickers}>
        {shown.length ? (
          <>
            {shown.map((ticker, i) => (
              <span key={ticker}>
                <CoinIcon names={icons.get(draft.markets[i]) ?? []} />
                {ticker}
              </span>
            ))}
            {text.tickers.length > shown.length ? (
              <span>{t('markets.more', { count: text.tickers.length - shown.length })}</span>
            ) : null}
          </>
        ) : (
          t(draft.marketList === 'own' ? 'markets.empty' : 'markets.reading')
        )}
      </p>
      <p className={styles.note}>
        {t('markets.note')} {t('markets.spotCap', { max: Number(vaultConstants.MAX_TRACKED_SPOTS) })}{' '}
        {split ? t('markets.split', { count: split }) : null}
      </p>
      <MarketsDialog
        {...picking}
        selected={draft.ownMarkets}
        onChange={(ownMarkets) => set({ ownMarkets, markets: ownMarkets })}
        onClose={() => {
          picking.setOpen(false);
          // Closed with nothing ticked: back to the list there was.
          if (draft.marketList === 'own' && draft.ownMarkets.length === 0) take(before.current);
        }}
      />
    </Block>
  );
};

/** On the stop's slider "off" is the step under the smallest stop the contract takes (VaultFactory.MIN_DRAWDOWN_BPS);
 *  the top is DRAWDOWN_PEAK_CAP_BPS (90%): past it the fall from the peak, capped there, always trips first, so a wider
 *  stop changes nothing (VaultMath.belowDrawdown). */
const STOP_OFF = DRAWDOWN_MIN_PCT - 1;
const stopMarks = (off: string) => [{ value: STOP_OFF, text: off }, ...[25, 50, DRAWDOWN_PEAK_MAX_PCT].map(inPercent)];

/** How risky a cap on all positions is: the four steps of the site's risk meter. */
const Exposure: React.FC<{ x: number }> = ({ x }) => {
  const t = useTranslations('CreateVault');
  const level = exposureLevel(x);
  return (
    <DotBar
      value={level}
      max={4}
      steps={4}
      rows={2}
      tone={riskTone(x)}
      label={t('risk.meter')}
      text={t(`risk.level${level}`)}
    />
  );
};

/** What the contract lets a Public vault risk: three ready-made sets, and the four limits behind them. */
export const RiskBlock: React.FC<Part & { state: BlockState }> = ({ draft, set, limit, text, state }) => {
  const t = useTranslations('CreateVault');
  const allowed = ranges(limit);
  const stop = stopPct(draft.maxDrawdownPct);

  return (
    <Block
      {...state}
      title={t('risk.title')}
      row={t('risk.row')}
      value={text.rows.risk}
    >
      <Choices label={t('risk.title')}>
        {RISK_KEYS.map((risk) => (
          <Choice
            key={risk}
            name="risk"
            checked={text.risk === risk}
            onPick={() => set(riskLimits(risk, limit))}
            title={t(`risk.${risk}`)}
            meter={<Exposure x={riskLimits(risk, limit).maxExposureX} />}
            note={t('risk.upTo', { x: riskLimits(risk, limit).maxExposureX })}
          />
        ))}
      </Choices>
      <p className={styles.note}>
        {text.risk ? null : `${t('risk.ownMix')} `}
        {text.orders} {text.stopLine}
      </p>
      <details className={styles.fine}>
        <summary>
          {t('risk.tune')}
          <span
            className={styles.chevron}
            aria-hidden="true"
          />
        </summary>
        <div>
          <Tune
            label={t('risk.exposure')}
            text={
              draft.maxExposureX < EXPOSURE_NONE_X
                ? t('risk.exposureValue', { x: draft.maxExposureX })
                : t('risk.exposureNone')
            }
            value={draft.maxExposureX}
            {...allowed.maxExposureX}
            step={1}
            tone={riskTone(draft.maxExposureX)}
            marks={[1, 10, 25, EXPOSURE_NONE_X].map((x) => ({
              value: x,
              text: x < EXPOSURE_NONE_X ? `${x}x` : t('risk.exposureNone'),
            }))}
            onChange={(maxExposureX) => set({ maxExposureX })}
          />
          <Tune
            label={t('risk.oneOrder')}
            text={t('risk.oneOrderValue', { order: percent(draft.maxOrderNotionalPct) })}
            value={draft.maxOrderNotionalPct}
            {...allowed.maxOrderNotionalPct}
            step={5}
            marks={[allowed.maxOrderNotionalPct.min, 50, 100].map(inPercent)}
            onChange={(maxOrderNotionalPct) => set({ maxOrderNotionalPct })}
          />
          <Tune
            label={t('risk.band')}
            text={percent(draft.priceBandPct)}
            value={draft.priceBandPct}
            {...allowed.priceBandPct}
            step={0.1}
            marks={[allowed.priceBandPct.min, allowed.priceBandPct.max / 2, allowed.priceBandPct.max].map(inPercent)}
            onChange={(priceBandPct) => set({ priceBandPct })}
          />
          <Tune
            label={t('risk.stop')}
            text={stop ? t('risk.stopValue', { stop: percent(stop) }) : t('risk.stopNone')}
            value={stop || STOP_OFF}
            min={STOP_OFF}
            max={DRAWDOWN_PEAK_MAX_PCT}
            step={1}
            marks={stopMarks(t('risk.stopNone'))}
            onChange={(next) => set({ maxDrawdownPct: drawdownPct(next > STOP_OFF ? next : 0) })}
          />
          <p className={styles.note}>{text.stopNote}</p>
        </div>
      </details>
    </Block>
  );
};

/** The API key an API vault is traded with: made together with the vault, or the leader's own. */
export const KeyBlock: React.FC<Part & { state: BlockState }> = ({ draft, set, text, state }) => {
  const t = useTranslations('CreateVault');
  const bad = draft.initialAgent !== '' && !/^0x[0-9a-fA-F]{40}$/.test(draft.initialAgent);

  return (
    <Block
      {...state}
      title={t('key.title')}
      row={t('key.row')}
      value={text.rows.key}
      asks={draft.ownKey && (bad || !draft.initialAgent)}
    >
      <Choices
        label={t('key.title')}
        wide
      >
        <Choice
          name="key"
          checked={!draft.ownKey}
          onPick={() => set({ ownKey: false, initialAgent: '' })}
          title={t('key.made')}
          note={t('key.madeNote')}
        />
        <Choice
          name="key"
          checked={draft.ownKey}
          onPick={() => set({ ownKey: true })}
          title={t('key.own')}
          note={t('key.ownNote')}
        />
      </Choices>
      {draft.ownKey ? (
        <Input
          data-first
          aria-label={t('key.address')}
          placeholder={t('key.placeholder')}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={draft.initialAgent}
          error={bad ? t('key.bad') : undefined}
          onChange={(event) => set({ initialAgent: event.target.value.trim() })}
        />
      ) : null}
      <p className={styles.note}>{t('key.note')}</p>
    </Block>
  );
};

/** When anyone may stop an API vault: any percent the contract tells apart. A Public vault has it among its limits. */
export const StopBlock: React.FC<Part & { state: BlockState }> = ({ draft, set, text, state }) => {
  const t = useTranslations('CreateVault');
  const stop = stopPct(draft.maxDrawdownPct);

  return (
    <Block
      {...state}
      title={t('stop.title')}
      row={t('stop.row')}
      value={text.rows.stop}
    >
      <p className={styles.figure}>
        {stop ? <b>{percent(stop)}</b> : <strong>{t('stop.off')}</strong>} {t(stop ? 'stop.onNote' : 'stop.offNote')}
      </p>
      <Range
        id={spotId('stop-range')}
        label={t('stop.row')}
        text={text.rows.stop}
        min={STOP_OFF}
        max={DRAWDOWN_PEAK_MAX_PCT}
        step={1}
        value={stop || STOP_OFF}
        marks={stopMarks(t('risk.stopNone'))}
        onChange={(next) => set({ maxDrawdownPct: drawdownPct(next > STOP_OFF ? next : 0) })}
      />
      <p className={styles.note}>{text.stopNote}</p>
    </Block>
  );
};
