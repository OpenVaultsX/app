import { useMemo } from 'react';
import { useTranslations } from 'next-intl';

import type { Market } from '@/lib/types/market';
import { DRAWDOWN_PEAK_MAX_PCT, EXPOSURE_NONE_X, TradingMode, type CreateDraft } from '@/lib/types/vault';
import { NUMBER_LOCALE, shortAddress } from '@/lib/utils/format';

import { riskOf, stopPct, type TermKey } from '@/lib/create/draft';
import type { Limits } from '@/lib/create/formMath';

/** A setting in percent as people write it: 20 → "20%", 0.25 → "0.25%". */
export const percent = (value: number) => `${Number(value.toFixed(2))}%`;
/** The same with its sign, for a return: 20 → "+20%", -3.5 → "−3.5%". */
export const signedPercent = (value: number) => {
  const short = Number(value.toFixed(2));
  return `${short > 0 ? '+' : short < 0 ? '−' : ''}${Math.abs(short).toLocaleString(NUMBER_LOCALE)}%`;
};
/** An amount of USDC with its thousands apart, no finer than the token. */
export const usdcAmount = (value: number) => value.toLocaleString(NUMBER_LOCALE, { maximumFractionDigits: 6 });

/** The draft in words, said the same way on the settings, on a phone's rows and on the review. */
export function useDraftText(draft: CreateDraft, limit: Limits, markets: readonly Market[] | undefined) {
  const t = useTranslations('CreateVault');
  const labels = useMemo(
    () => new Map((markets ?? []).map((m) => [m.asset, m.label.replace(/-PERP$/, '')])),
    [markets],
  );

  const strict = draft.mode === TradingMode.Strict;
  const capped = draft.maxExposureX < EXPOSURE_NONE_X;
  const x = draft.maxExposureX;
  const count = draft.markets.length;
  const stop = stopPct(draft.maxDrawdownPct);
  const risk = riskOf(draft, limit);
  const fee = percent(draft.performanceFeePct);
  const hours = draft.lockupHours;
  const days = hours % 24 === 0;

  const lockup =
    hours === 0 ? null : days ? t('chips.lockupDays', { count: hours / 24 }) : t('chips.lockupHours', { count: hours });

  const chips = [
    t(strict ? 'chips.strict' : 'chips.agent'),
    ...(strict
      ? [...(count ? [t('chips.markets', { count })] : []), capped ? t('chips.exposure', { x }) : t('chips.noCap')]
      : [t('chips.anyMarket')]),
    draft.performanceFeePct ? t('chips.fee', { fee }) : t('chips.noFee'),
    lockup ?? t('chips.noLockup'),
  ];

  const orders = t('risk.order', { order: percent(draft.maxOrderNotionalPct), band: percent(draft.priceBandPct) });
  const stopLine = stop ? t('risk.stopOn', { stop: percent(stop) }) : t('risk.stopOff');
  const stopNote = stop
    ? t('stop.note', { stop: percent(stop), peak: percent(Math.min(2 * stop, DRAWDOWN_PEAK_MAX_PCT)) })
    : t('stop.noteOff');

  const riskName = t(`risk.${risk ?? 'own'}`);
  const rows = {
    markets: !count
      ? t(draft.marketList === 'own' ? 'markets.rowNone' : 'markets.reading')
      : draft.marketList === 'top'
        ? t('markets.rowTop', { count })
        : draft.marketList === 'own'
          ? t('markets.rowOwn', { count })
          : draft.markets.map((asset) => labels.get(asset)).join(', '),
    risk: capped ? t('risk.rowValue', { risk: riskName, x }) : t('risk.rowNoCap', { risk: riskName }),
    key: !draft.ownKey ? t('key.rowMade') : draft.initialAgent ? shortAddress(draft.initialAgent) : t('key.rowPaste'),
    stop: stop ? t('stop.rowOn', { stop: percent(stop) }) : t('stop.off'),
    fee: draft.performanceFeePct ? t('fee.rowValue', { fee }) : t('fee.rowNone'),
    seed: t('seed.value', { amount: usdcAmount(draft.seedUsdc) }),
  };

  const minShare = draft.minLeaderSharePct;
  const cash = draft.liquidityBufferPct;
  const terms: Record<TermKey, string> = {
    minLeaderSharePct: minShare ? t('terms.said.share', { share: percent(minShare) }) : t('terms.said.noShare'),
    liquidityBufferPct: cash ? t('terms.said.cash', { share: percent(cash) }) : t('terms.said.noCash'),
    entryFeePct: draft.entryFeePct
      ? t('terms.said.entry', { fee: percent(draft.entryFeePct) })
      : t('terms.said.noEntry'),
    closeFeePct: draft.closeFeePct
      ? t('terms.said.close', { fee: percent(draft.closeFeePct) })
      : t('terms.said.noClose'),
    lockupHours: lockup ?? t('chips.noLockup'),
    closeSlippagePct: t('terms.said.limit', { slippage: percent(draft.closeSlippagePct) }),
  };

  return {
    terms,
    /** The chosen markets by name, in the order of the list. */
    tickers: draft.markets.map((asset) => labels.get(asset) ?? `#${asset}`),
    chips,
    rows,
    risk,
    orders,
    stopLine,
    /** When the vault can be stopped, and what happens then. */
    stopNote,
    /** "3-day lock-up", or null when there is none. */
    lockup,
    /** A length of time in words, for the lock-up's choices. */
    time: (value: number) =>
      value % 24 === 0 ? t('terms.days', { count: value / 24 }) : t('terms.hours', { count: value }),
  };
}

export type DraftText = ReturnType<typeof useDraftText>;
