import type { SourceId } from './protocol';

/**
 * The circuit breaker: one record per source, shared by every entity (a dead indexer is dead for all of them). A
 * failure or timeout opens the source's circuit for a cool-down that doubles with each failure in a row, up to a cap;
 * while it is open the resolver skips the source (when another one is left to ask), so a dead indexer is not retried
 * on every render. The first answer closes it again. Staleness is not a failure: the source answered.
 */
export class SourceHealth {
  private readonly state = new Map<SourceId, { failures: number; openUntil: number }>();

  constructor(
    readonly cooldownMs = 30_000,
    readonly maxCooldownMs = 5 * 60_000,
  ) {}

  /** The circuit is open: the source failed recently and its cool-down has not passed (`nowMs`: Date.now()). */
  isOpen(id: SourceId, nowMs: number): boolean {
    const s = this.state.get(id);
    return s !== undefined && s.openUntil > nowMs;
  }

  failed(id: SourceId, nowMs: number): void {
    const failures = (this.state.get(id)?.failures ?? 0) + 1;
    const cooldown = Math.min(this.maxCooldownMs, this.cooldownMs * 2 ** (failures - 1));
    this.state.set(id, { failures, openUntil: nowMs + cooldown });
  }

  recovered(id: SourceId): void {
    this.state.delete(id);
  }

  failuresOf(id: SourceId): number {
    return this.state.get(id)?.failures ?? 0;
  }

  /** Unix ms until which the source is skipped; null when its circuit is closed. */
  openUntil(id: SourceId): number | null {
    return this.state.get(id)?.openUntil ?? null;
  }
}

/** The app's one breaker (tests make their own). */
export const sourceHealth = new SourceHealth();
