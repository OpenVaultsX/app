import type { TradeRow } from './model';

/** At most `n` rows per vault, in the list's order (the Discover block: one busy vault must not fill it). */
export function capPerVault(rows: readonly TradeRow[], n: number): TradeRow[] {
  const seen = new Map<string, number>();
  return rows.filter((r) => {
    const k = r.vault.toLowerCase();
    const c = (seen.get(k) ?? 0) + 1;
    seen.set(k, c);
    return c <= n;
  });
}

/** The rows in their order, each id once (the first kept). */
export function uniqueById(rows: readonly TradeRow[]): TradeRow[] {
  const seen = new Set<string>();
  return rows.filter((r) => !seen.has(r.id) && Boolean(seen.add(r.id)));
}

/**
 * Merges live rows of the indexer's `trades` channel into a list newest first: a row already present (same `id`) is
 * replaced in place when the incoming one is newer by `updatedMs` (a partial burst that grew or closed), a new row
 * is inserted at its place by first-fill time. Pure, so the hook and its test share it.
 */
export function mergeTrades(current: readonly TradeRow[], incoming: readonly TradeRow[]): TradeRow[] {
  if (!incoming.length) return [...current];
  const byId = new Map(current.map((r) => [r.id, r]));
  let changed = false;
  for (const row of incoming) {
    const have = byId.get(row.id);
    if (have && have.updatedMs >= row.updatedMs) continue;
    byId.set(row.id, row);
    changed = true;
  }
  if (!changed) return [...current];
  return [...byId.values()].sort((a, b) => b.time - a.time || (a.id < b.id ? 1 : -1));
}
