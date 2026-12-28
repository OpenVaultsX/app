import type { SourceId } from './protocol';

/**
 * Whether the lists may issue their direct per-vault reads (the event logs, each vault's `portfolio`, the paced
 * `vaultDetails`, the terms and profile multicalls, the stats file). With an indexer configured they wait for the
 * `vaults` entity's first answer and stay off while the indexer answers fresh: everything Discover, the landing and
 * the sidebar show then comes from that one answer. They turn on only when the indexer is not configured, failed,
 * answered stale, or the resolver fell through to the direct source.
 */
export function directPathEnabled(
  state: { source: SourceId | null; failed: boolean; stale: boolean },
  indexerConfigured: boolean,
): boolean {
  if (!indexerConfigured) return true;
  if (state.failed || state.stale) return true;
  if (state.source === null) return false;
  return state.source === 'direct';
}
