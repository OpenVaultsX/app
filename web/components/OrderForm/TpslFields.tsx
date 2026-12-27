'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import { formatPrice } from '@/lib/hyperliquid/precision';
import type { Market } from '@/lib/types/market';

import { tpslGain, tpslOnRightSide, tpslPrice, type GainUnit } from './orderMath';

/** One TP or SL leg as typed: trigger price, the gain / loss it means, its unit, and an optional limit price. */
export type TpslLegState = { price: string; gain: string; unit: GainUnit; limit: string };
export type TpslState = { tp: TpslLegState; sl: TpslLegState };

const EMPTY_LEG: TpslLegState = { price: '', gain: '', unit: 'pct', limit: '' };
export const EMPTY_TPSL: TpslState = { tp: EMPTY_LEG, sl: EMPTY_LEG };

/** The legs as numbers, and whether each sits on the side of `reference` where it would not fire at once. */
export function readTpsl(state: TpslState, reference: number, isLong: boolean) {
  const tp = Number(state.tp.price) > 0 ? Number(state.tp.price) : null;
  const sl = Number(state.sl.price) > 0 ? Number(state.sl.price) : null;
  return {
    tp,
    sl,
    tpWrong: tp !== null && reference > 0 && !tpslOnRightSide('tp', reference, tp, isLong),
    slWrong: sl !== null && reference > 0 && !tpslOnRightSide('sl', reference, sl, isLong),
    tpLimitMissing: tp !== null && !(Number(state.tp.limit) > 0),
    slLimitMissing: sl !== null && !(Number(state.sl.limit) > 0),
  };
}

type Props = {
  value: TpslState;
  onChange: (next: TpslState) => void;
  /** Price the gain and loss are counted from: the entry of a position, the order price of an entry. */
  entry: number;
  /** The position (or the order) is long. */
  isLong: boolean;
  /** Coins the legs cover: the USD gain is PnL on these. */
  coins: number;
  /** Price the triggers are checked against (mark or mid): a leg on the wrong side would fire at once. */
  reference: number;
  market: Pick<Market, 'szDecimals' | 'kind'>;
  /** Each leg also takes a limit price (otherwise it fires a market order). */
  limits: boolean;
  /** Class names of the host (the ticket and the dialog have their own). */
  classes: { field: string; pair: string; action: string; warning: string };
};

const round = (value: number, digits: number) => String(Number(value.toFixed(digits)));

/**
 * Take-profit and stop-loss rows as on Hyperliquid: a price and the gain (TP) or loss (SL) it means, in % of the
 * entry price or in USD on the size, either one rewriting the other. Optional limit prices under each.
 */
const TpslFields: React.FC<Props> = ({ value, onChange, entry, isLong, coins, reference, market, limits, classes }) => {
  const t = useTranslations('OrderForm');
  const px = (n: number) => formatPrice(n, market.szDecimals, market.kind);
  const read = readTpsl(value, reference, isLong);

  const edit = (kind: 'tp' | 'sl', patch: (leg: TpslLegState) => TpslLegState) =>
    onChange({ ...value, [kind]: patch(value[kind]) });
  const onPrice = (kind: 'tp' | 'sl', text: string) =>
    edit(kind, (leg) => {
      const price = Number(text);
      if (!(price > 0)) return { ...leg, price: text, gain: '' };
      const gain = tpslGain(kind, entry, price, isLong, coins);
      return { ...leg, price: text, gain: round(leg.unit === 'pct' ? gain.pct : gain.usd, 2) };
    });
  const onGain = (kind: 'tp' | 'sl', text: string) =>
    edit(kind, (leg) => {
      const target = tpslPrice(kind, entry, Number(text), leg.unit, isLong, coins);
      return { ...leg, gain: text, price: text && target !== null ? px(target) : '' };
    });
  const onUnit = (kind: 'tp' | 'sl', unit: GainUnit) =>
    edit(kind, (leg) => {
      const price = Number(leg.price);
      if (!(price > 0)) return { ...leg, unit };
      const gain = tpslGain(kind, entry, price, isLong, coins);
      return { ...leg, unit, gain: round(unit === 'pct' ? gain.pct : gain.usd, 2) };
    });

  const row = (kind: 'tp' | 'sl') => {
    const leg = value[kind];
    const wrong = kind === 'tp' ? read.tpWrong : read.slWrong;
    return (
      <React.Fragment key={kind}>
        <div className={classes.pair}>
          <label className={classes.field}>
            <span>{t(kind === 'tp' ? 'tpPrice' : 'slPrice')}</span>
            <input
              type="number"
              inputMode="decimal"
              value={leg.price}
              placeholder="0"
              onChange={(event) => onPrice(kind, event.target.value)}
            />
          </label>
          <label className={classes.field}>
            <span>{t(kind === 'tp' ? 'gain' : 'loss')}</span>
            <input
              type="number"
              inputMode="decimal"
              value={leg.gain}
              placeholder="0"
              onChange={(event) => onGain(kind, event.target.value)}
            />
            <select
              value={leg.unit}
              aria-label={t('gainUnit')}
              onChange={(event) => onUnit(kind, event.target.value as GainUnit)}
            >
              <option value="pct">%</option>
              <option value="usd">$</option>
            </select>
          </label>
        </div>
        {limits && Number(leg.price) > 0 ? (
          <label className={classes.field}>
            <span>{t(kind === 'tp' ? 'tpLimit' : 'slLimit')}</span>
            <input
              type="number"
              inputMode="decimal"
              value={leg.limit}
              placeholder="0"
              onChange={(event) => edit(kind, (current) => ({ ...current, limit: event.target.value }))}
            />
            <button
              type="button"
              className={classes.action}
              onClick={() => edit(kind, (current) => ({ ...current, limit: current.price }))}
            >
              {t('sameAsTrigger')}
            </button>
          </label>
        ) : null}
        {wrong ? (
          <p className={classes.warning}>
            {t(kind === 'tp' ? 'tpWrongSide' : 'slWrongSide', {
              side: t((kind === 'tp') === isLong ? 'above' : 'below'),
            })}
          </p>
        ) : null}
      </React.Fragment>
    );
  };

  return (
    <>
      {row('tp')}
      {row('sl')}
    </>
  );
};

export default TpslFields;
