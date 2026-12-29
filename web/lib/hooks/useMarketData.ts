'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { getInfoClient, getSubscriptionClient } from '@/lib/hyperliquid/clients';

export type BookLevel = { px: number; sz: number };
export type Book = { bids: BookLevel[]; asks: BookLevel[] };
export type Candle = { time: number; open: number; high: number; low: number; close: number; volume: number };
export type CandleInterval = '1m' | '5m' | '15m' | '1h' | '4h' | '1d';

const INTERVAL_SECONDS: Record<CandleInterval, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
};

type RawLevel = { px: string; sz: string };
const toLevels = (levels: readonly RawLevel[]) => levels.map((l) => ({ px: Number(l.px), sz: Number(l.sz) }));

/** Refresh period for the snapshots that back up the streams below. */
const SNAPSHOT_MS = 1_000;

type BboEvent = { time: number; bbo: readonly [RawLevel | null, RawLevel | null] };
type RawBook = { time: number; levels: readonly [readonly RawLevel[], readonly RawLevel[]] };

/** Puts the best level from the bbo stream on top of one side of the book, dropping levels it has crossed. */
const withBest = (levels: BookLevel[], best: RawLevel | null, isBid: boolean): BookLevel[] => {
  if (!best) return levels;
  const px = Number(best.px);
  const rest = levels.filter((l) => (isBid ? l.px < px : l.px > px));
  return [{ px, sz: Number(best.sz) }, ...rest];
};

/**
 * L2 order book for a coin. Hyperliquid's l2Book stream sends the snapshot and then updates only now and then, so the
 * book is also re-read every second over HTTP, and the bbo stream (several updates a second) keeps the top level live
 * in between. An older snapshot never replaces a newer one.
 */
export function useOrderBook(coin: string | undefined, nSigFigs: 2 | 3 | 4 | 5 | null = null) {
  const [book, setBook] = useState<Book | null>(null);

  useEffect(() => {
    if (!coin) return;
    let cancelled = false;
    // Newest full snapshot and newest top of book; the top is laid over a snapshot only when it is newer.
    let snapshot: RawBook | null = null;
    let top: BboEvent | null = null;
    const stops: (() => Promise<void>)[] = [];
    setBook(null);

    const render = () => {
      if (cancelled || !snapshot) return;
      const bids = toLevels(snapshot.levels[0]);
      const asks = toLevels(snapshot.levels[1]);
      const live = top && top.time > snapshot.time ? top.bbo : null;
      setBook(live ? { bids: withBest(bids, live[0], true), asks: withBest(asks, live[1], false) } : { bids, asks });
    };
    const apply = (data: RawBook | null) => {
      if (!data || (snapshot && data.time < snapshot.time)) return;
      snapshot = data;
      render();
    };
    const load = () =>
      getInfoClient()
        .l2Book({ coin, nSigFigs })
        .then(apply)
        .catch(() => undefined);
    const keep = (sub: Promise<{ unsubscribe: () => Promise<void> }>) =>
      sub
        .then((s) => (cancelled ? void s.unsubscribe() : void stops.push(() => s.unsubscribe())))
        .catch(() => undefined);

    load();
    const id = setInterval(load, SNAPSHOT_MS);
    keep(getSubscriptionClient().l2Book({ coin, nSigFigs }, apply));
    // The best bid and ask come at full precision: laid over an aggregated book they would not match its levels.
    if (nSigFigs === null) {
      keep(
        getSubscriptionClient().bbo({ coin }, (data) => {
          top = data;
          render();
        }),
      );
    }

    return () => {
      cancelled = true;
      clearInterval(id);
      stops.forEach((stop) => void stop());
    };
  }, [coin, nSigFigs]);

  return book;
}

/** Bars a page of history holds: the first load and each older page fetched while the chart is dragged back. */
const CANDLE_PAGE = 300;

/**
 * Candles for a coin: the last ~300 bars, then live updates of the forming bar. `loadOlder` fetches the page before
 * the first bar held (Hyperliquid keeps a limited history; an empty page means there is no more) and prepends it.
 */
export function useCandles(coin: string | undefined, interval: CandleInterval) {
  const [candles, setCandles] = useState<Candle[]>([]);
  const [last, setLast] = useState<Candle | null>(null);
  const loading = useRef(false);
  const exhausted = useRef(false);

  useEffect(() => {
    if (!coin) return;
    let cancelled = false;
    let unsubscribe: (() => Promise<void>) | undefined;
    setCandles([]);
    setLast(null);
    loading.current = false;
    exhausted.current = false;

    const toCandle = (c: { t: number; o: string; h: string; l: string; c: string; v: string }): Candle => ({
      time: Math.floor(c.t / 1000),
      open: Number(c.o),
      high: Number(c.h),
      low: Number(c.l),
      close: Number(c.c),
      volume: Number(c.v),
    });

    const startTime = Date.now() - INTERVAL_SECONDS[interval] * CANDLE_PAGE * 1000;
    getInfoClient()
      .candleSnapshot({ coin, interval, startTime })
      .then((data) => !cancelled && setCandles(data.map(toCandle)))
      .catch(() => undefined);
    getSubscriptionClient()
      .candle({ coin, interval }, (data) => !cancelled && setLast(toCandle(data)))
      .then((sub) => {
        if (cancelled) sub.unsubscribe();
        else unsubscribe = () => sub.unsubscribe();
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [coin, interval]);

  const first = candles[0]?.time ?? null;
  const loadOlder = useCallback(() => {
    if (!coin || first === null || loading.current || exhausted.current) return;
    loading.current = true;
    const endTime = first * 1000 - 1;
    const startTime = Math.max(0, endTime - INTERVAL_SECONDS[interval] * CANDLE_PAGE * 1000);
    getInfoClient()
      .candleSnapshot({ coin, interval, startTime, endTime })
      .then((data) => {
        const older = data
          .map((c) => ({
            time: Math.floor(c.t / 1000),
            open: Number(c.o),
            high: Number(c.h),
            low: Number(c.l),
            close: Number(c.c),
            volume: Number(c.v),
          }))
          .filter((c) => c.time < first);
        if (!older.length) exhausted.current = true;
        else setCandles((now) => (now[0]?.time === first ? [...older, ...now] : now));
      })
      .catch(() => undefined)
      .finally(() => {
        loading.current = false;
      });
  }, [coin, interval, first]);

  return { candles, last, loadOlder };
}

/**
 * Mid prices of all coins: a snapshot, then the allMids stream. Hyperliquid has deprecated that stream and it updates
 * only every few seconds; for prices that must be live and steady (PnL, the selected market) use useAssetCtxs. Polling
 * allMids over HTTP is no fix: answers come from servers of different freshness and the price flips back and forth.
 */
export function useMids() {
  const [mids, setMids] = useState<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => Promise<void>) | undefined;
    getInfoClient()
      .allMids()
      .then((data) => !cancelled && setMids(data))
      .catch(() => undefined);
    getSubscriptionClient()
      .allMids((data) => !cancelled && setMids(data.mids))
      .then((sub) => {
        if (cancelled) sub.unsubscribe();
        else unsubscribe = () => sub.unsubscribe();
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);

  return mids;
}

export type Trade = { time: number; px: number; sz: number; side: 'buy' | 'sell'; id: number };

/** The coin's latest trades, newest first, live from the WebSocket. */
export function useTrades(coin: string | undefined, keep = 60) {
  const [trades, setTrades] = useState<Trade[]>([]);

  useEffect(() => {
    if (!coin) return;
    let cancelled = false;
    let unsubscribe: (() => Promise<void>) | undefined;
    setTrades([]);
    const toTrade = (t: { time: number; px: string; sz: string; side: string; tid: number }): Trade => ({
      time: t.time,
      px: Number(t.px),
      sz: Number(t.sz),
      // "B" means the taker bought.
      side: t.side === 'B' ? 'buy' : 'sell',
      id: t.tid,
    });
    getSubscriptionClient()
      .trades({ coin }, (data) => {
        if (cancelled) return;
        setTrades((current) => [...data.map(toTrade).reverse(), ...current].slice(0, keep));
      })
      .then((sub) => {
        if (cancelled) sub.unsubscribe();
        else unsubscribe = () => sub.unsubscribe();
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [coin, keep]);

  return trades;
}

export type MarketStats = {
  markPx: number;
  oraclePx: number | null;
  prevDayPx: number;
  dayVolume: number;
  openInterest: number | null;
  funding: number | null;
};

/** 24h figures for a market: perps from metaAndAssetCtxs, spot from spotMetaAndAssetCtxs. Polled every 5 s. */
export function useMarketStats(coin: string | undefined, kind: 'perp' | 'spot' | undefined) {
  const [stats, setStats] = useState<MarketStats | null>(null);

  useEffect(() => {
    if (!coin || !kind) return;
    let cancelled = false;
    setStats(null);
    const load = async () => {
      const info = getInfoClient();
      if (kind === 'perp') {
        const [meta, ctxs] = await info.metaAndAssetCtxs();
        const index = meta.universe.findIndex((asset) => asset.name === coin);
        const ctx = ctxs[index];
        if (!ctx || cancelled) return;
        setStats({
          markPx: Number(ctx.markPx),
          oraclePx: Number(ctx.oraclePx),
          prevDayPx: Number(ctx.prevDayPx),
          dayVolume: Number(ctx.dayNtlVlm),
          openInterest: Number(ctx.openInterest) * Number(ctx.markPx),
          funding: Number(ctx.funding),
        });
      } else {
        const [meta, ctxs] = await info.spotMetaAndAssetCtxs();
        const row = spotMarketStats(meta.universe, ctxs).get(coin);
        if (!row || cancelled) return;
        setStats({ ...row, oraclePx: null });
      }
    };
    load().catch(() => undefined);
    const id = setInterval(() => load().catch(() => undefined), 5_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [coin, kind]);

  return stats;
}

export type MarketRowStats = {
  markPx: number;
  prevDayPx: number;
  dayVolume: number;
  /** USD; perps only. */
  openInterest: number | null;
  /** Hourly rate; perps only. */
  funding: number | null;
};

/** What spotMetaAndAssetCtxs says about one pair; `coin` is the pair's name ("PURR/USDC", "@107"). */
type SpotCtx = { coin: string; markPx: string; prevDayPx: string; dayNtlVlm: string };

/**
 * 24h figures of the spot pairs in `universe`, keyed by pair name. spotMetaAndAssetCtxs returns one context per spot
 * index (1313 on mainnet, 2026-12-27) but lists only the live pairs in `universe` (363), so `ctxs[i]` is not
 * `universe[i]`'s pair: each context names its pair in `coin`, which is what matches. A pair without a context is left
 * out.
 */
export function spotMarketStats(
  universe: readonly { name: string }[],
  ctxs: readonly SpotCtx[],
): Map<string, MarketRowStats> {
  const byName = new Map(ctxs.map((ctx) => [ctx.coin, ctx]));
  const stats = new Map<string, MarketRowStats>();
  for (const pair of universe) {
    const ctx = byName.get(pair.name);
    if (!ctx) continue;
    stats.set(pair.name, {
      markPx: Number(ctx.markPx),
      prevDayPx: Number(ctx.prevDayPx),
      dayVolume: Number(ctx.dayNtlVlm),
      openInterest: null,
      funding: null,
    });
  }
  return stats;
}

/**
 * 24h figures for every perp and spot market at once, refreshed every 10 s while `enabled`; with `hip3`, also every
 * builder dex's perps (one more call per dex), keyed by their "dex:COIN" names.
 */
export function useAllMarketStats(enabled: boolean, hip3 = false) {
  const [stats, setStats] = useState<Map<string, MarketRowStats>>(new Map());

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const load = async () => {
      const info = getInfoClient();
      const [[perpMeta, perpCtxs], [spotMeta, spotCtxs]] = await Promise.all([
        info.metaAndAssetCtxs(),
        info.spotMetaAndAssetCtxs(),
      ]);
      const next = new Map<string, MarketRowStats>();
      perpMeta.universe.forEach((asset, i) => {
        const ctx = perpCtxs[i];
        if (!ctx) return;
        next.set(asset.name, {
          markPx: Number(ctx.markPx),
          prevDayPx: Number(ctx.prevDayPx),
          dayVolume: Number(ctx.dayNtlVlm),
          openInterest: Number(ctx.openInterest) * Number(ctx.markPx),
          funding: Number(ctx.funding),
        });
      });
      spotMarketStats(spotMeta.universe, spotCtxs).forEach((row, name) => next.set(name, row));
      if (hip3) {
        const dexes = (await info.perpDexs()).flatMap((dex, i) => (dex && i > 0 ? [dex.name] : []));
        const all = await Promise.all(dexes.map((dex) => info.metaAndAssetCtxs({ dex }).catch(() => null)));
        for (const result of all) {
          if (!result) continue;
          const [meta, ctxs] = result;
          meta.universe.forEach((asset, i) => {
            const ctx = ctxs[i];
            if (!ctx) return;
            next.set(asset.name, {
              markPx: Number(ctx.markPx),
              prevDayPx: Number(ctx.prevDayPx),
              dayVolume: Number(ctx.dayNtlVlm),
              openInterest: Number(ctx.openInterest) * Number(ctx.markPx),
              funding: Number(ctx.funding),
            });
          });
        }
      }
      if (!cancelled) setStats(next);
    };
    load().catch(() => undefined);
    const id = setInterval(() => load().catch(() => undefined), 10_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [enabled, hip3]);

  return stats;
}

/** Live context of a perp: mark (what PnL is marked at), mid, oracle and the 24 h figures. */
export type AssetCtx = {
  markPx: number;
  midPx: number | null;
  oraclePx: number;
  prevDayPx: number;
  dayVolume: number;
  /** In coins. */
  openInterest: number;
  funding: number;
};

/**
 * Live contexts of the given perps from the activeAssetCtx stream (about once a second, never going back in time),
 * keyed by coin. This is what Hyperliquid's own app marks positions at.
 */
export function useAssetCtxs(coins: string[]) {
  const [ctxs, setCtxs] = useState<Record<string, AssetCtx>>({});
  const key = [...new Set(coins)].sort().join(',');

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const stops: (() => Promise<void>)[] = [];
    for (const coin of key.split(',')) {
      getSubscriptionClient()
        .activeAssetCtx({ coin }, ({ ctx }) => {
          if (cancelled || !('oraclePx' in ctx)) return;
          setCtxs((current) => ({
            ...current,
            [coin]: {
              markPx: Number(ctx.markPx),
              midPx: ctx.midPx === null ? null : Number(ctx.midPx),
              oraclePx: Number(ctx.oraclePx),
              prevDayPx: Number(ctx.prevDayPx),
              dayVolume: Number(ctx.dayNtlVlm),
              openInterest: Number(ctx.openInterest),
              funding: Number(ctx.funding),
            },
          }));
        })
        .then((sub) => (cancelled ? void sub.unsubscribe() : void stops.push(() => sub.unsubscribe())))
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
      stops.forEach((stop) => void stop());
    };
  }, [key]);

  return ctxs;
}
