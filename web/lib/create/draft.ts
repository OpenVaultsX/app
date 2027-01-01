import type { MarketRowStats } from '@/lib/hooks/useMarketData';
import { byteLength } from '@/lib/types/profile';
import type { Market } from '@/lib/types/market';
import {
  createDraftSchema,
  DEFAULT_EXPOSURE_X,
  MARKET_LISTS,
  NAME_MAX,
  SYMBOL_MAX,
  TradingMode,
  type CreateDraft,
} from '@/lib/types/vault';

import { ranges, type Limits, type RangeKey } from './formMath';

/** What a new vault starts from: values that work as they are, so only the name is left to the leader. */
export const EMPTY_DRAFT: CreateDraft = {
  name: '',
  symbol: '',
  ownSymbol: false,
  mode: TradingMode.Strict,
  // Filled in once the exchange's volumes are read (useCreateDraft).
  marketList: 'top',
  markets: [],
  ownMarkets: [],
  maxExposureX: DEFAULT_EXPOSURE_X,
  maxOrderNotionalPct: 50,
  priceBandPct: 1,
  // 100% turns the drawdown stop off.
  maxDrawdownPct: 100,
  ownKey: false,
  initialAgent: '',
  performanceFeePct: 20,
  seedUsdc: 1000,
  // The code of whoever sent the leader here (ReferralCapture keeps it from the link); its owner shares the
  // platform's fees on the vault.
  referralCode: '',
  lockupHours: 0,
  // Nothing is charged on the way in or out unless the leader chooses to.
  entryFeePct: 0,
  closeFeePct: 0,
  // Raised to the platform's floor (VaultFactory.limits().minLeaderShareBps) once it is read.
  minLeaderSharePct: 0,
  liquidityBufferPct: 0,
  // HYPE sent to the vault's HyperCore account: HyperCore charges it as gas when USDC goes back to HyperEVM
  // (withdrawals). Fixed here; the leader can add more on the vault page.
  gasHype: 0.05,
};

/** Fields added after drafts were first kept: a kept draft without one is still a draft, and starts it at its default. */
const LATER_FIELDS: readonly (keyof CreateDraft)[] = ['referralCode'];

/** Whether what the browser kept is a draft of this form; anything else starts from scratch. */
export function isDraft(value: unknown): value is CreateDraft {
  if (typeof value !== 'object' || value === null) return false;
  const draft = value as Record<string, unknown>;
  const assets = (list: unknown) => (list as unknown[]).every((asset) => Number.isInteger(asset));
  return (
    Object.entries(EMPTY_DRAFT).every(
      ([key, start]) =>
        (draft[key] === undefined && LATER_FIELDS.includes(key as keyof CreateDraft)) ||
        (typeof draft[key] === typeof start && Array.isArray(draft[key]) === Array.isArray(start)),
    ) &&
    assets(draft.markets) &&
    assets(draft.ownMarkets) &&
    (MARKET_LISTS as readonly unknown[]).includes(draft.marketList) &&
    (draft.mode === TradingMode.Strict || draft.mode === TradingMode.Agent)
  );
}

/** The numbers of a draft that fall outside what the platform allows now, moved to the nearest it does. */
export function outOfRange(draft: CreateDraft, limit: Limits): Partial<Record<RangeKey, number>> {
  const allowed = ranges(limit);
  return Object.fromEntries(
    (Object.keys(allowed) as RangeKey[]).flatMap((key) => {
      const fit = Math.min(allowed[key].max, Math.max(allowed[key].min, draft[key]));
      return fit === draft[key] ? [] : [[key, fit]];
    }),
  );
}

/** The vault's name cut to the contract's 48 bytes, never through a character. */
export function clipName(text: string): string {
  const letters = Array.from(text);
  while (byteLength(letters.join('')) > NAME_MAX) letters.pop();
  return letters.join('');
}

/** A share symbol from the vault's name: its words in capitals as long as whole ones fit, a long first one cut. */
export function symbolFrom(name: string): string {
  const words = name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .match(/[A-Z0-9]+/g);
  let symbol = '';
  for (const word of words ?? []) {
    if (!symbol) symbol = word.slice(0, SYMBOL_MAX);
    else if (symbol.length + word.length <= SYMBOL_MAX) symbol += word;
    else break;
  }
  return symbol;
}

/**
 * An amount as people type it: "1,000", "1 000.50", and a decimal comma ("1000,5"), which is what a phone's number
 * pad offers in many languages. A comma before exactly three digits separates thousands.
 */
export function readAmount(text: string): number {
  const digits = text.replace(/[^\d.,]/g, '');
  const point = Math.max(digits.lastIndexOf('.'), digits.lastIndexOf(','));
  const mark = digits[point];
  const alone = digits.split(/[.,]/).length === 2;
  const decimal = point >= 0 && (alone ? mark === '.' || digits.length - point !== 4 : digits.split(mark).length === 2);
  const whole = (decimal ? digits.slice(0, point) : digits).replace(/[.,]/g, '');
  // No finer than USDC's 6 decimals, and never a number that prints as 1e21: viem reads neither.
  const typed = Number(`${whole || 0}.${decimal ? digits.slice(point + 1) || 0 : 0}`);
  return Math.min(1e12, Math.round(typed * 1e6) / 1e6);
}

/* ---------- Markets ---------- */

export const MAJORS = ['BTC', 'ETH', 'SOL', 'HYPE'];

const mainPerps = (markets: readonly Market[]) => markets.filter((m) => m.kind === 'perp' && !m.dex);

/** How long the ready-made list is: it fits a normal block, with room for a few more of the leader's own. */
export const TOP_MARKETS = 25;

/** The most traded perps of the last 24 hours. */
export function topMarkets(
  markets: readonly Market[],
  stats: ReadonlyMap<string, Pick<MarketRowStats, 'dayVolume'>>,
): number[] {
  const volume = (m: Market) => stats.get(m.coin)?.dayVolume ?? 0;
  return mainPerps(markets)
    .sort((a, b) => volume(b) - volume(a))
    .slice(0, TOP_MARKETS)
    .map((m) => m.asset);
}

export const majorMarkets = (markets: readonly Market[]): number[] =>
  MAJORS.flatMap((coin) => mainPerps(markets).filter((m) => m.coin === coin)).map((m) => m.asset);

/** How many perps the main dex lists. */
export const perpCount = (markets: readonly Market[]) => mainPerps(markets).length;

/* ---------- Limits ---------- */

/** Ready-made sets of limits for a Public vault. `balanced` is what a new vault starts with. */
const RISKS = {
  careful: { maxExposureX: 2, maxOrderNotionalPct: 25, priceBandPct: 1, maxDrawdownPct: 25 },
  balanced: { maxExposureX: 3, maxOrderNotionalPct: 50, priceBandPct: 1, maxDrawdownPct: 100 },
  bold: { maxExposureX: 10, maxOrderNotionalPct: 100, priceBandPct: 2, maxDrawdownPct: 100 },
} as const;
export type Risk = keyof typeof RISKS;
export const RISK_KEYS = Object.keys(RISKS) as Risk[];

/** A ready-made set as the platform allows it: the price band may have to be tighter. */
export function riskLimits(risk: Risk, limit: Limits) {
  return { ...RISKS[risk], priceBandPct: Math.min(RISKS[risk].priceBandPct, limit.band) };
}

/** Which ready-made set the draft's limits are, or null for the leader's own mix. */
export function riskOf(draft: CreateDraft, limit: Limits): Risk | null {
  return (
    RISK_KEYS.find((risk) =>
      Object.entries(riskLimits(risk, limit)).every(([key, value]) => draft[key as keyof typeof draft] === value),
    ) ?? null
  );
}

/** The drawdown stop as the form shows it: how far down it trips, 0 for off (100% on the contract). */
export const stopPct = (maxDrawdownPct: number) => (maxDrawdownPct >= 100 ? 0 : maxDrawdownPct);
export const drawdownPct = (stop: number) => stop || 100;

/* ---------- Terms ---------- */

/** The terms most vaults leave alone, in the form's order: how finely each is set, and the values named under it. */
export const TERMS = {
  minLeaderSharePct: { step: 1, marks: [0, 10, 25, 50] },
  liquidityBufferPct: { step: 1, marks: [0, 5, 10, 20] },
  entryFeePct: { step: 0.05, marks: [0, 0.25, 0.5, 1] },
  // Under More settings, not with the others (MORE_TERM_KEYS).
  closeFeePct: { step: 0.05, marks: [0, 0.25, 0.5, 1] },
  // On the lock-up's own scale (LOCKUP_STOPS): one step per stop, not per hour.
  lockupHours: { step: 1, marks: [0, 1, 6, 24, 168] },
} as const;
export type TermKey = keyof typeof TERMS;
/** The terms under More settings, closed until the leader opens it: the platform fee on withdrawals. */
export const MORE_TERM_KEYS: readonly TermKey[] = ['closeFeePct'];
/** The terms shown on the card. */
export const TERM_KEYS = (Object.keys(TERMS) as TermKey[]).filter((key) => !MORE_TERM_KEYS.includes(key));

/**
 * The lock-up's choices, in hours: the contract takes any number of seconds up to VaultFactory.MAX_LOCKUP (7 days), and
 * the slider moves through these, evenly spaced, so an hour is as easy to pick as a week.
 */
const LOCKUP_HOURS = [0, 1, 2, 3, 6, 12, 24, 48, 72, 120, 168];

/** The lock-up's stops within what the contract allows, its longest always last. */
export function lockupStops(limit: Limits): number[] {
  const { max } = ranges(limit).lockupHours;
  return [...LOCKUP_HOURS.filter((hours) => hours < max), max];
}

/** The stop nearest to a lock-up, for a kept draft whose value is not one of them. */
export function lockupStop(stops: readonly number[], hours: number): number {
  return stops.reduce((best, at, i) => (Math.abs(at - hours) < Math.abs(stops[best] - hours) ? i : best), 0);
}

/** The values named under a term's slider: the ends of what the platform allows and the usual ones well inside it. */
export function termMarks(key: TermKey, limit: Limits): number[] {
  if (key === 'lockupHours') {
    const stops = lockupStops(limit);
    return [...new Set([...TERMS.lockupHours.marks.filter((hours) => stops.includes(hours)), stops.at(-1) ?? 0])];
  }
  const { min, max } = ranges(limit)[key];
  const room = (max - min) / 9;
  return [min, ...TERMS[key].marks.filter((mark) => mark - min >= room && max - mark >= room), max];
}

/** A term's usual value: what the form starts with, or the least the platform allows. */
export const usualTerm = (key: TermKey, limit: Limits) => Math.max(EMPTY_DRAFT[key], ranges(limit)[key].min);

export const changedTerms = (draft: CreateDraft, limit: Limits) =>
  [...TERM_KEYS, ...MORE_TERM_KEYS].filter((key) => draft[key] !== usualTerm(key, limit));

/** Who gets what of $1,000 a depositor earned: the platform's part comes out of the leader's fee. */
export function feeSplit(feePct: number, platformShare: number) {
  const fee = 10 * feePct;
  const platform = fee * platformShare;
  return { depositor: 1000 - fee, leader: fee - platform, platform };
}

/* ---------- What is left ---------- */

/** The parts of the settings screen, in its order. */
export type BlockKey =
  'name' | 'kind' | 'markets' | 'risk' | 'key' | 'stop' | 'terms' | 'fee' | 'seed' | 'referral' | 'income';

export type Missing = 'name' | 'symbol' | 'markets' | 'key' | 'seed';

/** The first thing the vault cannot be created without, in the order the form asks; null when nothing is missing. */
export function firstMissing(draft: CreateDraft, limit: Limits): Missing | null {
  const wrong = new Set(createDraftSchema.safeParse(draft).error?.issues.map((issue) => issue.path[0]));
  if (wrong.has('name')) return 'name';
  if (wrong.has('symbol')) return 'symbol';
  if (wrong.has('markets')) return 'markets';
  if (wrong.has('initialAgent') || (draft.mode === TradingMode.Agent && draft.ownKey && !draft.initialAgent))
    return 'key';
  if (wrong.has('seedUsdc') || draft.seedUsdc < limit.seed) return 'seed';
  return null;
}
