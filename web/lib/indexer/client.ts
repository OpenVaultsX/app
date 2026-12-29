import type {
  Activity,
  ActivityKind,
  Depositor,
  Envelope,
  Fill,
  Funding,
  FundingDay,
  Health,
  InfoRequest,
  PlatformStats,
  Position,
  Rankings,
  Series,
  SeriesMetric,
  Subscription,
  Trade,
  Vault,
  VaultKind,
  VaultsSort,
  WsServerMessage,
} from './model';

/**
 * Typed client of the read-only indexer (`indexer/API.md`): `POST /info` with `{ type, … }` for every read, and the
 * `/ws` channel for live updates. The models are the read API's contract (`model.ts`): the indexer implements it.
 * Every call returns the envelope `{ data, asOf, freshness, next }`; a failed or slow request throws `IndexerError`,
 * so callers that must work without the indexer go through the resolver (`lib/data`), never call it directly.
 */

export class IndexerError extends Error {
  readonly status: number;
  readonly code: string;
  /** `child_vault`: the parent vault's address when the indexer knows it (an internal strategy of HLP, say). */
  readonly parent: string | null;

  constructor(status: number, code: string, message: string, parent: string | null = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.parent = parent;
  }
}

export type ClientOptions = {
  /** `https://indexer.openvaults.io` (no trailing slash). */
  baseUrl: string;
  /** Milliseconds a request may take before it is abandoned. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
};

export class IndexerClient {
  readonly baseUrl: string;
  readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: ClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/$/, '');
    this.timeoutMs = opts.timeoutMs ?? 2000;
    // Bound to the global object: the browser's fetch throws "Illegal invocation" when called as a method of another
    // object (this.fetchImpl(...)), so an unbound reference never reaches the network.
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  /** The WebSocket URL for `subscribe`. */
  get wsUrl(): string {
    return `${this.baseUrl.replace(/^http/, 'ws')}/ws`;
  }

  /** One `POST /info`. The caller's `signal` (the resolver's timeout, lib/data) replaces the client's own. */
  async info<T>(request: InfoRequest, signal?: AbortSignal): Promise<Envelope<T>> {
    const res = await this.fetchImpl(`${this.baseUrl}/info`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
      signal: signal ?? AbortSignal.timeout(this.timeoutMs),
    });
    const body = (await res.json().catch(() => null)) as
      (Envelope<T> & { error?: { code: string; message: string; parent?: string | null } }) | null;
    if (!res.ok || !body || body.error) {
      throw new IndexerError(
        res.status,
        body?.error?.code ?? 'http_error',
        body?.error?.message ?? `HTTP ${res.status}`,
        body?.error?.parent ?? null,
      );
    }
    return body;
  }

  vaults(
    params: {
      kind?: VaultKind[];
      sort?: VaultsSort;
      period?: 'day' | 'week' | 'month' | 'all';
      limit?: number;
      cursor?: string;
      leader?: string;
    } = {},
    signal?: AbortSignal,
  ) {
    return this.info<Vault[]>({ type: 'vaults', ...params }, signal);
  }

  vault(vault: string, signal?: AbortSignal) {
    return this.info<Vault>({ type: 'vault', vault }, signal);
  }

  depositors(vault: string, params: { limit?: number; cursor?: string; holding?: boolean } = {}, signal?: AbortSignal) {
    return this.info<Depositor[]>({ type: 'depositors', vault, ...params }, signal);
  }

  activity(
    vault: string,
    params: { cursor?: string; before?: number; limit?: number; kinds?: ActivityKind[] } = {},
    signal?: AbortSignal,
  ) {
    return this.info<Activity[]>({ type: 'activity', vault, ...params }, signal);
  }

  fills(vault: string, params: { before?: number; limit?: number } = {}, signal?: AbortSignal) {
    return this.info<Fill[]>({ type: 'fills', vault, ...params }, signal);
  }

  funding(vault: string, params: { from?: number; to?: number; by?: 'hour' } = {}, signal?: AbortSignal) {
    return this.info<Funding[]>({ type: 'funding', vault, ...params }, signal);
  }

  fundingByDay(vault: string, params: { from?: number; to?: number } = {}, signal?: AbortSignal) {
    return this.info<FundingDay[]>({ type: 'funding', vault, ...params, by: 'day' }, signal);
  }

  positions(vault: string, signal?: AbortSignal) {
    return this.info<Position[]>({ type: 'positions', vault }, signal);
  }

  series(
    vault: string,
    metric: SeriesMetric,
    params: { cadence?: 'raw' | 'hour' | 'day'; from?: number; to?: number } = {},
    signal?: AbortSignal,
  ) {
    return this.info<Series>({ type: 'series', vault, metric, ...params }, signal);
  }

  platform(signal?: AbortSignal) {
    return this.info<PlatformStats>({ type: 'platform' }, signal);
  }

  /** Trades newest first: the large ones of every vault, or one vault's (`all` for every trade of it). */
  trades(
    params: {
      limit?: number;
      cursor?: string;
      vault?: string;
      kind?: VaultKind[];
      all?: boolean;
      minUsd?: number;
      minFraction?: number;
      includePartial?: boolean;
      perVault?: number;
    } = {},
    signal?: AbortSignal,
  ) {
    return this.info<Trade[]>({ type: 'trades', ...params }, signal);
  }

  /** The ranked panels (vault of the week, Top this month, the "Choose a leader" sets) in one answer. */
  rankings(signal?: AbortSignal) {
    return this.info<Rankings>({ type: 'rankings' }, signal);
  }

  health(signal?: AbortSignal) {
    return this.info<Health>({ type: 'health' }, signal);
  }

  /**
   * Live updates over `/ws`: a snapshot first, then an update whenever the data changes. Returns a function that
   * unsubscribes and closes the socket. Reconnects with a growing pause when the socket drops; `onMessage` sees every
   * server message (`subscriptionResponse`, the channel's `snapshot`/`update`, `pong`, `error`).
   */
  subscribe(
    subscription: Subscription,
    onMessage: (message: WsServerMessage) => void,
    onStatus?: (open: boolean) => void,
  ): () => void {
    if (typeof WebSocket === 'undefined') return () => undefined;
    let socket: WebSocket | null = null;
    let closed = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const open = () => {
      if (closed) return;
      socket = new WebSocket(this.wsUrl);
      socket.onopen = () => {
        attempt = 0;
        onStatus?.(true);
        socket?.send(JSON.stringify({ method: 'subscribe', subscription }));
      };
      socket.onmessage = (ev) => {
        try {
          onMessage(JSON.parse(String(ev.data)) as WsServerMessage);
        } catch {
          /* not JSON: ignore */
        }
      };
      socket.onclose = () => {
        onStatus?.(false);
        if (closed) return;
        timer = setTimeout(open, Math.min(30_000, 1000 * 2 ** attempt++));
      };
      socket.onerror = () => socket?.close();
    };
    open();
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ method: 'unsubscribe', subscription }));
        socket.close();
      } else socket?.close();
    };
  }
}

/** Milliseconds → seconds, for code that still thinks in unix seconds. */
export const seconds = (t: { ms: number } | null | undefined): number | null => (t ? Math.floor(t.ms / 1000) : null);
