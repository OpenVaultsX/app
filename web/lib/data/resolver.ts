import { sourceHealth, type SourceHealth } from './health';
import {
  NoSourceError,
  PagingLost,
  SourceMiss,
  type Attempt,
  type Entity,
  type Outcome,
  type Page,
  type PageCursor,
  type PagedEntity,
  type ReadContext,
  type ReadEnv,
  type Resolved,
  type ResolvedPage,
  type SourceId,
} from './protocol';

export type ResolveOptions = {
  env: ReadEnv;
  /** The request's clock, unix ms (Date.now() by default; tests fix it). */
  nowMs?: number;
  health?: SourceHealth;
  /** The caller's abort (react-query's); every source read stops with it. */
  signal?: AbortSignal;
};

type Source = { id: SourceId; timeoutMs?: number };
type Call<R> = (source: Source, ctx: ReadContext) => Promise<R>;

/** A signal that fires on the timeout or when the outer signal does; `done` clears the timer. */
function timeoutSignal(ms: number, outer: AbortSignal | undefined) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort('timeout'), ms);
  const onOuter = () => controller.abort(outer?.reason);
  outer?.addEventListener('abort', onOuter, { once: true });
  return {
    signal: controller.signal,
    timedOut: () => controller.signal.aborted && controller.signal.reason === 'timeout',
    done: () => {
      clearTimeout(timer);
      outer?.removeEventListener('abort', onOuter);
    },
  };
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * The resolver's one walk down a chain. Rules, in order:
 *   1. A source that does not serve the input is left out ('unserved').
 *   2. A source whose circuit is open is skipped ('open') while a closed one is left further down the chain; when
 *      every remaining source is open, the first is tried anyway (the half-open probe that lets it recover).
 *   3. Each source gets its own timeout (the source's, else the entity's). A throw or a timeout opens its circuit and
 *      the next source is asked. A `SourceMiss` (not found) also moves on, without touching the circuit.
 *   4. An answer older than `maxAgeS` is stale: the circuit closes (the source answered), the next source is asked,
 *      and the stale answer is returned only when nothing fresher comes.
 *   5. Nothing answered: `NoSourceError` with every attempt.
 */
async function walk<R extends { asOf: number | null }>(
  name: Entity<unknown, unknown>['name'],
  sources: readonly Source[],
  serves: (source: Source) => boolean,
  rules: { maxAgeS: number | null; timeoutMs: number },
  options: ResolveOptions,
  call: Call<R>,
): Promise<R & { source: SourceId; stale: boolean; attempts: Attempt[] }> {
  const nowMs = options.nowMs ?? Date.now();
  const now = Math.floor(nowMs / 1000);
  const health = options.health ?? sourceHealth;
  const attempts: Attempt[] = [];
  const candidates: Source[] = [];
  for (const source of sources) {
    if (serves(source)) candidates.push(source);
    else attempts.push({ source: source.id, outcome: 'unserved' });
  }
  let stale: (R & { source: SourceId }) | null = null;
  for (let i = 0; i < candidates.length; i++) {
    const source = candidates[i];
    if (health.isOpen(source.id, nowMs) && candidates.slice(i + 1).some((s) => !health.isOpen(s.id, nowMs))) {
      attempts.push({ source: source.id, outcome: 'open' });
      continue;
    }
    const timeout = timeoutSignal(source.timeoutMs ?? rules.timeoutMs, options.signal);
    try {
      const answer = await call(source, { ...options.env, now, signal: timeout.signal });
      timeout.done();
      health.recovered(source.id);
      if (rules.maxAgeS !== null && answer.asOf !== null && now - answer.asOf > rules.maxAgeS) {
        attempts.push({ source: source.id, outcome: 'stale', detail: `${now - answer.asOf}s old` });
        stale ??= { ...answer, source: source.id };
        continue;
      }
      attempts.push({ source: source.id, outcome: 'answered' });
      return { ...answer, source: source.id, stale: false, attempts };
    } catch (err) {
      timeout.done();
      if (err instanceof SourceMiss) {
        attempts.push({ source: source.id, outcome: 'miss', detail: err.message });
        continue;
      }
      if (options.signal?.aborted && !timeout.timedOut()) throw err;
      const outcome: Outcome = timeout.timedOut() ? 'timeout' : 'failed';
      attempts.push({ source: source.id, outcome, detail: message(err) });
      health.failed(source.id, nowMs);
    }
  }
  if (stale) return { ...stale, stale: true, attempts };
  throw new NoSourceError(name, attempts);
}

/** One request for an entity: the first source that answers in time with fresh data, per the rules above. */
export function resolve<I, T>(entity: Entity<I, T>, input: I, options: ResolveOptions): Promise<Resolved<T>> {
  const byId = new Map(entity.chain.map((s) => [s.id, s]));
  return walk(
    entity.name,
    entity.chain,
    (s) => byId.get(s.id)!.serves(input, options.env),
    entity,
    options,
    (s, ctx) => byId.get(s.id)!.read(input, ctx),
  );
}

/**
 * One page of a paged entity. The first page (null cursor) walks the chain like `resolve`; the pages after it come
 * from the source the cursor is bound to, and only from it: cursors are the source's own. When that source stops
 * answering, `PagingLost` tells the hook to start over from the first page (the breaker now steers the walk to the
 * other source), so a switch mid-list never splices two sources' rows.
 */
export async function resolvePage<I, T>(
  entity: PagedEntity<I, T>,
  input: I,
  cursor: PageCursor | null,
  options: ResolveOptions,
): Promise<ResolvedPage<T>> {
  const withCursor = (page: Page<T> & { source: SourceId; stale: boolean; attempts: Attempt[] }): ResolvedPage<T> => ({
    ...page,
    nextCursor: page.next === null ? null : { source: page.source, cursor: page.next },
  });
  const byId = new Map(entity.chain.map((s) => [s.id, s]));
  if (cursor === null) {
    return withCursor(
      await walk(
        entity.name,
        entity.chain,
        (s) => byId.get(s.id)!.serves(input, options.env),
        entity,
        options,
        (s, ctx) => byId.get(s.id)!.page(input, null, ctx),
      ),
    );
  }
  const source = byId.get(cursor.source);
  if (!source || !source.serves(input, options.env)) throw new PagingLost(cursor.source);
  const nowMs = options.nowMs ?? Date.now();
  const health = options.health ?? sourceHealth;
  const timeout = timeoutSignal(source.timeoutMs ?? entity.timeoutMs, options.signal);
  try {
    const page = await source.page(input, cursor.cursor, {
      ...options.env,
      now: Math.floor(nowMs / 1000),
      signal: timeout.signal,
    });
    timeout.done();
    health.recovered(source.id);
    return withCursor({
      ...page,
      source: source.id,
      stale: false,
      attempts: [{ source: source.id, outcome: 'answered' }],
    });
  } catch (err) {
    timeout.done();
    if (options.signal?.aborted && !timeout.timedOut()) throw err;
    if (!(err instanceof SourceMiss)) health.failed(source.id, nowMs);
    throw new PagingLost(source.id, err);
  }
}
